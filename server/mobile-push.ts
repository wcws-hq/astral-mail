import type { SignInLog } from './audit.ts';
import { jittered, type Clock } from './mobile-clock.ts';
import { inQuietHours, wantsHint, type DeviceStore, type Hint, type Platform, type PushTarget } from './mobile-devices.ts';
import { WindowLimiter } from './window-limiter.ts';

const SECOND_MS = 1_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const MAX_FROM_CHARS = 60;
const MAX_SUBJECT_CHARS = 120;
export const GENERIC_ALERT_TITLE = 'New mail';
/** The version of the small JSON the app reads from every push. */
const PAYLOAD_VERSION = 1;

/** One push, whatever the provider: only a kind of change and, for alerts, the words to show. Never message text. */
export interface PushMessage {
  readonly hint: Hint;
  readonly mode: 'silent' | 'alert';
  /** How many things changed since the last push, when that is known. */
  readonly count: number | undefined;
  /** Present exactly when `mode` is `alert`. */
  readonly alert: { readonly title: string; readonly body: string | undefined } | undefined;
  /** How long the push service keeps the push when the phone is offline. */
  readonly ttlSeconds: number;
}

export type PushOutcome =
  | { readonly kind: 'delivered' }
  /** The push service says this token is not valid (any more): forget it. */
  | { readonly kind: 'invalid_token' }
  /** Try again; `afterMs` is what the service asked for, if anything. */
  | { readonly kind: 'retry'; readonly afterMs: number | undefined; readonly reason: string }
  /** The service refused this one push and trying again will not help. */
  | { readonly kind: 'rejected'; readonly reason: string }
  /** Our credentials or setup are wrong: stop sending to this service for a while. */
  | { readonly kind: 'misconfigured'; readonly reason: string };

export interface PushProvider {
  /** One attempt. Never throws for what the service answered; a thrown error is treated like an unreachable service. */
  send(token: string, message: PushMessage): Promise<PushOutcome>;
  close(): Promise<void>;
}

/** The small data every push carries, as the app reads it: what kind of change to sync, and how many things changed. */
export function syncFields(message: PushMessage): { readonly v: number; readonly sync: Hint; readonly count?: number } {
  return { v: PAYLOAD_VERSION, sync: message.hint, ...(message.count === undefined ? {} : { count: message.count }) };
}

/** The sender and subject of the newest message, already cut down. Only used for phones that opted in. */
export interface Preview {
  readonly from: string;
  readonly subject: string;
}

export interface Change {
  readonly hint: Hint;
  /** `new`: something arrived. `update`: something that was already there changed (a message read elsewhere, an event edited). */
  readonly kind: 'new' | 'update';
  readonly count: number | undefined;
  readonly preview: Preview | undefined;
}

interface Log {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
}

export interface DispatcherLimits {
  /** Least time between two visible alerts for one phone and kind of change. Changes in between are merged into the next one. */
  readonly alertGapMs: number;
  /** The same for silent updates, which Apple throttles hard (it advises two or three an hour). */
  readonly silentGapMs: number;
  /** Most pushes of any kind for one phone in an hour. */
  readonly hourlyCap: number;
  readonly maxAttempts: number;
  /** How long a service that refused our credentials is left alone. */
  readonly providerPauseMs: number;
}

export const DEFAULT_DISPATCH_LIMITS: DispatcherLimits = {
  alertGapMs: 30 * SECOND_MS,
  silentGapMs: MINUTE_MS,
  hourlyCap: 90,
  maxAttempts: 4,
  providerPauseMs: 10 * MINUTE_MS,
};

export interface DispatcherOptions {
  readonly store: DeviceStore;
  readonly providers: Readonly<Partial<Record<Platform, PushProvider>>>;
  readonly audit: Pick<SignInLog, 'recordAction'>;
  readonly clock: Clock;
  readonly random?: () => number;
  readonly limits?: DispatcherLimits;
  readonly log?: Log;
}

export interface PushStats {
  delivered: number;
  retried: number;
  failed: number;
  tokensDropped: number;
  rateLimited: number;
  skippedProviderPaused: number;
}

export type PlatformState = 'ready' | 'unconfigured' | 'paused';

interface Pending {
  count: number | undefined;
  hasNew: boolean;
  preview: Preview | undefined;
}

interface Slot {
  readonly owner: string;
  readonly deviceId: string;
  readonly hint: Hint;
  lastSentAt: number;
  pending: Pending | undefined;
  inFlight: boolean;
  cancel: (() => void) | undefined;
}

function sumCounts(a: number | undefined, b: number | undefined): number | undefined {
  return a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);
}

/** Letters, digits and ordinary punctuation of one line, cut to `max` characters. Control, bidirectional and zero-width characters are removed. */
function oneLine(text: string, max: number): string {
  // eslint-disable-next-line no-control-regex -- control and invisible characters are exactly what is being removed
  const plain = text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim();
  const characters = Array.from(plain);
  return characters.length <= max ? plain : `${characters.slice(0, max - 1).join('')}…`;
}

