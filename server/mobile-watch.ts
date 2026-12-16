import { DavFailure, type DavCollection, type DavKind, type DavProbe } from './mobile-dav.ts';
import { Gate, jittered, type Clock } from './mobile-clock.ts';
import { ACTIVE_WINDOW_MS, wantsHint, type DeviceStore, type DeviceView, type Hint, type Platform } from './mobile-devices.ts';
import type { MailProbe, MailSnapshot, MailWatch } from './mobile-imap.ts';
import type { Change } from './mobile-push.ts';
import type { ImapState } from './schedule-store.ts';
import { ImapFailure } from './schedule-imap.ts';
import type { LoginThrottle } from './throttle.ts';

const SECOND_MS = 1_000;
const MINUTE_MS = 60_000;
/** The name the watcher's mail server logins are counted under in the shared login throttle. */
const THROTTLE_CLIENT = 'mobile-watch';
/** Collections whose sync-collection report is asked for in one round; the rest count as changed. */
const MAX_REPORTS_PER_ROUND = 10;
/** A phone speaking up makes the watcher look at once, but not more often than this for one person. */
const KICK_GAP_MS = 30 * SECOND_MS;

export interface WatchTiming {
  /** A phone counts as in use this long after it last spoke. While one is, the inbox is held open with IDLE. */
  readonly activeWindowMs: number;
  /** How often the inbox is asked for its STATUS when no phone is in use. */
  readonly mailPollMs: number;
  /** How often calendars and address books are asked about while a phone is in use, and while none is. */
  readonly davActiveMs: number;
  readonly davIdleMs: number;
  /** How often the watcher looks again at who has phones and what they want (it makes no request to the mail server). */
  readonly reconcileMs: number;
  /** After an error the wait starts here and doubles, up to `backoffMaxMs`. */
  readonly backoffBaseMs: number;
  readonly backoffMaxMs: number;
  /** Timers are spread by plus or minus this fraction. */
  readonly jitter: number;
  /** Events that come together (a message marked read, 200 times) become one change after this long. */
  readonly burstMs: number;
  /** How long to wait after the server refused the app password, before asking once more. */
  readonly authRetryMs: number;
  /** A watcher that starts looking spreads its first look over this long (half of it for the inbox), so people who were set up together do not all ask together. */
  readonly startSpreadMs: number;
}

export const DEFAULT_WATCH_TIMING: WatchTiming = {
  activeWindowMs: ACTIVE_WINDOW_MS,
  mailPollMs: 2 * MINUTE_MS,
  davActiveMs: MINUTE_MS,
  davIdleMs: 5 * MINUTE_MS,
  reconcileMs: MINUTE_MS,
  backoffBaseMs: MINUTE_MS,
  backoffMaxMs: 30 * MINUTE_MS,
  jitter: 0.2,
  burstMs: 1_500,
  authRetryMs: 5 * MINUTE_MS,
  startSpreadMs: 10_000,
};

/** What the watcher needs to know about the person's background access app password. */
export interface WatchCredentials {
  info(user: string): { readonly createdAt: number; readonly imap: ImapState; readonly rejected: boolean; readonly readable: boolean } | undefined;
  /** The password, or undefined when it cannot be read. Never log it. */
  password(user: string): string | undefined;
  /** The mail server refused the password for IMAP: remember it (as the scheduler does), so nothing keeps trying. */
  markImapRejected(user: string): Promise<void>;
}

/** Where changes go: the push dispatcher. */
export interface ChangeNotifier {
  notify(user: string, change: Change): void;
  /** Whether a new message's sender and subject would be shown on some phone right now (asked before they are read). */
  wantsPreview(user: string): boolean;
  /** Whether a phone of this kind can be pushed to at all. */
  covers(platform: Platform): boolean;
}

export interface WatchOptions {
  readonly store: DeviceStore;
  readonly credentials: WatchCredentials;
  readonly mail: MailProbe;
  readonly dav: DavProbe;
  readonly notifier: ChangeNotifier;
  readonly throttle: LoginThrottle;
  readonly clock: Clock;
  readonly random?: () => number;
  readonly limits: { readonly maxImapConnections: number; readonly maxConcurrentPolls: number };
  readonly timing?: WatchTiming;
  readonly log?: { warn(fields: Record<string, unknown>, message: string): void; info(fields: Record<string, unknown>, message: string): void };
}

