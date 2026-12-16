import type { ClientInfo, SignInLog } from './audit.ts';
import { Gate, jittered, type Clock } from './mobile-clock.ts';
import type { DeviceStore } from './mobile-devices.ts';
import type { ResumeStore } from './mobile-resume-store.ts';
import type { Session } from './sessions.ts';

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

/** What one cheap request with a stored cookie jar says about the mailcow session behind it. */
export type JarState = 'alive' | 'dead' | 'unavailable';

export interface KeepaliveTiming {
  /** How often the stored session is used, so mailcow does not end it for being idle (it does so after about three hours). */
  readonly everyMs: number;
  readonly jitter: number;
  readonly backoffBaseMs: number;
  readonly backoffMaxMs: number;
}

export const DEFAULT_KEEPALIVE_TIMING: KeepaliveTiming = { everyMs: 20 * MINUTE_MS, jitter: 0.25, backoffBaseMs: MINUTE_MS, backoffMaxMs: HOUR_MS };

/** The most keepalive requests that run at the same time. */
const KEEPALIVE_CONCURRENCY = 2;

export interface ResumeOptions {
  readonly store: ResumeStore;
  /** One cheap authenticated request with the jar. Never throws. */
  readonly probe: (username: string, jar: Map<string, string>) => Promise<JarState>;
  readonly devices: DeviceStore;
  readonly audit: Pick<SignInLog, 'recordAction'>;
  readonly clock: Clock;
  /** MOBILE_RESUME_DAYS. */
  readonly days: number;
  readonly random?: () => number;
  readonly timing?: KeepaliveTiming;
  readonly log?: { info(fields: Record<string, unknown>, message: string): void };
}

export type EnableResult = { readonly kind: 'ok'; readonly deviceToken: string; readonly expiresAt: number } | { readonly kind: 'no_device' } | { readonly kind: 'full' };

export type ResumeResult =
  | { readonly kind: 'ok'; readonly owner: string; readonly displayName: string; readonly jar: Map<string, string>; readonly deviceToken: string; readonly expiresAt: number }
  /** The token is not (or no longer) valid: wrong, unknown, or an earlier one used again, which revokes the phone. */
  | { readonly kind: 'invalid' }
  /** The period ran out, or mailcow no longer knows the session: the person signs in again. */
  | { readonly kind: 'expired' }
  /** mailcow could not be asked right now; nothing was changed. */
  | { readonly kind: 'unavailable' };

/**
 * Phones that stay signed in without the mailbox password being kept anywhere. The phone gets a one-time token; the server keeps its
 * hash and the phone's mailcow session cookies (encrypted, see ResumeStore). Presenting the token later gives a new app session that
 * uses those cookies, and a new token. A keepalive uses each stored session every ~20 minutes so mailcow does not idle it out.
 *
 * The token changes at every use. Presenting an earlier one again means it was copied, so the phone is removed and the stored session
 * deleted. A session that mailcow ended (restart, password change, the person signing out of mailcow) is found by the next use or
 * keepalive and its record is deleted: the person signs in again.
 */
export class ResumeService {
  private readonly store: ResumeStore;
  private readonly probe: ResumeOptions['probe'];
  private readonly devices: DeviceStore;
  private readonly audit: ResumeOptions['audit'];
  private readonly clock: Clock;
  private readonly days: number;
  private readonly random: () => number;
  private readonly timing: KeepaliveTiming;
  private readonly log: ResumeOptions['log'];
  private readonly timers = new Map<string, () => void>();
  private readonly failures = new Map<string, number>();
  private readonly gate = new Gate(KEEPALIVE_CONCURRENCY);
  private running = false;

  public constructor(options: ResumeOptions) {
    this.store = options.store;
    this.probe = options.probe;
    this.devices = options.devices;
    this.audit = options.audit;
    this.clock = options.clock;
    this.days = options.days;
    this.random = options.random ?? Math.random;
    this.timing = options.timing ?? DEFAULT_KEEPALIVE_TIMING;
    this.log = options.log;
  }

  /** Starts the keepalive for every stored session, spread over the first period. */
  public start(): void {
    this.running = true;
    for (const { deviceId } of this.store.list()) this.schedule(deviceId, Math.floor(this.random() * this.timing.everyMs));
  }

  /** Stops the keepalive and waits for the writes that are already on their way. */
  public async stop(): Promise<void> {
    this.running = false;
    for (const cancel of this.timers.values()) cancel();
    this.timers.clear();
    await this.store.idle();
  }

  public stayUntil(owner: string, deviceId: string): number | null {
    return this.store.untilFor(owner, deviceId);
  }

