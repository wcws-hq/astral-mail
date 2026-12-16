import { createHash, randomBytes } from 'node:crypto';
import { generateAppPassword, type Requester } from './app-password.ts';
import type { SignInLog } from './audit.ts';
import { MailcowApiError, PHONE_SYNC_NAME_PREFIX, type MailcowApi, type MailcowFailure } from './mailcow-api.ts';
import { buildPhoneSyncProfile } from './phone-sync-profile.ts';
import { normalizeOwner } from './schedule-store.ts';
import { WindowLimiter } from './window-limiter.ts';

/** Phone sync passwords one mailbox may hold at once. */
export const MAX_PHONE_SYNC_PASSWORDS = 5;
/** How long the profile address works, and how many times it can be read inside that time. */
const PROFILE_TTL_SECONDS = 300;
const PROFILE_MAX_READS = 3;
const CREATIONS_PER_HOUR = 5;
const HOUR_MS = 3_600_000;
const TOKEN_BYTES = 32;
const NAME_SUFFIX_BYTES = 2;
const MAX_NAME_ATTEMPTS = 8;
const DATE_CHARS = 10;
const MAX_PENDING_PROFILES = 500;
const MS_PER_SECOND = 1_000;

interface Log {
  info(fields: object, message: string): void;
  warn(fields: object, message: string): void;
}

interface PhoneSyncPassword {
  readonly id: number;
  readonly name: string;
}

export type PhoneSyncFailure = 'key_refused' | 'key_read_only' | 'mailcow_unavailable' | 'mailcow_refused' | 'verification_failed' | 'limit' | 'rate_limited';

export type CreateResult =
  | { readonly ok: true; readonly token: string; readonly expiresInSeconds: number; readonly password: PhoneSyncPassword }
  | { readonly ok: false; readonly reason: PhoneSyncFailure; readonly retryAfterSeconds?: number };

export type ListResult = { readonly ok: true; readonly passwords: PhoneSyncPassword[] } | { readonly ok: false; readonly reason: PhoneSyncFailure };

export type RevokeResult = { readonly ok: true } | { readonly ok: false; readonly reason: PhoneSyncFailure | 'not_found' };

export interface EasEndpoint {
  readonly host: string;
  readonly ssl: boolean;
}

export interface PhoneSyncOptions {
  readonly api: MailcowApi;
  readonly audit: SignInLog;
  readonly log: Log;
  /** What the profile points the phone at: from the MAILCOW_URL origin (see easEndpoint). */
  readonly endpoint: EasEndpoint;
  readonly now?: () => number;
}

interface PendingProfile {
  readonly username: string;
  readonly passwordId: number;
  /** The whole profile, the app password inside it included. It lives here until it is read PROFILE_MAX_READS times or expires, and nowhere else. */
  readonly profile: string;
  reads: number;
  readonly expiresAt: number;
  readonly timer: NodeJS.Timeout;
}

/**
 * The Exchange ActiveSync endpoint the profile uses: by default the host name and https-ness of the MAILCOW_URL origin, with
 * `overrides.host` and `overrides.ssl` (MOBILE_EAS_HOST and MOBILE_EAS_SSL) replacing either. Undefined when no usable host
 * results (without an override: a port other than the default, which the profile has no place for, or a host that is not a plain
 * name or IPv4 address), so the feature is switched off instead of handing out a profile that cannot work.
 */
export function easEndpoint(origin: string, overrides: { readonly host?: string | undefined; readonly ssl?: boolean | undefined } = {}): EasEndpoint | undefined {
  const url = new URL(origin);
  const ssl = overrides.ssl ?? url.protocol === 'https:';
  // The URL parser drops a port that is the scheme's default, so any port left is one the profile has no place for.
  const host = overrides.host ?? (url.port !== '' || url.hostname.includes(':') ? undefined : url.hostname);
  if (host === undefined) return undefined;
  try {
    buildPhoneSyncProfile({ mailbox: 'probe@example.test', host, ssl, password: 'probe' });
  } catch {
    return undefined;
  }
  return { host, ssl };
}