type SourceState = 'starting' | 'ok' | 'unreachable' | 'needs_attention';
type BackgroundAccess = 'ready' | 'missing' | 'rejected' | 'unreadable';

/** What the app is told about what is being watched for one person. */
export interface WatchView {
  readonly backgroundAccess: BackgroundAccess;
  readonly mail: {
    readonly watching: 'idle' | 'poll' | 'off';
    readonly state: SourceState;
    readonly lastCheckedAt: number | null;
    readonly lastChangeAt: number | null;
  };
  readonly calendar: { readonly watching: boolean; readonly state: SourceState | 'needs_access'; readonly lastChangeAt: number | null };
  readonly contacts: { readonly watching: boolean; readonly state: SourceState | 'needs_access'; readonly lastChangeAt: number | null };
}

interface Burst {
  new: number;
  other: boolean;
  sinceUid: number;
  cancel: (() => void) | undefined;
}

interface MailState {
  mode: 'idle' | 'poll' | 'off';
  state: SourceState;
  baseline: MailSnapshot | undefined;
  watch: MailWatch | undefined;
  /** Identifies the IDLE connection that events belong to, so a connection that was replaced cannot report. */
  session: object | undefined;
  releaseSlot: (() => void) | undefined;
  burst: Burst | undefined;
  busy: boolean;
  cancel: (() => void) | undefined;
  failures: number;
  authStrikes: number;
  lastCheckedAt: number | undefined;
  /** When a phone speaking up last made the watcher look at once; kicks are never closer together than KICK_GAP_MS. */
  kickedAt: number | undefined;
  lastChangeAt: number | undefined;
}

interface DavState {
  state: SourceState | 'needs_access';
  baselines: Map<DavKind, Map<string, DavCollection>>;
  busy: boolean;
  cancel: (() => void) | undefined;
  failures: number;
  authStrikes: number;
  watching: Set<DavKind>;
  lastChangeAt: { calendar: number | undefined; contacts: number | undefined };
}

interface UserWatch {
  readonly user: string;
  gone: boolean;
  /** The creation time of the app password in use: when it changes, what was learned about the old one no longer applies. */
  stamp: number | undefined;
  readonly mail: MailState;
  readonly dav: DavState;
}

interface Eligibility {
  readonly mail: boolean;
  readonly calendar: boolean;
  readonly contacts: boolean;
  readonly active: boolean;
  readonly activeUntil: number;
  readonly access: BackgroundAccess;
  /** The stored app password was refused for calendar and contacts access. */
  readonly davDenied: boolean;
  readonly credential: { readonly password: string; readonly stamp: number; readonly imapRejected: boolean } | undefined;
}

type OpenResult = { readonly kind: 'open' } | { readonly kind: 'retry'; readonly delayMs: number | undefined } | { readonly kind: 'fallback' };

/**
 * Finds out when something changed in a person's mailbox, calendar or address books, without hammering the servers, and tells the
 * push dispatcher. It works only for people who have a phone with a push token and a readable background access app password.
 *
 * - Mail: at most one IMAP IDLE connection per person (never one per phone), held while any of their phones spoke up in the last
 *   15 minutes and the global budget has room; otherwise one STATUS of the inbox every two minutes (UIDNEXT, UNSEEN and, with
 *   CONDSTORE, HIGHESTMODSEQ).
 * - Calendars and address books: one PROPFIND per kind for the collections' getctag and sync-token every minute while a phone is in
 *   use, every five minutes otherwise; a sync-collection REPORT, when a value moved, to count what changed. Nothing about an
 *   event or a contact is read or kept.
 * - Every mail server login goes through the shared sign-in throttle; checks that run at once and IMAP connections held open are
 *   bounded; timers are jittered; errors back off exponentially; the server refusing the app password twice in a row stops the
 *   source (and is remembered), because every refused login also counts against mailcow's own protection.
 * - A person with no phones has no timers at all.
 */
