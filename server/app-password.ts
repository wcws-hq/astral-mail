import { randomBytes, randomInt } from 'node:crypto';
import type { ClientInfo, SignInLog } from './audit.ts';
import { describeClient, UNKNOWN_CLIENT } from './audit.ts';
import { APP_NAME_PREFIX, MailcowApiError, type ApiState, type MailcowApi, type MailcowFailure } from './mailcow-api.ts';
import type { CredentialView, Scheduler } from './scheduler.ts';
import { normalizeOwner, type ScheduleStore } from './schedule-store.ts';
import type { LoginThrottle } from './throttle.ts';

const LOWER = 'abcdefghijklmnopqrstuvwxyz';
const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const DIGITS = '0123456789';
/** Characters that need no quoting in SMTP AUTH or IMAP LOGIN. mailcow's password rules may ask for a character that is not a letter or digit. */
const SPECIAL = '-_.';
const PASSWORD_LENGTH = 48;
const SWEEP_MS = 5 * 60_000;
const SETUPS_PER_USER = 6;
const SETUP_WINDOW_MS = 60 * 60_000;
const NAME_SUFFIX_BYTES = 3;
const MAX_TRACKED_USERS = 10_000;

/** One byte value per draw, thrown away when it would make some characters likelier than others. */
function pick(alphabet: string): string {
  const limit = 256 - (256 % alphabet.length);
  for (;;) {
    const [byte = 0] = randomBytes(1);
    if (byte < limit) return alphabet.charAt(byte % alphabet.length);
  }
}

/**
 * A new app password: 48 characters from letters, digits and `-_.`, with at least one of each kind so any of mailcow's
 * password rules (length, letters, digits, upper and lower case, a special character) is met. It comes from the system's
 * random source and is shuffled with the same source.
 */
export function generateAppPassword(): string {
  const all = LOWER + UPPER + DIGITS + SPECIAL;
  const characters = [pick(LOWER), pick(UPPER), pick(DIGITS), pick(SPECIAL)];
  while (characters.length < PASSWORD_LENGTH) characters.push(pick(all));
  for (let index = characters.length - 1; index > 0; index -= 1) {
    const swap = randomInt(index + 1);
    const held = characters[index] ?? '';
    characters[index] = characters[swap] ?? '';
    characters[swap] = held;
  }
  return characters.join('');
}

interface Log {
  info(fields: object, message: string): void;
  warn(fields: object, message: string): void;
}

/** What the Settings card needs to know about automatic setup. It never contains the API key or an app password. */
export interface AutoSetupView {
  /** What the last call to mailcow showed about the key; `unknown` until one has been made. */
  readonly state: ApiState;
  /** Seconds until this server tries mailcow again after the key was refused; 0 when it is not paused. */
  readonly retryAfterSeconds: number;
  /** The name each app password starts with in mailcow. */
  readonly appName: string;
  /** Whether IMAP is granted as well as SMTP. */
  readonly imap: boolean;
  /** App passwords in mailcow that this server still has to delete. */
  readonly pendingRemovals: number;
}

export type SetupFailure = 'key_refused' | 'key_read_only' | 'mailcow_unavailable' | 'mailcow_refused' | 'verification_failed' | 'throttled' | 'rate_limited' | 'pending_limit';

export type SetupResult =
  | { readonly ok: true; readonly credential: CredentialView; readonly revocation: Revocation }
  | { readonly ok: false; readonly reason: SetupFailure; readonly retryAfterSeconds?: number };

/** What happened to an app password this server created earlier, when it replaced or removed it. */
type Revocation = 'none' | 'done' | 'pending';

export interface RemoveResult {
  readonly cancelled: number;
  readonly revocation: Revocation;
}

export interface Requester {
  readonly username: string;
  readonly ip: string;
  readonly client: ClientInfo;
}