/**
 * Turns "something changed" into pushes. It decides, per phone, whether a change is wanted (the phone's own settings), whether it
 * is a visible alert or a silent update (alerts only for new mail, and not during the phone's quiet hours), merges changes that
 * come close together (one push per phone and kind of change per gap, with a cap per hour), retries with exponential backoff when
 * the push service says it is busy, removes a token the service says is not valid, and leaves a service alone for a while when it
 * refuses our credentials.
 *
 * Privacy: a push never carries message text or a subject unless that one phone opted in to showing the sender and subject.
 */
export class PushDispatcher {
  private readonly store: DeviceStore;
  private readonly providers: Readonly<Partial<Record<Platform, PushProvider>>>;
  private readonly audit: Pick<SignInLog, 'recordAction'>;
  private readonly clock: Clock;
  private readonly random: () => number;
  private readonly limits: DispatcherLimits;
  private readonly log: Log | undefined;
  private readonly slots = new Map<string, Slot>();
  private readonly hourly: WindowLimiter;
  private readonly pausedUntil = new Map<Platform, number>();
  private readonly running = new Set<Promise<void>>();
  private readonly counters: PushStats = { delivered: 0, retried: 0, failed: 0, tokensDropped: 0, rateLimited: 0, skippedProviderPaused: 0 };
  private stopped = false;

  public constructor(options: DispatcherOptions) {
    this.store = options.store;
    this.providers = options.providers;
    this.audit = options.audit;
    this.clock = options.clock;
    this.random = options.random ?? Math.random;
    this.limits = options.limits ?? DEFAULT_DISPATCH_LIMITS;
    this.log = options.log;
    this.hourly = new WindowLimiter(this.limits.hourlyCap, HOUR_MS, () => this.clock.now());
  }

  /** At least one provider is configured. */
  public get enabled(): boolean {
    return Object.values(this.providers).length > 0;
  }

  /** Whether a provider for this kind of phone is configured. */
  public covers(platform: Platform): boolean {
    return this.providers[platform] !== undefined;
  }

  public platformState(platform: Platform): PlatformState {
    if (this.providers[platform] === undefined) return 'unconfigured';
    return (this.pausedUntil.get(platform) ?? 0) > this.clock.now() ? 'paused' : 'ready';
  }

  public get stats(): Readonly<PushStats> {
    return { ...this.counters };
  }

  /** Whether any of this person's phones would show the sender and subject of a new message right now. Asked before the watcher spends a connection to read them. */
  public wantsPreview(owner: string): boolean {
    const now = this.clock.now();
    return this.store
      .pushTargets(owner)
      .some((target) => this.providers[target.platform] !== undefined && target.notifications.mail === 'alert' && target.notifications.showSenderAndSubject && !inQuietHours(target.notifications.quietHours, target.timeZone, now));
  }

  /** Queues the change for every phone of this person that wants it. Returns at once; sending happens in the background. */
  public notify(owner: string, change: Change): void {
    if (this.stopped) return;
    for (const target of this.store.pushTargets(owner)) {
      if (this.providers[target.platform] === undefined || !wantsHint(target.notifications, change.hint)) continue;
      const key = `${target.id}/${change.hint}`;
      const slot = this.slots.get(key) ?? { owner, deviceId: target.id, hint: change.hint, lastSentAt: Number.NEGATIVE_INFINITY, pending: undefined, inFlight: false, cancel: undefined };
      this.slots.set(key, slot);
      slot.pending = {
        count: sumCounts(slot.pending?.count, change.count),
        hasNew: (slot.pending?.hasNew ?? false) || change.kind === 'new',
        preview: change.preview ?? slot.pending?.preview,
      };
      this.schedule(key, slot);
    }
  }

  /** Resolves when nothing is being sent. For tests and shutdown. */
  public async idle(): Promise<void> {
    while (this.running.size > 0) await Promise.all([...this.running]);
  }

  /** Stops timers and drops what is waiting. Pushes already on their way finish. */
  public async stop(): Promise<void> {
    this.stopped = true;
    for (const slot of this.slots.values()) slot.cancel?.();
    this.slots.clear();
    await this.idle();
    await Promise.all(Object.values(this.providers).map((provider) => provider.close()));
  }

  private schedule(key: string, slot: Slot): void {
    if (slot.inFlight || slot.cancel !== undefined || slot.pending === undefined) return;
    const target = this.store.pushTarget(slot.owner, slot.deviceId);
    const alerting = target !== undefined && slot.hint === 'mail' && target.notifications.mail === 'alert' && slot.pending.hasNew;
    const gap = alerting ? this.limits.alertGapMs : this.limits.silentGapMs;
    const wait = Math.max(0, slot.lastSentAt + gap - this.clock.now());
    if (wait === 0) {
      this.start(key, slot);
      return;
    }
    slot.cancel = this.clock.setTimer(() => {
      slot.cancel = undefined;
      this.start(key, slot);
    }, wait);
  }