export class ChangeWorker {
  private readonly store: DeviceStore;
  private readonly credentials: WatchCredentials;
  private readonly mailProbe: MailProbe;
  private readonly davProbe: DavProbe;
  private readonly notifier: ChangeNotifier;
  private readonly throttle: LoginThrottle;
  private readonly clock: Clock;
  private readonly random: () => number;
  private readonly timing: WatchTiming;
  private readonly log: WatchOptions['log'];
  private readonly imapGate: Gate;
  private readonly pollGate: Gate;
  /** IMAP connections that may be held open for IDLE: the rest of the budget is kept for the short ones. */
  private readonly idleLimit: number;
  private readonly users = new Map<string, UserWatch>();
  private stopListening: (() => void) | undefined;
  private cancelReconcile: (() => void) | undefined;
  private running = false;

  public constructor(options: WatchOptions) {
    this.store = options.store;
    this.credentials = options.credentials;
    this.mailProbe = options.mail;
    this.davProbe = options.dav;
    this.notifier = options.notifier;
    this.throttle = options.throttle;
    this.clock = options.clock;
    this.random = options.random ?? Math.random;
    this.timing = options.timing ?? DEFAULT_WATCH_TIMING;
    this.log = options.log;
    this.imapGate = new Gate(options.limits.maxImapConnections);
    this.pollGate = new Gate(options.limits.maxConcurrentPolls);
    this.idleLimit = Math.max(0, options.limits.maxImapConnections - Math.max(1, Math.floor(options.limits.maxImapConnections / 8)));
  }

  public get connections(): number {
    return this.imapGate.inUse;
  }

  /** Starts watching for everyone who has a phone and for anyone who registers one later. */
  public start(): void {
    if (this.running) return;
    this.running = true;
    this.stopListening = this.store.onChange((owner) => {
      this.reconcile(owner);
    });
    for (const owner of this.store.owners()) this.reconcile(owner);
  }

  /** Stops every timer and closes every IDLE connection. */
  public async stop(): Promise<void> {
    this.running = false;
    this.stopListening?.();
    this.cancelReconcile?.();
    this.cancelReconcile = undefined;
    const users = [...this.users.values()];
    this.users.clear();
    for (const user of users) {
      user.gone = true;
      user.mail.cancel?.();
      user.dav.cancel?.();
      user.mail.burst?.cancel?.();
    }
    await Promise.all(users.map((user) => this.closeWatch(user)));
  }

  /** Looks again at one person now: after a phone spoke up, or after their background access changed. */
  public nudge(owner: string): void {
    if (this.running) this.reconcile(owner);
  }

  public view(owner: string): WatchView {
    const w = this.users.get(owner.trim().toLowerCase());
    const e = this.eligibility(owner);
    const lastChange = (at: number | undefined): number | null => at ?? null;
    const davState = (): SourceState | 'needs_access' => (e.davDenied ? 'needs_access' : (w?.dav.state ?? 'starting'));
    return {
      backgroundAccess: e.access,
      mail: { watching: w?.mail.mode ?? 'off', state: w?.mail.state ?? 'starting', lastCheckedAt: w?.mail.lastCheckedAt ?? null, lastChangeAt: lastChange(w?.mail.lastChangeAt) },
      calendar: { watching: w?.dav.watching.has('Calendar') ?? false, state: davState(), lastChangeAt: lastChange(w?.dav.lastChangeAt.calendar) },
      contacts: { watching: w?.dav.watching.has('Contacts') ?? false, state: davState(), lastChangeAt: lastChange(w?.dav.lastChangeAt.contacts) },
    };
  }

  // ---- who is watched ---------------------------------------------------------------------------------------------