export interface AppPasswordOptions {
  readonly api: MailcowApi;
  readonly store: ScheduleStore;
  readonly scheduler: Scheduler;
  readonly throttle: LoginThrottle;
  readonly audit: SignInLog;
  readonly log: Log;
  /** Also grant calendar and contacts access (DAV) to the app passwords created here. True only when the phone app's change watcher runs. */
  readonly dav?: boolean;
  readonly now?: () => number;
}

/** Who is asking, for the audit log: the signed-in mailbox (never anything from the request body), and the client's network and browser. */
export function requesterOf(req: { readonly ip: string; readonly headers: { readonly 'user-agent'?: string | undefined } }, username: string): Requester {
  return { username, ip: req.ip, client: describeClient(req.headers['user-agent'], req.ip) };
}

function failureFor(kind: MailcowFailure): SetupFailure {
  switch (kind) {
    case 'unauthorized':
    case 'blocked':
      return 'key_refused';
    case 'forbidden':
      return 'key_read_only';
    case 'rejected':
    case 'invalid_mailbox':
      return 'mailcow_refused';
    case 'verification_failed':
      return 'verification_failed';
    default:
      return 'mailcow_unavailable';
  }
}

/**
 * Creates and revokes the app password that scheduled send, snooze and follow-up reminders use, through the mailcow API.
 *
 * Everything here acts on the mailbox of the person asking and on nothing else: the caller hands over the signed-in
 * username, the client only lists, creates and deletes that mailbox's app passwords, and only ones whose name starts with
 * APP_NAME_PREFIX. The new password is made here, sent to mailcow once, checked with SMTP (and IMAP) through the shared
 * sign-in throttle, stored encrypted like a pasted one, and never handed to the browser or logged.
 *
 * A password that may exist in mailcow but is not stored (a creation that was cut short, a replaced or removed one that
 * mailcow could not delete) is written to the store as a waiting deletion first and retried until mailcow confirms, so
 * it is never forgotten. Work for one person runs one at a time.
 */
export class AppPasswords {
  private readonly api: MailcowApi;
  private readonly store: ScheduleStore;
  private readonly scheduler: Scheduler;
  private readonly throttle: LoginThrottle;
  private readonly audit: SignInLog;
  private readonly log: Log;
  private readonly dav: boolean;
  private readonly now: () => number;
  private readonly chains = new Map<string, Promise<unknown>>();
  private readonly attempts = new Map<string, number[]>();
  private timer: NodeJS.Timeout | undefined;

  public constructor(options: AppPasswordOptions) {
    this.api = options.api;
    this.store = options.store;
    this.scheduler = options.scheduler;
    this.throttle = options.throttle;
    this.audit = options.audit;
    this.log = options.log;
    this.dav = options.dav ?? false;
    this.now = options.now ?? Date.now;
  }

  /** Checks the key once with a harmless read and logs one line. Never throws and never logs a secret. */
  public async selfCheck(): Promise<void> {
    try {
      const version = await this.api.ping();
      this.log.info({ version }, 'mailcow API key accepted; app passwords can be set up automatically');
    } catch (error) {
      const kind = error instanceof MailcowApiError ? error.kind : 'unreachable';
      const hint = kind === 'unauthorized' ? ' (wrong key, or its allowed addresses do not include this server)' : '';
      this.log.warn({ kind }, `mailcow API check failed${hint}; automatic app password setup is not working, pasting one by hand still is`);
    }
  }