  /** The phone stays signed in from now on: the jar of this live session is kept (encrypted), and a token for the phone is made. */
  public async enable(session: Session, deviceId: string, client: ClientInfo): Promise<EnableResult> {
    if (this.devices.get(session.username, deviceId) === undefined) return { kind: 'no_device' };
    const made = await this.store.enable(session.username, deviceId, session.cookies, session.displayName, this.days);
    if (!made) return { kind: 'full' };
    this.failures.delete(deviceId);
    if (this.running) this.schedule(deviceId, jittered(this.timing.everyMs, this.timing.jitter, this.random));
    this.audit.recordAction(session.username, 'device_resume_enabled', client);
    return { kind: 'ok', deviceToken: made.token, expiresAt: made.expiresAt };
  }

  /** Turns a phone's token and the stored session into a new app session. The caller opens the session with the jar and sends the new token. */
  public async resume(deviceId: string, token: string): Promise<ResumeResult> {
    const checked = this.store.check(deviceId, token);
    if (checked.kind === 'reuse') return this.theft(checked.owner, deviceId);
    if (checked.kind === 'expired') {
      await this.revoke(deviceId);
      return { kind: 'expired' };
    }
    if (checked.kind === 'invalid') return { kind: 'invalid' };
    const state = await this.probe(checked.owner, checked.jar);
    if (state === 'unavailable') return { kind: 'unavailable' };
    if (state === 'dead') {
      await this.revoke(deviceId);
      return { kind: 'expired' };
    }
    const rotated = await this.store.rotate(deviceId, token, this.days);
    if (rotated.kind === 'reuse') return this.theft(rotated.owner, deviceId);
    if (rotated.kind === 'expired') {
      await this.revoke(deviceId);
      return { kind: 'expired' };
    }
    if (rotated.kind === 'invalid') return { kind: 'invalid' };
    this.failures.delete(deviceId);
    if (this.running) this.schedule(deviceId, jittered(this.timing.everyMs, this.timing.jitter, this.random));
    return { kind: 'ok', owner: rotated.owner, displayName: rotated.displayName, jar: rotated.jar, deviceToken: rotated.token, expiresAt: rotated.expiresAt };
  }

  /** Forgets the stored session of a phone: its token stops working and the jar is deleted from the file. */
  public async revoke(deviceId: string): Promise<boolean> {
    this.timers.get(deviceId)?.();
    this.timers.delete(deviceId);
    this.failures.delete(deviceId);
    return this.store.revoke(deviceId);
  }

  /** Deletes the stored sessions of phones that were removed from the registry. */
  public async sync(): Promise<void> {
    const gone = await this.store.revokeWhere((owner, deviceId) => this.devices.get(owner, deviceId) === undefined);
    for (const deviceId of gone) {
      this.timers.get(deviceId)?.();
      this.timers.delete(deviceId);
      this.failures.delete(deviceId);
    }
  }

  private async theft(owner: string, deviceId: string): Promise<ResumeResult> {
    await this.devices.remove(owner, deviceId);
    await this.revoke(deviceId);
    this.audit.recordAction(owner, 'device_resume_reuse');
    this.log?.info({}, 'an earlier phone session token was used again: the phone was removed and its stored session deleted');
    return { kind: 'invalid' };
  }

  private schedule(deviceId: string, delayMs: number): void {
    this.timers.get(deviceId)?.();
    this.timers.set(
      deviceId,
      this.clock.setTimer(() => {
        this.timers.delete(deviceId);
        void this.keep(deviceId);
      }, delayMs),
    );
  }

  private isRunning(): boolean {
    return this.running;
  }

  /** One keepalive: use the stored session once, so mailcow counts it as active, and write down any cookie it renewed. */
  private async keep(deviceId: string): Promise<void> {
    if (!this.running) return;
    const entry = this.store.list().find((candidate) => candidate.deviceId === deviceId);
    if (!entry) return;
    if (entry.expiresAt <= this.clock.now()) {
      await this.revoke(deviceId);
      return;
    }
    const slot = this.gate.tryTake();
    if (!slot) {
      this.schedule(deviceId, 1_000 + Math.floor(this.random() * 4_000));
      return;
    }
    let state: JarState;
    try {
      state = await this.probe(entry.owner, entry.jar);
    } finally {
      slot();
    }
    if (!this.isRunning()) return;
    if (state === 'dead') {
      await this.revoke(deviceId);
      this.log?.info({}, 'a stored phone session was ended by mailcow; its record was deleted');
      return;
    }
    if (state === 'alive') {
      this.failures.delete(deviceId);
      await this.store.saveIfChanged(deviceId).catch(() => false);
      this.schedule(deviceId, jittered(this.timing.everyMs, this.timing.jitter, this.random));
      return;
    }
    const count = (this.failures.get(deviceId) ?? 0) + 1;
    this.failures.set(deviceId, count);
    this.schedule(deviceId, jittered(Math.min(this.timing.backoffMaxMs, this.timing.backoffBaseMs * 2 ** (count - 1)), this.timing.jitter, this.random));
  }
}