  /** Brings one person's watching in line with their phones and app password. Makes no request to any server itself. */
  private reconcile(ownerName: string): void {
    const owner = ownerName.trim().toLowerCase();
    if (!this.running) return;
    const e = this.eligibility(owner);
    const wanted = e.mail || e.calendar || e.contacts;
    let w = this.users.get(owner);
    if (!wanted) {
      if (w) void this.release(w, owner);
      this.armReconcile();
      return;
    }
    w ??= this.create(owner);
    if (e.credential !== undefined && w.stamp !== e.credential.stamp) {
      // A new app password: what was learned about the old one (refused, no calendar access) does not apply.
      w.stamp = e.credential.stamp;
      w.mail.authStrikes = 0;
      w.mail.failures = 0;
      w.dav.authStrikes = 0;
      w.dav.failures = 0;
      if (w.mail.state === 'needs_attention') w.mail.state = 'starting';
      if (w.dav.state === 'needs_attention' || w.dav.state === 'needs_access') w.dav.state = 'starting';
    }
    if (e.mail && !w.mail.busy && w.mail.state !== 'needs_attention') {
      // A phone that has just spoken up should have the inbox held open at once, not at the next poll; but never more often than
      // every half minute, and never while errors are backing off.
      const now = this.clock.now();
      const kick = e.active && w.mail.watch === undefined && w.mail.failures === 0 && (w.mail.kickedAt === undefined || now - w.mail.kickedAt >= KICK_GAP_MS);
      if (w.mail.cancel === undefined || kick) {
        if (kick) w.mail.kickedAt = now;
        this.arm(w, 'mail', this.spread(e.active ? Math.min(500, this.timing.startSpreadMs) : this.timing.startSpreadMs / 2));
      }
    }
    if ((e.calendar || e.contacts) && w.dav.cancel === undefined && !w.dav.busy && w.dav.state !== 'needs_attention' && w.dav.state !== 'needs_access') this.arm(w, 'dav', this.spread(this.timing.startSpreadMs));
    this.armReconcile();
  }

  private create(user: string): UserWatch {
    const w: UserWatch = {
      user,
      gone: false,
      stamp: undefined,
      mail: {
        mode: 'off',
        state: 'starting',
        baseline: undefined,
        watch: undefined,
        session: undefined,
        releaseSlot: undefined,
        burst: undefined,
        busy: false,
        cancel: undefined,
        failures: 0,
        authStrikes: 0,
        lastCheckedAt: undefined,
        kickedAt: undefined,
        lastChangeAt: undefined,
      },
      dav: { state: 'starting', baselines: new Map(), busy: false, cancel: undefined, failures: 0, authStrikes: 0, watching: new Set(), lastChangeAt: { calendar: undefined, contacts: undefined } },
    };
    this.users.set(user, w);
    return w;
  }

  /** Forgets a person who no longer has anything to watch: no timer and no connection is left. */
  private async release(w: UserWatch, owner: string): Promise<void> {
    w.gone = true;
    this.users.delete(owner);
    w.mail.cancel?.();
    w.dav.cancel?.();
    w.mail.burst?.cancel?.();
    await this.closeWatch(w);
  }

  /** The one timer that looks again at who has phones. It exists only while somebody does. */
  private armReconcile(): void {
    if (!this.running) return;
    const needed = this.store.owners().length > 0;
    if (!needed) {
      this.cancelReconcile?.();
      this.cancelReconcile = undefined;
      return;
    }
    if (this.cancelReconcile !== undefined) return;
    this.cancelReconcile = this.clock.setTimer(() => {
      this.cancelReconcile = undefined;
      for (const owner of new Set([...this.store.owners(), ...this.users.keys()])) this.reconcile(owner);
      this.armReconcile();
    }, jittered(this.timing.reconcileMs, this.timing.jitter, this.random));
  }

  private eligibility(owner: string): Eligibility {
    const now = this.clock.now();
    const devices: DeviceView[] = this.store.list(owner).filter((device) => device.push === 'registered' && this.notifier.covers(device.platform));
    const wants = (hint: Hint): boolean => devices.some((device) => wantsHint(device.notifications, hint));
    const live = devices.filter((device) => now - device.lastSeenAt <= this.timing.activeWindowMs);
    const info = this.credentials.info(owner);
    let access: BackgroundAccess = 'ready';
    if (!info) access = 'missing';
    else if (info.rejected) access = 'rejected';
    else if (!info.readable) access = 'unreadable';
    const password = access === 'ready' ? this.credentials.password(owner) : undefined;
    const usable = info !== undefined && password !== undefined;
    return {
      mail: usable && wants('mail'),
      calendar: usable && wants('calendar') && this.store.davDeniedFor(owner) !== info.createdAt,
      contacts: usable && wants('contacts') && this.store.davDeniedFor(owner) !== info.createdAt,
      active: live.length > 0,
      activeUntil: Math.max(0, ...live.map((device) => device.lastSeenAt)) + this.timing.activeWindowMs,
      access: access === 'ready' && password === undefined ? 'unreadable' : access,
      davDenied: info !== undefined && this.store.davDeniedFor(owner) === info.createdAt,
      credential: usable ? { password, stamp: info.createdAt, imapRejected: info.imap === 'rejected' } : undefined,
    };
  }