  /** Starts retrying app passwords that still have to be deleted in mailcow. */
  public start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.sweepAll();
    }, SWEEP_MS);
    this.timer.unref();
  }

  public stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  public view(username: string): AutoSetupView {
    return {
      state: this.api.state,
      retryAfterSeconds: this.api.retryAfterSeconds,
      appName: APP_NAME_PREFIX,
      imap: this.scheduler.imapAvailable,
      pendingRemovals: this.store.pendingRevocations(username).length,
    };
  }

  /** Creates (or, when one exists, replaces) the person's app password in mailcow and stores it. The caller has already checked their mailbox password. */
  public setup(who: Requester): Promise<SetupResult> {
    return this.locked(who.username, () => this.create(who));
  }

  /**
   * The same as setup(), for the automatic path at sign-in: `needed` is asked once this person's turn has come, so work that
   * queued behind another run (a second sign-in, a removal) does not create an app password nobody wants any more.
   * Answers 'skipped' when it is not needed.
   */
  public setupIfNeeded(who: Requester, needed: () => boolean): Promise<SetupResult | 'skipped'> {
    return this.locked(who.username, async () => (needed() ? await this.create(who) : 'skipped'));
  }

  private async create(who: Requester): Promise<SetupResult> {
    if (this.api.retryAfterSeconds > 0) return { ok: false, reason: 'key_refused', retryAfterSeconds: this.api.retryAfterSeconds };
    if (!this.allowAttempt(who.username)) return { ok: false, reason: 'rate_limited', retryAfterSeconds: this.attemptRetryAfter(who.username) };
    // Clear out what an earlier run left behind first, so waiting deletions do not pile up.
    await this.revoke(who, { quiet: true });
    const previous = this.store.credential(who.username);
    const name = `${APP_NAME_PREFIX} ${randomBytes(NAME_SUFFIX_BYTES).toString('hex')}`;
    const password = generateAppPassword();
    const imap = this.scheduler.imapAvailable;

    // Written before mailcow is asked, so a crash between the two leaves a note that a password of this name may exist.
    if (!(await this.store.addPendingRevocation(who.username, { name }))) return { ok: false, reason: 'pending_limit' };

    let id: number;
    try {
      await this.api.createAppPassword(who.username, { name, password, imap, dav: this.dav });
      const created = (await this.api.listOwn(who.username)).find((row) => row.name === name);
      if (!created) throw new MailcowApiError('verification_failed');
      if (!created.active || !created.smtp || created.imap !== imap || created.dav !== this.dav || created.otherProtocols) throw new MailcowApiError('verification_failed');
      id = created.id;
    } catch (error) {
      const kind = error instanceof MailcowApiError ? error.kind : 'unreachable';
      this.log.warn({ kind }, 'creating the app password in mailcow failed');
      // Refusals mean nothing was created. Anything else may have been, so the note stays and the deletion is retried.
      if (kind === 'unauthorized' || kind === 'forbidden' || kind === 'blocked' || kind === 'rejected' || kind === 'invalid_mailbox') {
        await this.store.settlePendingRevocation(who.username, name);
      } else {
        await this.revoke(who, { quiet: true });
      }
      return { ok: false, reason: failureFor(kind) };
    }

    const reservation = this.throttle.reserve(who.ip, who.username);
    if (!reservation.allowed) {
      await this.revoke(who, { quiet: true });
      return { ok: false, reason: 'throttled', retryAfterSeconds: reservation.retryAfterSeconds };
    }
    const saved = await this.scheduler.saveCredential(who.username, password, { name, id });
    if (!saved.ok) {
      if (saved.reason === 'unreachable') reservation.release();
      this.log.warn({ reason: saved.reason }, 'the new app password was not accepted by the mail server');
      await this.revoke(who, { quiet: true });
      return { ok: false, reason: saved.reason === 'unreachable' ? 'mailcow_unavailable' : 'verification_failed' };
    }
    if (saved.credential.imap !== 'rejected') reservation.release();

    this.audit.recordAction(who.username, previous?.managed ? 'app_password_rotated' : 'app_password_created', who.client);
    this.log.info({ replaced: previous !== undefined }, 'app password created in mailcow and stored');
    const revocation = this.store.pendingRevocations(who.username).length === 0 ? 'none' : await this.revoke(who, { quiet: false });
    return { ok: true, credential: this.scheduler.credential(who.username), revocation };
  }

  /** Forgets the stored app password, cancels what was queued with it and deletes it in mailcow (or keeps retrying when mailcow cannot be reached). */
  public remove(who: Requester): Promise<RemoveResult> {
    return this.locked(who.username, async () => {
      const cancelled = await this.scheduler.removeCredential(who.username);
      const revocation = this.store.pendingRevocations(who.username).length === 0 ? 'none' : await this.revoke(who, { quiet: false });
      return { cancelled, revocation };
    });
  }

  /** Tries again to delete the app passwords that are waiting to be deleted. Returns how many still wait. */
  public retry(who: Requester): Promise<number> {
    return this.locked(who.username, async () => {
      await this.revoke(who, { quiet: false });
      return this.store.pendingRevocations(who.username).length;
    });
  }

  /** After a pasted app password replaced one this server created: delete the old one in mailcow. */
  public afterReplace(who: Requester): Promise<void> {
    return this.locked(who.username, async () => {
      if (this.store.pendingRevocations(who.username).length > 0) await this.revoke(who, { quiet: false });
    });
  }

  private async sweepAll(): Promise<void> {
    if (this.api.retryAfterSeconds > 0) return;
    for (const username of this.store.usersWithPendingRevocations()) {
      await this.locked(username, () => this.revoke({ username, ip: '', client: UNKNOWN_CLIENT }, { quiet: false })).catch(() => undefined);
    }
  }

  /**
   * Deletes what is waiting to be deleted for one person. An entry is forgotten only when mailcow no longer lists the
   * password (it was deleted now, or earlier). On a failure the rest waits for the next try. Returns what is left.
   */
  private async revoke(who: Requester, options: { readonly quiet: boolean }): Promise<Revocation> {
    const entries = this.store.pendingRevocations(who.username);
    if (entries.length === 0) return 'none';
    const inUse = this.store.credential(who.username)?.managed?.name;
    for (const entry of entries) {
      if (entry.name === inUse) {
        // The password that is stored and working is never deleted by a leftover note.
        await this.store.settlePendingRevocation(who.username, entry.name);
        continue;
      }
      try {
        await this.api.removeOwn(who.username, { id: entry.id, name: entry.name });
      } catch (error) {
        const kind = error instanceof MailcowApiError ? error.kind : 'unreachable';
        if (entry.attempts === 0) this.audit.recordAction(who.username, 'app_password_removal_pending', who.client);
        await this.store.notePendingFailure(who.username, entry.name, kind);
        this.log.warn({ kind }, 'deleting an app password in mailcow failed; it will be retried');
        return 'pending';
      }
      await this.store.settlePendingRevocation(who.username, entry.name);
      if (!options.quiet) this.audit.recordAction(who.username, 'app_password_removed', who.client);
      this.log.info({}, 'app password deleted in mailcow');
    }
    return 'done';
  }

  private allowAttempt(username: string): boolean {
    const now = this.now();
    const key = normalizeOwner(username);
    const recent = (this.attempts.get(key) ?? []).filter((time) => time > now - SETUP_WINDOW_MS);
    if (recent.length >= SETUPS_PER_USER) {
      this.attempts.set(key, recent);
      return false;
    }
    recent.push(now);
    if (!this.attempts.has(key) && this.attempts.size >= MAX_TRACKED_USERS) {
      const oldest = this.attempts.keys().next().value;
      if (oldest !== undefined) this.attempts.delete(oldest);
    }
    this.attempts.set(key, recent);
    return true;
  }

  private attemptRetryAfter(username: string): number {
    const first = this.attempts.get(normalizeOwner(username))?.[0] ?? this.now();
    return Math.max(1, Math.ceil((first + SETUP_WINDOW_MS - this.now()) / 1000));
  }

  /** Runs `work` after everything already running for the same person has finished. */
  private locked<T>(username: string, work: () => Promise<T>): Promise<T> {
    const key = normalizeOwner(username);
    const result = (this.chains.get(key) ?? Promise.resolve()).then(work);
    const settled = result.catch(() => undefined);
    this.chains.set(key, settled);
    void settled.finally(() => {
      if (this.chains.get(key) === settled) this.chains.delete(key);
    });
    return result;
  }
}
