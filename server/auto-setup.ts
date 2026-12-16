import type { AppPasswords, Requester, SetupFailure } from './app-password.ts';
import { normalizeOwner, type ScheduleStore } from './schedule-store.ts';
import type { LoginThrottle } from './throttle.ts';

/** After a failed automatic attempt for a mailbox, the next sign-in does not try again for this long. */
export const AUTO_SETUP_BACKOFF_MS = 60 * 60_000;
/** The one-time notice that background access was set up is dropped after this long without being read. */
const NOTICE_TTL_MS = 24 * 60 * 60_000;
const MAX_TRACKED_USERS = 10_000;
const MS_PER_SECOND = 1_000;

interface Log {
  info(fields: object, message: string): void;
}

/** Why the last automatic attempt failed. `unexpected` is an error inside this server; the others are what AppPasswords reports. */
export type AutoSetupFailure = Exclude<SetupFailure, 'throttled' | 'rate_limited'> | 'unexpected';

/**
 * `waiting`: nothing is set up and nothing is running (the next sign-in will try). `setting_up`: the background task is running.
 * `ready`: a usable app password exists. `failed`: the last attempt failed and the next one waits. `off`: the person turned it off.
 * `needs_attention`: the stored app password stopped working and the next sign-in will replace it.
 */
type AutoSetupState = 'waiting' | 'setting_up' | 'ready' | 'failed' | 'off' | 'needs_attention';

/** What the browser is told about automatic setup. It never contains a password, a key or an address. */
export interface AutoSetupReport {
  /** The person's own choice (on unless they turned it off). */
  readonly enabled: boolean;
  readonly state: AutoSetupState;
  /** With `failed`: why. */
  readonly reason?: AutoSetupFailure;
  /** With `failed`: seconds until the next sign-in may try again. */
  readonly retryAfterSeconds?: number;
  /** True in the one answer that follows a successful automatic setup, so the person is told once. */
  readonly justCreated?: true;
}

export interface AutoSetupOptions {
  readonly passwords: AppPasswords;
  readonly store: ScheduleStore;
  /** The sign-in throttle: a try is skipped while it has no room, so no app password is created only to be thrown away again. */
  readonly throttle: LoginThrottle;
  readonly log: Log;
  readonly now?: () => number;
}

function remember<T>(map: Map<string, T>, key: string, value: T): void {
  if (!map.has(key) && map.size >= MAX_TRACKED_USERS) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

/**
 * Sets up the limited app password in the background right after a successful sign-in, so scheduled send, snooze and
 * follow-up reminders work without the person pasting anything.
 *
 * It never sees the mailbox password: the sign-in has already checked it, and AppPasswords.setup() does not need it (it
 * makes the app password itself through the mailcow API). So nothing secret is held, passed on or logged here, and the
 * sign-in does not wait for the task or fail because of it. The task is AppPasswords' own creation flow, with its guarantees:
 * the signed-in mailbox only, SMTP and IMAP checked through the shared throttle, encrypted storage, rollback on failure, one
 * run per person at a time and its own rate limits.
 *
 * One attempt per sign-in at most, and none while a run is going, while a usable app password exists, after the person turned it
 * off, while the sign-in throttle has no room, or within an hour of a failure for the same mailbox (kept in memory). A failure
 * is never retried in a loop and never reaches the sign-in answer; the log gets a status word and the request id.
 */
export class AutoSetup {
  private readonly passwords: AppPasswords;
  private readonly store: ScheduleStore;
  private readonly throttle: LoginThrottle;
  private readonly log: Log;
  private readonly now: () => number;
  private readonly running = new Map<string, Promise<void>>();
  private readonly failures = new Map<string, { readonly reason: AutoSetupFailure; readonly at: number }>();
  private readonly notices = new Map<string, number>();

  public constructor(options: AutoSetupOptions) {
    this.passwords = options.passwords;
    this.store = options.store;
    this.throttle = options.throttle;
    this.log = options.log;
    this.now = options.now ?? Date.now;
  }

  /** Called after a successful sign-in. Starts the task when it is due and returns at once; the task never throws into the caller. */
  public onSignIn(who: Requester, requestId: string): void {
    const key = normalizeOwner(who.username);
    if (this.running.has(key) || this.backoffSeconds(key) > 0 || !this.needed(who)) return;
    this.running.set(key, this.run(who, key, requestId));
  }

  /** Resolves when no background setup is running any more (used when the server shuts down, so none is cut off half way). */
  public async idle(): Promise<void> {
    while (this.running.size > 0) await Promise.all(this.running.values());
  }

  /** What the Settings card and the schedule dialog show. Reading it hands out the one-time notice, so call it once per answer. */
  public report(username: string): AutoSetupReport {
    const key = normalizeOwner(username);
    const enabled = !this.store.autoSetupOptedOut(key);
    if (this.running.has(key)) return { enabled, state: 'setting_up' };
    const noticeAt = this.notices.get(key);
    this.notices.delete(key);
    if (this.usable(key)) return { enabled, state: 'ready', ...(noticeAt !== undefined && this.now() - noticeAt < NOTICE_TTL_MS ? { justCreated: true as const } : {}) };
    if (!enabled) return { enabled, state: 'off' };
    const failure = this.failures.get(key);
    const wait = this.backoffSeconds(key);
    if (failure && wait > 0) return { enabled, state: 'failed', reason: failure.reason, retryAfterSeconds: wait };
    return { enabled, state: this.store.credential(key) ? 'needs_attention' : 'waiting' };
  }

  /** The person's choice, stored with their credentials. Turning it on clears the memory of an earlier failure. */
  public async setEnabled(username: string, enabled: boolean): Promise<void> {
    await this.store.setAutoSetupOptOut(username, !enabled);
    if (enabled) this.failures.delete(normalizeOwner(username));
  }

  private async run(who: Requester, key: string, requestId: string): Promise<void> {
    let status: string;
    try {
      const result = await this.passwords.setupIfNeeded(who, () => this.needed(who));
      if (result === 'skipped') status = 'skipped';
      else if (result.ok) {
        this.failures.delete(key);
        remember(this.notices, key, this.now());
        status = 'created';
      } else {
        status = result.reason;
        // A busy throttle or the per-person limit is not a fault: nothing is held back and the next sign-in simply tries.
        if (result.reason !== 'throttled' && result.reason !== 'rate_limited') remember(this.failures, key, { reason: result.reason, at: this.now() });
      }
    } catch {
      status = 'unexpected';
      remember(this.failures, key, { reason: 'unexpected', at: this.now() });
    } finally {
      this.running.delete(key);
    }
    this.log.info({ requestId, status }, 'automatic background access setup finished');
  }

  /** Nothing to do when the person turned it off or a usable app password exists; nothing to try while the throttle has no room. */
  private needed(who: Requester): boolean {
    const key = normalizeOwner(who.username);
    if (this.store.autoSetupOptedOut(key) || this.usable(key)) return false;
    const probe = this.throttle.reserve(who.ip, who.username);
    if (!probe.allowed) return false;
    probe.release();
    return true;
  }

  private usable(key: string): boolean {
    const credential = this.store.credential(key);
    return credential !== undefined && credential.readable && !credential.rejected;
  }

  private backoffSeconds(key: string): number {
    const failure = this.failures.get(key);
    if (!failure) return 0;
    return Math.max(0, Math.ceil((failure.at + AUTO_SETUP_BACKOFF_MS - this.now()) / MS_PER_SECOND));
  }
}