  // ---- timers -------------------------------------------------------------------------------------------------------

  private arm(w: UserWatch, source: 'mail' | 'dav', delayMs: number): void {
    if (!this.running || w.gone) return;
    const slot = source === 'mail' ? w.mail : w.dav;
    slot.cancel?.();
    slot.cancel = this.clock.setTimer(() => {
      slot.cancel = undefined;
      void (source === 'mail' ? this.mailStep(w) : this.davStep(w));
    }, Math.max(0, delayMs));
  }

  /** A delay of up to `ceiling`, so that watchers started together do not all ask together. */
  private spread(ceiling: number): number {
    return Math.floor(this.random() * ceiling);
  }

  private backoff(failures: number): number {
    return jittered(Math.min(this.timing.backoffMaxMs, this.timing.backoffBaseMs * 2 ** Math.max(0, failures - 1)), this.timing.jitter, this.random);
  }

  // ---- mail ---------------------------------------------------------------------------------------------------------

  private async mailStep(w: UserWatch): Promise<void> {
    if (w.mail.busy || w.gone || !this.running) return;
    w.mail.busy = true;
    let next: number | undefined;
    try {
      next = await this.mailWork(w);
    } catch {
      w.mail.failures += 1;
      w.mail.state = 'unreachable';
      next = this.backoff(w.mail.failures);
    } finally {
      w.mail.busy = false;
    }
    if (next !== undefined && w.mail.cancel === undefined) this.arm(w, 'mail', next);
  }

  /** One look at one person's mail. Returns when to look again, or undefined when there is nothing more to do until something changes. */
  private async mailWork(w: UserWatch): Promise<number | undefined> {
    const e = this.eligibility(w.user);
    const { mail } = w;
    if (!e.mail || e.credential === undefined) {
      await this.closeWatch(w);
      mail.mode = 'off';
      return undefined;
    }
    if (e.credential.imapRejected || mail.state === 'needs_attention') {
      await this.closeWatch(w);
      mail.mode = 'off';
      mail.state = 'needs_attention';
      return undefined;
    }
    const recheck = Math.max(SECOND_MS, e.activeUntil - this.clock.now() + SECOND_MS);
    if (mail.watch) {
      if (e.active) return recheck;
      await this.closeWatch(w);
    }
    if (e.active) {
      const opened = await this.openWatch(w, e.credential);
      if (opened.kind === 'open') return recheck;
      if (opened.kind === 'retry') return opened.delayMs;
    }
    return this.pollMail(w, e.credential);
  }

  private async openWatch(w: UserWatch, credential: NonNullable<Eligibility['credential']>): Promise<OpenResult> {
    const { mail } = w;
    const slot = this.imapGate.tryTake(this.idleLimit);
    if (!slot) return { kind: 'fallback' };
    const poll = this.pollGate.tryTake();
    if (!poll) {
      slot();
      return { kind: 'retry', delayMs: this.spread(3 * SECOND_MS) + SECOND_MS };
    }
    const reservation = this.throttle.reserve(THROTTLE_CLIENT, w.user);
    if (!reservation.allowed) {
      slot();
      poll();
      return { kind: 'retry', delayMs: jittered(reservation.retryAfterSeconds * SECOND_MS, this.timing.jitter, this.random) };
    }
    const session = {};
    try {
      const watch = await this.mailProbe.watch(w.user, credential.password, {
        onNew: (count) => {
          this.mailEvent(w, session, { new: count });
        },
        onOther: () => {
          this.mailEvent(w, session, { other: true });
        },
        onClosed: (failure) => {
          this.mailClosed(w, session, failure);
        },
      });
      reservation.release();
      if (w.gone || !this.running) {
        slot();
        await watch.close();
        return { kind: 'retry', delayMs: this.timing.mailPollMs };
      }
      mail.watch = watch;
      mail.session = session;
      mail.releaseSlot = slot;
      mail.mode = 'idle';
      mail.state = 'ok';
      mail.failures = 0;
      mail.authStrikes = 0;
      mail.lastCheckedAt = this.clock.now();
      this.compare(w, watch.snapshot, true);
      return { kind: 'open' };
    } catch (error) {
      slot();
      return {
        kind: 'retry',
        delayMs: this.mailFailed(w, error, () => {
          reservation.release();
        }),
      };
    } finally {
      poll();
    }
  }