  private start(key: string, slot: Slot): void {
    const work = this.send(key, slot).finally(() => {
      this.running.delete(work);
    });
    this.running.add(work);
  }

  private async send(key: string, slot: Slot): Promise<void> {
    const { pending } = slot;
    slot.pending = undefined;
    const target = this.store.pushTarget(slot.owner, slot.deviceId);
    if (pending === undefined || target === undefined || this.stopped) {
      this.slots.delete(key);
      return;
    }
    const provider = this.providers[target.platform];
    if (provider === undefined || !wantsHint(target.notifications, slot.hint)) {
      this.slots.delete(key);
      return;
    }
    if (this.platformState(target.platform) === 'paused') {
      this.counters.skippedProviderPaused += 1;
      this.slots.delete(key);
      return;
    }
    if (!this.hourly.take(target.id)) {
      this.counters.rateLimited += 1;
      this.slots.delete(key);
      return;
    }
    slot.inFlight = true;
    slot.lastSentAt = this.clock.now();
    try {
      await this.deliver(slot, target, provider, this.compose(slot.hint, target, pending));
    } finally {
      slot.inFlight = false;
      this.afterSend(key, slot);
    }
  }

  /** Keeps the slot (its last send time spaces the next push) and sends what came in meanwhile once the gap is over. */
  private afterSend(key: string, slot: Slot): void {
    if (this.stopped) return;
    if (slot.pending === undefined) this.slots.set(key, slot);
    else this.schedule(key, slot);
  }

  private compose(hint: Hint, target: PushTarget, pending: Pending): PushMessage {
    const quiet = inQuietHours(target.notifications.quietHours, target.timeZone, this.clock.now());
    if (hint === 'mail' && target.notifications.mail === 'alert' && pending.hasNew && !quiet) {
      return { hint, mode: 'alert', count: pending.count, alert: alertFor(pending, target.notifications.showSenderAndSubject), ttlSeconds: HOUR_MS / SECOND_MS };
    }
    return { hint, mode: 'silent', count: pending.count, alert: undefined, ttlSeconds: (15 * MINUTE_MS) / SECOND_MS };
  }

  private async deliver(slot: Slot, target: PushTarget, provider: PushProvider, message: PushMessage): Promise<void> {
    for (let attempt = 0; attempt < this.limits.maxAttempts; attempt += 1) {
      let outcome: PushOutcome;
      try {
        outcome = await provider.send(target.token, message);
      } catch {
        outcome = { kind: 'retry', afterMs: undefined, reason: 'unreachable' };
      }
      switch (outcome.kind) {
        case 'delivered':
          this.counters.delivered += 1;
          return;
        case 'invalid_token':
          this.counters.tokensDropped += 1;
          await this.store.dropToken(slot.owner, slot.deviceId).catch(() => false);
          this.audit.recordAction(slot.owner, 'device_token_dropped');
          this.log?.info({ platform: target.platform }, 'a phone push token was refused by the push service and removed');
          return;
        case 'rejected':
          this.counters.failed += 1;
          this.log?.warn({ platform: target.platform, reason: outcome.reason }, 'the push service refused a push');
          return;
        case 'misconfigured':
          this.counters.failed += 1;
          this.pausedUntil.set(target.platform, this.clock.now() + this.limits.providerPauseMs);
          this.log?.warn({ platform: target.platform, reason: outcome.reason }, 'the push service did not accept our credentials; pushes to it are paused for a while');
          return;
        case 'retry':
          if (attempt + 1 >= this.limits.maxAttempts || this.stopped) {
            this.counters.failed += 1;
            this.log?.warn({ platform: target.platform, reason: outcome.reason }, 'a push could not be delivered after several tries');
            return;
          }
          this.counters.retried += 1;
          await this.clock.sleep(Math.min(5 * MINUTE_MS, outcome.afterMs ?? jittered(SECOND_MS * 2 ** attempt, 0.25, this.random)));
      }
    }
  }
}

/** The words of an alert. Generic unless the phone opted in and a preview is known. */
function alertFor(pending: Pending, showContent: boolean): { readonly title: string; readonly body: string | undefined } {
  const { preview } = pending;
  if (!showContent || preview === undefined) return { title: GENERIC_ALERT_TITLE, body: undefined };
  const from = oneLine(preview.from, MAX_FROM_CHARS);
  const subject = oneLine(preview.subject, MAX_SUBJECT_CHARS);
  if ((pending.count ?? 1) > 1) return { title: `${pending.count} new messages`, body: `${from}: ${subject}` };
  return { title: from === '' ? GENERIC_ALERT_TITLE : from, body: subject === '' ? undefined : subject };
}