function failureFor(kind: MailcowFailure): PhoneSyncFailure {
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

const failureOf = (error: unknown): PhoneSyncFailure => failureFor(error instanceof MailcowApiError ? error.kind : 'unreachable');

/** The failures after which mailcow certainly created nothing. Any other might have created the password. */
const NOTHING_CREATED: readonly MailcowFailure[] = ['unauthorized', 'forbidden', 'blocked', 'rejected', 'invalid_mailbox'];

/**
 * Exchange ActiveSync for a phone's calendar and contacts. Creates an app password in mailcow that allows EAS and nothing else,
 * builds the iOS configuration profile that holds it, and keeps that profile in memory under a random one-time token for two
 * minutes. Safari, which opens the profile, has no session, so the token is the only thing that authorises the download.
 *
 * Everything acts on the mailbox of the person asking, through the mailcow client's phone sync methods, which only list, create
 * and delete names that start with PHONE_SYNC_NAME_PREFIX. The app password is never logged, never written to disk, never in
 * a JSON answer and never in an audit entry: it exists in the profile text and in mailcow.
 */
export class PhoneSync {
  private readonly api: MailcowApi;
  private readonly audit: SignInLog;
  private readonly log: Log;
  private readonly now: () => number;
  private readonly creations: WindowLimiter;
  private readonly pending = new Map<string, PendingProfile>();
  private readonly chains = new Map<string, Promise<unknown>>();
  public readonly endpoint: EasEndpoint;

  public constructor(options: PhoneSyncOptions) {
    this.api = options.api;
    this.audit = options.audit;
    this.log = options.log;
    this.endpoint = options.endpoint;
    this.now = options.now ?? Date.now;
    this.creations = new WindowLimiter(CREATIONS_PER_HOUR, HOUR_MS, this.now);
  }

  /** The person's own phone sync passwords. */
  public async list(username: string): Promise<ListResult> {
    try {
      const rows = await this.api.listPhoneSync(username);
      return { ok: true, passwords: rows.map((row) => ({ id: row.id, name: row.name })) };
    } catch (error) {
      this.log.warn({ kind: error instanceof MailcowApiError ? error.kind : 'unreachable' }, 'listing the phone sync passwords failed');
      return { ok: false, reason: failureOf(error) };
    }
  }

  /** Creates a phone sync password and the one-time profile that carries it. The caller has checked the session; the mailbox is the signed-in one. */
  public create(who: Requester): Promise<CreateResult> {
    return this.locked(who.username, () => this.createLocked(who));
  }

  /** Deletes one of the person's own phone sync passwords in mailcow and drops its profile when it was not downloaded yet. */
  public revoke(who: Requester, id: number): Promise<RevokeResult> {
    return this.locked(who.username, async () => {
      try {
        const removed = await this.api.removePhoneSync(who.username, { id });
        for (const [key, entry] of this.pending) if (entry.passwordId === id && entry.username === normalizeOwner(who.username)) this.discard(key);
        if (removed === 0) return { ok: false, reason: 'not_found' };
      } catch (error) {
        this.log.warn({ kind: error instanceof MailcowApiError ? error.kind : 'unreachable' }, 'deleting a phone sync password in mailcow failed');
        return { ok: false, reason: failureOf(error) };
      }
      this.audit.recordAction(who.username, 'phone_sync_revoked', who.client);
      this.log.info({}, 'phone sync password deleted in mailcow');
      return { ok: true };
    });
  }

  /**
   * The profile for a token. iOS asks for a profile address more than once (once to show the "Allow" question, again to
   * download after Allow), so a token answers up to PROFILE_MAX_READS times inside the time limit and is gone after that.
   * Undefined for an unknown, used up or expired token.
   */
  public redeem(token: string): string | undefined {
    const key = digest(token);
    const entry = this.pending.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.discard(key);
      return undefined;
    }
    entry.reads += 1;
    if (entry.reads >= PROFILE_MAX_READS) this.discard(key);
    return entry.profile;
  }

  private async createLocked(who: Requester): Promise<CreateResult> {
    if (this.api.retryAfterSeconds > 0) return { ok: false, reason: 'key_refused', retryAfterSeconds: this.api.retryAfterSeconds };
    const username = normalizeOwner(who.username);
    if (this.creations.spent(username)) return { ok: false, reason: 'rate_limited', retryAfterSeconds: HOUR_MS / MS_PER_SECOND };

    let existing: string[];
    try {
      const rows = await this.api.listPhoneSync(username);
      if (rows.length >= MAX_PHONE_SYNC_PASSWORDS) return { ok: false, reason: 'limit' };
      existing = rows.map((row) => row.name);
    } catch (error) {
      this.log.warn({ kind: error instanceof MailcowApiError ? error.kind : 'unreachable' }, 'listing the phone sync passwords failed');
      return { ok: false, reason: failureOf(error) };
    }
    if (!this.creations.take(username)) return { ok: false, reason: 'rate_limited', retryAfterSeconds: HOUR_MS / MS_PER_SECOND };

    const name = this.freshName(existing);
    const password = generateAppPassword();
    let profile: string;
    try {
      // Built before mailcow is asked: a mailbox or host the profile cannot carry is found out while nothing exists yet.
      profile = buildPhoneSyncProfile({ mailbox: username, host: this.endpoint.host, ssl: this.endpoint.ssl, password });
    } catch {
      this.log.warn({}, 'the phone sync profile could not be built');
      return { ok: false, reason: 'mailcow_refused' };
    }

    let created: PhoneSyncPassword;
    try {
      await this.api.createPhoneSyncPassword(username, { name, password });
      const row = (await this.api.listPhoneSync(username)).find((candidate) => candidate.name === name);
      if (!row || !row.active || !row.eas || row.otherProtocols) throw new MailcowApiError('verification_failed');
      created = { id: row.id, name: row.name };
    } catch (error) {
      const kind = error instanceof MailcowApiError ? error.kind : 'unreachable';
      this.log.warn({ kind }, 'creating the phone sync password in mailcow failed');
      if (!NOTHING_CREATED.includes(kind)) await this.removeQuietly(username, name);
      return { ok: false, reason: failureFor(kind) };
    }

    const token = randomBytes(TOKEN_BYTES).toString('base64url');
    this.keep(digest(token), { username, passwordId: created.id, profile });
    this.audit.recordAction(who.username, 'phone_sync_created', who.client);
    this.log.info({}, 'phone sync password created in mailcow');
    return { ok: true, token, expiresInSeconds: PROFILE_TTL_SECONDS, password: created };
  }

  /** A password that may exist but cannot be used (its answer was lost, or mailcow stored it other than asked): delete it again, or leave it listed for the person to revoke. */
  private async removeQuietly(username: string, name: string): Promise<void> {
    try {
      await this.api.removePhoneSync(username, { name });
    } catch (error) {
      this.log.warn({ kind: error instanceof MailcowApiError ? error.kind : 'unreachable' }, 'a phone sync password that was not usable could not be deleted; it stays in the list to revoke');
    }
  }

  private freshName(existing: readonly string[]): string {
    const base = `${PHONE_SYNC_NAME_PREFIX} ${new Date(this.now()).toISOString().slice(0, DATE_CHARS)}`;
    let name = base;
    for (let attempt = 0; existing.includes(name) && attempt < MAX_NAME_ATTEMPTS; attempt += 1) {
      name = `${base} ${randomBytes(NAME_SUFFIX_BYTES).toString('hex')}`;
    }
    return name;
  }

  private keep(key: string, entry: Omit<PendingProfile, 'expiresAt' | 'timer' | 'reads'>): void {
    if (this.pending.size >= MAX_PENDING_PROFILES) {
      const oldest = this.pending.keys().next().value;
      if (oldest !== undefined) this.discard(oldest);
    }
    // The timer only keeps the password from lingering in memory; the expiry itself is checked against the clock when the profile is read.
    const timer = setTimeout(() => {
      this.pending.delete(key);
    }, PROFILE_TTL_SECONDS * MS_PER_SECOND);
    timer.unref();
    this.pending.set(key, { ...entry, reads: 0, expiresAt: this.now() + PROFILE_TTL_SECONDS * MS_PER_SECOND, timer });
  }

  private discard(key: string): void {
    const entry = this.pending.get(key);
    if (entry) clearTimeout(entry.timer);
    this.pending.delete(key);
  }

  /** Runs `work` after everything already running for the same person has finished, so the limit of five cannot be raced. */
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

/** Tokens are looked up by their SHA-256, so what a lookup compares is never something an outsider chose bit by bit. */
function digest(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