  private async pollMail(w: UserWatch, credential: NonNullable<Eligibility['credential']>): Promise<number | undefined> {
    const { mail } = w;
    const slot = this.imapGate.tryTake();
    if (!slot) return this.spread(5 * SECOND_MS) + SECOND_MS;
    const poll = this.pollGate.tryTake();
    if (!poll) {
      slot();
      return this.spread(3 * SECOND_MS) + SECOND_MS;
    }
    const reservation = this.throttle.reserve(THROTTLE_CLIENT, w.user);
    if (!reservation.allowed) {
      slot();
      poll();
      return jittered(reservation.retryAfterSeconds * SECOND_MS, this.timing.jitter, this.random);
    }
    try {
      const snapshot = await this.mailProbe.status(w.user, credential.password);
      reservation.release();
      mail.mode = 'poll';
      mail.state = 'ok';
      mail.failures = 0;
      mail.authStrikes = 0;
      mail.lastCheckedAt = this.clock.now();
      this.compare(w, snapshot, false);
      return jittered(this.timing.mailPollMs, this.timing.jitter, this.random);
    } catch (error) {
      return this.mailFailed(w, error, () => {
        reservation.release();
      });
    } finally {
      slot();
      poll();
    }
  }

  /**
   * Compares what the inbox shows now with what it showed last time and announces the difference. The first look only records.
   * A look that follows IDLE has no unread count (SELECT does not give one), so only the numbers both sides have are compared.
   */
  private compare(w: UserWatch, now: MailSnapshot, fromSelect: boolean): void {
    const { mail } = w;
    const before = mail.baseline;
    mail.baseline = fromSelect && before ? { ...now, unseen: before.unseen, highestModseq: now.highestModseq ?? before.highestModseq } : now;
    if (!before) return;
    if (now.uidValidity !== before.uidValidity) {
      this.announce(w, { hint: 'mail', kind: 'update', count: undefined, preview: undefined });
      return;
    }
    if (now.uidNext > before.uidNext) {
      void this.announceNew(w, now.uidNext - before.uidNext, before.uidNext);
      return;
    }
    const changed =
      (before.unseen !== undefined && now.unseen !== undefined && before.unseen !== now.unseen) ||
      (before.highestModseq !== undefined && now.highestModseq !== undefined && before.highestModseq !== now.highestModseq) ||
      now.messages !== before.messages;
    if (changed) this.announce(w, { hint: 'mail', kind: 'update', count: undefined, preview: undefined });
  }

  /** What IDLE reports. Several events close together become one change. */
  private mailEvent(w: UserWatch, session: object, event: { new?: number; other?: boolean }): void {
    const { mail } = w;
    if (mail.session !== session || w.gone) return;
    const burst = (mail.burst ??= { new: 0, other: false, sinceUid: mail.baseline?.uidNext ?? 0, cancel: undefined });
    burst.new += event.new ?? 0;
    burst.other ||= event.other === true;
    if (mail.baseline && event.new !== undefined) {
      mail.baseline = { ...mail.baseline, uidNext: mail.baseline.uidNext + event.new, messages: mail.baseline.messages + event.new };
    }
    burst.cancel ??= this.clock.setTimer(() => {
      mail.burst = undefined;
      if (w.gone || mail.session !== session) return;
      if (burst.new > 0) void this.announceNew(w, burst.new, burst.sinceUid);
      else if (burst.other) this.announce(w, { hint: 'mail', kind: 'update', count: undefined, preview: undefined });
    }, this.timing.burstMs);
  }

  /** The IDLE connection ended without being asked to. */
  private mailClosed(w: UserWatch, session: object, failure: ImapFailure): void {
    const { mail } = w;
    if (mail.session !== session || w.gone) return;
    mail.session = undefined;
    mail.watch = undefined;
    mail.releaseSlot?.();
    mail.releaseSlot = undefined;
    mail.burst?.cancel?.();
    mail.burst = undefined;
    mail.mode = 'off';
    const delay = failure.kind === 'auth' ? this.authFailure(w, 'mail') : this.failure(w, 'mail');
    if (delay !== undefined) this.arm(w, 'mail', delay);
  }

  private async closeWatch(w: UserWatch): Promise<void> {
    const { mail } = w;
    const watch = mail.watch;
    mail.watch = undefined;
    mail.session = undefined;
    mail.releaseSlot?.();
    mail.releaseSlot = undefined;
    mail.burst?.cancel?.();
    mail.burst = undefined;
    if (mail.baseline) mail.baseline = { ...mail.baseline, unseen: undefined, highestModseq: undefined };
    await watch?.close().catch(() => undefined);
  }

  /** What to do after a failed mail request: returns the delay before the next try, or undefined when the source is given up. */
  private mailFailed(w: UserWatch, error: unknown, release: () => void): number | undefined {
    if (error instanceof ImapFailure && error.kind === 'auth') return this.authFailure(w, 'mail');
    release();
    return this.failure(w, 'mail');
  }

  private async announceNew(w: UserWatch, count: number, sinceUid: number): Promise<void> {
    let preview: Change['preview'];
    if (this.notifier.wantsPreview(w.user)) preview = await this.readPreview(w, sinceUid);
    this.announce(w, { hint: 'mail', kind: 'new', count, preview });
  }

  /** The sender and subject of the newest new message, read from its envelope. Only called when a phone has opted in; a failure just means no preview. */
  private async readPreview(w: UserWatch, sinceUid: number): Promise<Change['preview']> {
    try {
      const open = w.mail.watch;
      if (open) return await open.preview(sinceUid);
      const credential = this.eligibility(w.user).credential;
      const slot = this.imapGate.tryTake();
      if (!slot || credential === undefined) {
        slot?.();
        return undefined;
      }
      const reservation = this.throttle.reserve(THROTTLE_CLIENT, w.user);
      if (!reservation.allowed) {
        slot();
        return undefined;
      }
      try {
        const found = await this.mailProbe.preview(w.user, credential.password, sinceUid);
        reservation.release();
        return found;
      } catch (error) {
        if (!(error instanceof ImapFailure && error.kind === 'auth')) reservation.release();
        return undefined;
      } finally {
        slot();
      }
    } catch {
      return undefined;
    }
  }

  private announce(w: UserWatch, change: Change): void {
    if (w.gone) return;
    if (change.hint === 'mail') w.mail.lastChangeAt = this.clock.now();
    else if (change.hint === 'calendar') w.dav.lastChangeAt.calendar = this.clock.now();
    else w.dav.lastChangeAt.contacts = this.clock.now();
    this.notifier.notify(w.user, change);
  }

  // ---- calendars and address books ------------------------------------------------------------------------------------

  private async davStep(w: UserWatch): Promise<void> {
    if (w.dav.busy || w.gone || !this.running) return;
    w.dav.busy = true;
    let next: number | undefined;
    try {
      next = await this.davWork(w);
    } catch {
      next = this.failure(w, 'dav');
    } finally {
      w.dav.busy = false;
    }
    if (next !== undefined && w.dav.cancel === undefined) this.arm(w, 'dav', next);
  }

  private async davWork(w: UserWatch): Promise<number | undefined> {
    const e = this.eligibility(w.user);
    const { dav } = w;
    const kinds: DavKind[] = [...(e.calendar ? (['Calendar'] as const) : []), ...(e.contacts ? (['Contacts'] as const) : [])];
    dav.watching = new Set(kinds);
    if (kinds.length === 0 || e.credential === undefined) {
      if (e.credential !== undefined && this.store.davDeniedFor(w.user) === e.credential.stamp) dav.state = 'needs_access';
      return undefined;
    }
    const every = e.active ? this.timing.davActiveMs : this.timing.davIdleMs;
    const poll = this.pollGate.tryTake();
    if (!poll) return this.spread(3 * SECOND_MS) + SECOND_MS;
    const reservation = this.throttle.reserve(THROTTLE_CLIENT, w.user);
    if (!reservation.allowed) {
      poll();
      return jittered(reservation.retryAfterSeconds * SECOND_MS, this.timing.jitter, this.random);
    }
    try {
      let reports = 0;
      for (const kind of kinds) {
        const listed = await this.davProbe.collections(w.user, e.credential.password, kind);
        const known = dav.baselines.get(kind);
        const fresh = new Map(listed.map((collection) => [collection.href, collection]));
        if (known) {
          let changes = 0;
          for (const collection of listed) {
            const before = known.get(collection.href);
            if (!before) {
              changes += 1;
            } else if (collection.ctag !== before.ctag || collection.syncToken !== before.syncToken) {
              if (collection.syncToken !== undefined && before.syncToken !== undefined && reports < MAX_REPORTS_PER_ROUND) {
                reports += 1;
                const counted = await this.countChanges(w, e.credential.password, collection, before.syncToken);
                changes += counted.count;
                if (counted.syncToken !== undefined) fresh.set(collection.href, { ...collection, syncToken: counted.syncToken });
              } else {
                changes += 1;
              }
            }
          }
          for (const href of known.keys()) if (!fresh.has(href)) changes += 1;
          if (changes > 0) this.announce(w, { hint: kind === 'Calendar' ? 'calendar' : 'contacts', kind: 'update', count: changes, preview: undefined });
        }
        dav.baselines.set(kind, fresh);
      }
      reservation.release();
      dav.state = 'ok';
      dav.failures = 0;
      dav.authStrikes = 0;
      return jittered(every, this.timing.jitter, this.random);
    } catch (error) {
      if (error instanceof DavFailure && error.kind === 'auth') return this.authFailure(w, 'dav');
      reservation.release();
      return this.failure(w, 'dav');
    } finally {
      poll();
    }
  }

  /** How many things changed in one collection since a sync token. A token the server no longer knows counts as one unknown change. */
  private async countChanges(w: UserWatch, password: string, collection: DavCollection, since: string): Promise<{ count: number; syncToken: string | undefined }> {
    try {
      const answer = await this.davProbe.changes(w.user, password, collection.href, since);
      return { count: answer.changed + answer.removed, syncToken: answer.syncToken };
    } catch (error) {
      if (error instanceof DavFailure && error.kind === 'token') return { count: 1, syncToken: undefined };
      throw error;
    }
  }

  // ---- errors -------------------------------------------------------------------------------------------------------

  /** A request failed without the server refusing the password. The wait doubles with every failure in a row. */
  private failure(w: UserWatch, source: 'mail' | 'dav'): number {
    const slot = source === 'mail' ? w.mail : w.dav;
    slot.failures += 1;
    slot.state = 'unreachable';
    return this.backoff(slot.failures);
  }

  /**
   * The server refused the app password. The first time it is tried once more after a while; the second time in a row the source is
   * given up and remembered: for mail as the IMAP state of the stored password (what the scheduler does as well), for calendars and
   * address books as a note that this password has no DAV access. Nothing asks again until the password is replaced. Every refused
   * login counts against mailcow's protection for this server's address, so it must not repeat.
   */
  private authFailure(w: UserWatch, source: 'mail' | 'dav'): number | undefined {
    const slot = source === 'mail' ? w.mail : w.dav;
    slot.authStrikes += 1;
    if (slot.authStrikes < 2) {
      slot.state = 'unreachable';
      return this.timing.authRetryMs;
    }
    this.log?.warn({ source }, 'the mail server refused the background access app password; this source is no longer watched');
    if (source === 'mail') {
      w.mail.state = 'needs_attention';
      void this.credentials.markImapRejected(w.user).catch(() => undefined);
    } else {
      w.dav.state = 'needs_access';
      if (w.stamp !== undefined) void this.store.markDavDenied(w.user, w.stamp).catch(() => undefined);
    }
    return undefined;
  }
}
