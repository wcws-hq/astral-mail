import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { jobBody, parseJobRows, parseMailboxStats, parseSourceRow, parseSourceRows, SYNC_SOURCE_PREFIX, sourceBody, type MailboxStats, type NewSyncJob, type SyncJobRow, type SyncModel } from './mailcow-syncjobs.ts';

/** Every app password this server creates in mailcow starts with this, so it only ever manages ones it made itself. */
export const APP_NAME_PREFIX = 'astral-mail scheduled send';
/** Every Exchange ActiveSync app password this server creates for a phone starts with this. Neither prefix starts with the other, so each kind only ever touches its own. */
export const PHONE_SYNC_NAME_PREFIX = 'astral-mail phone sync';

const USER_AGENT = 'AstralMail-mailcow-api/1';
const MAX_RESPONSE_BYTES = 512 * 1024;
/** The log of a finished sync job can be long (the runner keeps at most 16 MiB of imapsync's output, mailcow 2026-11); a log beyond this is left unread. */
const MAX_LOG_RESPONSE_BYTES = 17 * 1024 * 1024;
/** What a call answers with when the route does not exist (HTTP 404) and the caller asked to be told instead of failing. */
const MISSING = Symbol('missing');
/** After mailcow answers 401, nothing is sent for this long: every refused key also counts against mailcow's fail2ban for this container's address. */
const UNAUTHORIZED_COOLDOWN_MS = 5 * 60_000;
const MAX_MAILBOX_CHARS = 254;
const LOCAL_PART_PATTERN = /^[a-z0-9._+-]{1,64}$/;
const DOMAIN_LABEL_PATTERN = /^[a-z0-9-]{1,63}$/;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_OK = 200;
const HTTP_REDIRECT_MIN = 300;
const HTTP_REDIRECT_MAX = 399;

/** What went wrong, without any detail that could carry the key, a password or what mailcow said. */
export type MailcowFailure =
  | 'unauthorized'
  | 'forbidden'
  | 'blocked'
  | 'unreachable'
  | 'timeout'
  | 'redirect'
  | 'too_large'
  | 'invalid_response'
  | 'invalid_mailbox'
  | 'http_error'
  | 'rejected'
  | 'verification_failed';

/** The few reasons mailcow gives for refusing a change that this app tells apart; everything else is `unknown`. */
export type MailcowReason = 'password_complexity' | 'access_denied' | 'not_found' | 'exists' | 'in_use' | 'unknown';

const MESSAGES: Readonly<Record<MailcowFailure, string>> = {
  unauthorized: 'mailcow did not accept the API key',
  forbidden: 'mailcow refused the request (the API key may be read-only)',
  blocked: 'mailcow API calls are paused after a refused key',
  unreachable: 'mailcow could not be reached',
  timeout: 'mailcow did not answer in time',
  redirect: 'mailcow answered with a redirect, which is not followed',
  too_large: 'mailcow answered with more data than allowed',
  invalid_response: 'mailcow answered in a way this app does not understand',
  invalid_mailbox: 'the mailbox address is not valid',
  http_error: 'mailcow answered with an error',
  rejected: 'mailcow refused the change',
  verification_failed: 'what mailcow created did not match what was requested',
};

/** An error from the mailcow API. The message is fixed per kind: it never contains the API key, a password or mailcow's own text. */
export class MailcowApiError extends Error {
  public readonly kind: MailcowFailure;
  public readonly status: number | undefined;
  public readonly reason: MailcowReason;

  public constructor(kind: MailcowFailure, details: { status?: number; reason?: MailcowReason } = {}) {
    super(MESSAGES[kind]);
    this.name = 'MailcowApiError';
    this.kind = kind;
    this.status = details.status;
    this.reason = details.reason ?? 'unknown';
  }
}

/** What this app last learned about the API key. */
export type ApiState = 'unknown' | 'ok' | 'unauthorized' | 'forbidden' | 'unreachable';

export interface AppPasswordRow {
  readonly id: number;
  readonly name: string;
  readonly active: boolean;
  readonly smtp: boolean;
  readonly imap: boolean;
  /** Calendar and contacts access (CalDAV and CardDAV), which only the phone app's change watcher uses. */
  readonly dav: boolean;
  /** Any protocol this app never grants (EAS, POP3, Sieve). */
  readonly otherProtocols: boolean;
}

/** A phone sync app password as mailcow holds it: it must allow Exchange ActiveSync and nothing else. */
export interface PhoneSyncRow {
  readonly id: number;
  readonly name: string;
  readonly active: boolean;
  readonly eas: boolean;
  /** Any protocol besides EAS (SMTP, IMAP, DAV, POP3, Sieve): this app never grants one to a phone sync password. */
  readonly otherProtocols: boolean;
}

export interface NewPhoneSyncPassword {
  readonly name: string;
  readonly password: string;
}

export interface NewAppPassword {
  readonly name: string;
  readonly password: string;
  /** Also grant IMAP. SMTP is always granted. */
  readonly imap: boolean;
  /** Also grant DAV (calendar and contacts), for the phone app's change watcher. Nothing beyond SMTP, IMAP and DAV is ever granted. */
  readonly dav?: boolean;
}

export interface MailcowApiOptions {
  /** Origin of the mailcow web UI (the MAILCOW_URL origin). */
  readonly origin: string;
  readonly apiKey: string;
  readonly timeoutMs: number;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
}

const flag = z.union([z.number(), z.string(), z.boolean()]).transform((value) => value === 1 || value === '1' || value === true);
const identifier = z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d{0,17}$/)]).transform((value) => Number(value));
const appPasswordRow = z.object({
  id: identifier,
  name: z.string().max(255),
  mailbox: z.string().max(MAX_MAILBOX_CHARS),
  active: flag,
  smtp_access: flag,
  imap_access: flag,
  dav_access: flag,
  eas_access: flag,
  pop3_access: flag,
  sieve_access: flag,
});
/** mailcow answers `{}` (not `[]`) when a mailbox has no app passwords. */
const appPasswordList = z.union([z.array(appPasswordRow), z.strictObject({})]);
const versionAnswer = z.object({ version: z.string().min(1).max(64) });
const status = z.enum(['success', 'danger', 'error']);
const changeAnswer = z.union([z.array(z.object({ type: status, msg: z.unknown().optional() })).min(1), z.object({ type: status, msg: z.unknown().optional() })]);

/** The first string in mailcow's `msg`, which is either a string or `[code, argument]`. */
function messageCode(message: unknown): string {
  const first: unknown = Array.isArray(message) ? message[0] : message;
  return typeof first === 'string' ? first : '';
}

function reasonOf(code: string): MailcowReason {
  if (code === 'password_complexity') return 'password_complexity';
  if (code === 'access_denied') return 'access_denied';
  if (code === 'app_passwd_id_invalid') return 'not_found';
  if (code === 'object_exists') return 'exists';
  if (code === 'imapsync_source_in_use') return 'in_use';
  return 'unknown';
}

/**
 * A small, typed client for the mailcow API calls this app needs. It is not a proxy: there is no method that takes a
 * path, a mailbox is only ever a parameter of the operation (and the caller passes the signed-in user's own mailbox),
 * and the app passwords it lists, creates or deletes are limited to that mailbox and to names with APP_NAME_PREFIX (scheduled
 * send) or, through the separate phone sync methods, PHONE_SYNC_NAME_PREFIX (Exchange ActiveSync for a phone). Sync jobs are
 * limited to the mailbox that is passed: a job is only deleted when mailcow lists it among that mailbox's own jobs, and a sync
 * source only when its name starts with SYNC_SOURCE_PREFIX and it is visible to that mailbox alone.
 *
 * Requests go to MAILCOW_URL only, with the key in the X-API-Key header, a fixed User-Agent, a timeout, no redirects
 * followed and a cap on the size of the answer. Certificates are always verified (there is no setting to switch that off).
 * mailcow keys are not limited to one mailbox, so the checks here are what keeps a request inside the user's own account.
 *
 * Endpoints and shapes follow mailcow's openapi.yaml: POST /api/v1/add/app-passwd, GET /api/v1/get/app-passwd/all/{mailbox},
 * POST /api/v1/delete/app-passwd (a JSON array of ids), GET /api/v1/get/status/version, and for sync jobs (server/mailcow-syncjobs.ts)
 * POST add/syncjob, add/syncjob_source, delete/syncjob and delete/syncjob_source, GET get/syncjobs/{mailbox}[/no_log],
 * get/syncjob_source/{id|all} and get/mailbox/{mailbox}.
 */
export class MailcowApi {
  readonly #apiKey: string;
  private readonly origin: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private lastState: ApiState = 'unknown';
  private blockedUntil = 0;

  public constructor(options: MailcowApiOptions) {
    this.#apiKey = options.apiKey;
    this.origin = options.origin;
    this.timeoutMs = options.timeoutMs;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
  }

  /** What the last call showed about the key. `unknown` until the first call. */
  public get state(): ApiState {
    return this.lastState;
  }

  /** Seconds until calls are sent again after mailcow refused the key; 0 when they are not paused. */
  public get retryAfterSeconds(): number {
    return Math.max(0, Math.ceil((this.blockedUntil - this.now()) / 1000));
  }

  /** A harmless authenticated read, to see whether the key works. Returns mailcow's version. */
  public async ping(): Promise<string> {
    const answer = versionAnswer.safeParse(await this.call('GET', '/api/v1/get/status/version'));
    if (!answer.success) throw new MailcowApiError('invalid_response');
    return answer.data.version;
  }

  /** Creates a limited app password for `mailbox`: SMTP, IMAP when asked for and DAV when asked for. The name must start with APP_NAME_PREFIX. */
  public async createAppPassword(mailbox: string, input: NewAppPassword): Promise<void> {
    await this.addPassword(mailbox, APP_NAME_PREFIX, input.name, input.password, [
      'smtp_access',
      ...(input.imap ? ['imap_access'] : []),
      ...(input.dav === true ? ['dav_access'] : []),
    ]);
  }

  /** Creates an app password for `mailbox` that allows Exchange ActiveSync only (calendar and contacts on a phone). The name must start with PHONE_SYNC_NAME_PREFIX. */
  public async createPhoneSyncPassword(mailbox: string, input: NewPhoneSyncPassword): Promise<void> {
    await this.addPassword(mailbox, PHONE_SYNC_NAME_PREFIX, input.name, input.password, ['eas_access']);
  }

  /** The app passwords of `mailbox` whose name starts with APP_NAME_PREFIX. Rows of any other mailbox are never returned. */
  public async listOwn(mailbox: string): Promise<AppPasswordRow[]> {
    return (await this.rowsOf(mailbox, APP_NAME_PREFIX)).map((row) => ({
      id: row.id,
      name: row.name,
      active: row.active,
      smtp: row.smtp_access,
      imap: row.imap_access,
      dav: row.dav_access,
      otherProtocols: row.eas_access || row.pop3_access || row.sieve_access,
    }));
  }

  /** The app passwords of `mailbox` whose name starts with PHONE_SYNC_NAME_PREFIX. Rows of any other mailbox, and scheduled send passwords, are never returned. */
  public async listPhoneSync(mailbox: string): Promise<PhoneSyncRow[]> {
    return (await this.rowsOf(mailbox, PHONE_SYNC_NAME_PREFIX)).map((row) => ({
      id: row.id,
      name: row.name,
      active: row.active,
      eas: row.eas_access,
      otherProtocols: row.smtp_access || row.imap_access || row.dav_access || row.pop3_access || row.sieve_access,
    }));
  }

  /**
   * Deletes the app password of `mailbox` that matches `target`: its id, its exact name, or both when both are given.
   * Only passwords that the mailbox really has and whose name starts with APP_NAME_PREFIX can match, so an id that belongs
   * to someone else, or to a password this app did not create, is never sent to mailcow. Returns how many were deleted
   * (0 when none matched, for example because it is already gone).
   */
  public removeOwn(mailbox: string, target: { readonly id?: number | undefined; readonly name?: string | undefined }): Promise<number> {
    return this.removeMatching(mailbox, APP_NAME_PREFIX, target);
  }

  /** The same as removeOwn for the phone sync passwords: only names that start with PHONE_SYNC_NAME_PREFIX can match. */
  public removePhoneSync(mailbox: string, target: { readonly id?: number | undefined; readonly name?: string | undefined }): Promise<number> {
    return this.removeMatching(mailbox, PHONE_SYNC_NAME_PREFIX, target);
  }

  /**
   * Creates a sync job that copies a remote IMAP account into `mailbox`. mailcow has no "run once": the job starts within about
   * a minute (mailcow's runner looks for due jobs every minute) and is next due in about 30 days, so the caller deletes it when the
   * copy ends. Where this mailcow keeps the remote server in a sync source (2026-11 and later) a source that only this mailbox can
   * see is created first. Whatever was created is removed again when the job cannot be. Returns the new job's id and, in that
   * model, its source's id.
   */
  public async createSyncJob(mailbox: string, job: NewSyncJob): Promise<{ readonly id: number; readonly sourceId: number | undefined }> {
    const username = parseMailbox(mailbox);
    const model = await this.syncModel();
    const before = new Set((await this.syncJobRows(username, false)).map((row) => row.id));
    let sourceId: number | undefined;
    try {
      if (model === 'sources') sourceId = await this.addSource(username, job);
      this.requireSuccess(await this.call('POST', '/api/v1/add/syncjob', jobBody(model, username, job, sourceId)));
      const created = (await this.syncJobRows(username, false)).find((row) => !before.has(row.id) && row.user === job.user);
      if (!created) throw new MailcowApiError('verification_failed');
      return { id: created.id, sourceId };
    } catch (error) {
      await this.discardCreated(username, before, job.user, sourceId, !(error instanceof MailcowApiError && error.kind === 'rejected'));
      throw error;
    }
  }

  /** The sync jobs of `mailbox`, with their logs when `log` is set (a log can be large: one that does not fit the cap fails with `too_large`). Jobs of another mailbox are never returned. */
  public listSyncJobs(mailbox: string, options: { readonly log: boolean }): Promise<SyncJobRow[]> {
    return this.syncJobRows(parseMailbox(mailbox), options.log);
  }

  /** Deletes the sync job `id` of `mailbox`, and with it the password mailcow keeps in it. False when `mailbox` has no such job (for example it is already gone). */
  public async deleteSyncJob(mailbox: string, id: number): Promise<boolean> {
    const username = parseMailbox(mailbox);
    if (!(await this.syncJobRows(username, false)).some((row) => row.id === id)) return false;
    try {
      this.requireSuccess(await this.call('POST', '/api/v1/delete/syncjob', [String(id)]));
    } catch (error) {
      // Deleted by someone else in the meantime: that is the outcome that was wanted.
      if (error instanceof MailcowApiError && error.kind === 'rejected' && (error.reason === 'access_denied' || error.reason === 'not_found')) return false;
      throw error;
    }
    return true;
  }

  /** Deletes a sync source this app created for `mailbox` (its name starts with SYNC_SOURCE_PREFIX and only that mailbox sees it). False when it is none of that, or already gone. */
  public async deleteSyncSource(mailbox: string, sourceId: number): Promise<boolean> {
    const username = parseMailbox(mailbox);
    if (!Number.isSafeInteger(sourceId) || sourceId < 1) throw new MailcowApiError('rejected');
    const source = parseSourceRow(await this.call('GET', `/api/v1/get/syncjob_source/${sourceId}`));
    if (source === undefined) throw new MailcowApiError('invalid_response');
    if (source === null || !source.name.startsWith(SYNC_SOURCE_PREFIX) || source.users.length !== 1 || source.users[0] !== username) return false;
    this.requireSuccess(await this.call('POST', '/api/v1/delete/syncjob_source', [String(sourceId)]));
    return true;
  }

  /** How many messages and bytes `mailbox` holds right now, as mailcow counts them. */
  public async mailboxStats(mailbox: string): Promise<MailboxStats> {
    const username = parseMailbox(mailbox);
    const stats = parseMailboxStats(await this.call('GET', `/api/v1/get/mailbox/${username}`), username);
    if (!stats) throw new MailcowApiError('invalid_response');
    return stats;
  }

  /** Which model of sync job this mailcow runs. Only 2026-11 and later answer GET get/syncjob_source/all; older ones answer 404. */
  private async syncModel(): Promise<SyncModel> {
    return (await this.call('GET', '/api/v1/get/syncjob_source/all', undefined, { missing: true })) === MISSING ? 'legacy' : 'sources';
  }

  private async syncJobRows(username: string, withLog: boolean): Promise<SyncJobRow[]> {
    const path = `/api/v1/get/syncjobs/${username}${withLog ? '' : '/no_log'}`;
    const rows = parseJobRows(await this.call('GET', path, undefined, withLog ? { maxBytes: MAX_LOG_RESPONSE_BYTES } : {}), username);
    if (!rows) throw new MailcowApiError('invalid_response');
    return rows;
  }

  /** Creates the sync source for one job and returns its id (the add answer carries none, so the source is looked up by its random name). */
  private async addSource(username: string, job: NewSyncJob): Promise<number> {
    const name = `${SYNC_SOURCE_PREFIX}${randomBytes(6).toString('hex')}`;
    this.requireSuccess(await this.call('POST', '/api/v1/add/syncjob_source', sourceBody(username, name, job)));
    const found = parseSourceRows(await this.call('GET', '/api/v1/get/syncjob_source/all'))?.find((row) => row.name === name && row.users.length === 1 && row.users[0] === username);
    if (!found) throw new MailcowApiError('verification_failed');
    return found.id;
  }

  /** After a failed creation: removes a job that may have been made without the answer getting back (when `jobs` is set), then the source. Never throws. */
  private async discardCreated(username: string, before: ReadonlySet<number>, user: string, sourceId: number | undefined, jobs: boolean): Promise<void> {
    try {
      if (jobs) {
        for (const row of await this.syncJobRows(username, false)) {
          if (!before.has(row.id) && row.user === user) await this.deleteSyncJob(username, row.id);
        }
      }
      if (sourceId !== undefined) await this.deleteSyncSource(username, sourceId);
    } catch {
      // The creation failed already; what could not be cleaned up stays in mailcow's own list for its owner to delete.
    }
  }

  private async addPassword(mailbox: string, prefix: string, name: string, password: string, protocols: readonly string[]): Promise<void> {
    const username = parseMailbox(mailbox);
    if (!name.startsWith(prefix) || /[^A-Za-z0-9 -]/.test(name) || password === '') throw new MailcowApiError('rejected');
    const answer = await this.call('POST', '/api/v1/add/app-passwd', {
      active: '1',
      username,
      app_name: name,
      app_passwd: password,
      app_passwd2: password,
      protocols,
    });
    this.requireSuccess(answer);
  }

  private async rowsOf(mailbox: string, prefix: string): Promise<z.infer<typeof appPasswordRow>[]> {
    const username = parseMailbox(mailbox);
    const answer = appPasswordList.safeParse(await this.call('GET', `/api/v1/get/app-passwd/all/${username}`));
    if (!answer.success) throw new MailcowApiError('invalid_response');
    if (!Array.isArray(answer.data)) return [];
    return answer.data.filter((row) => row.mailbox.toLowerCase() === username && row.name.startsWith(prefix));
  }

  private async removeMatching(mailbox: string, prefix: string, target: { readonly id?: number | undefined; readonly name?: string | undefined }): Promise<number> {
    if (target.id === undefined && target.name === undefined) throw new MailcowApiError('rejected');
    const matches = (await this.rowsOf(mailbox, prefix)).filter((row) => (target.id === undefined || row.id === target.id) && (target.name === undefined || row.name === target.name));
    let removed = 0;
    for (const row of matches) {
      try {
        this.requireSuccess(await this.call('POST', '/api/v1/delete/app-passwd', [String(row.id)]));
      } catch (error) {
        // Deleted by someone else in the meantime: that is the outcome that was wanted.
        if (!(error instanceof MailcowApiError && error.kind === 'rejected' && error.reason === 'not_found')) throw error;
      }
      removed += 1;
    }
    return removed;
  }

  /** mailcow reports most refusals as HTTP 200 with `type` set to `danger` or `error`. */
  private requireSuccess(answer: unknown): void {
    const parsed = changeAnswer.safeParse(answer);
    if (!parsed.success) throw new MailcowApiError('invalid_response');
    const entries = Array.isArray(parsed.data) ? parsed.data : [parsed.data];
    const refused = entries.find((entry) => entry.type !== 'success');
    if (refused) throw new MailcowApiError('rejected', { reason: reasonOf(messageCode(refused.msg)) });
  }

  private async call(method: 'GET' | 'POST', path: string, body?: unknown, options: { readonly maxBytes?: number; readonly missing?: boolean } = {}): Promise<unknown> {
    if (this.retryAfterSeconds > 0) throw new MailcowApiError('blocked');
    const headers: Record<string, string> = { 'X-API-Key': this.#apiKey, Accept: 'application/json', 'User-Agent': USER_AGENT };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let response: Response;
    try {
      response = await this.fetchImpl(new URL(path, this.origin), {
        method,
        headers,
        redirect: 'manual',
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      this.lastState = 'unreachable';
      throw new MailcowApiError(timedOut ? 'timeout' : 'unreachable');
    }
    return this.read(response, options);
  }

  private async read(response: Response, options: { readonly maxBytes?: number; readonly missing?: boolean }): Promise<unknown> {
    const { status: code } = response;
    if (response.type === 'opaqueredirect' || (code >= HTTP_REDIRECT_MIN && code <= HTTP_REDIRECT_MAX)) {
      await response.body?.cancel().catch(() => undefined);
      this.lastState = 'unreachable';
      throw new MailcowApiError('redirect', { status: code });
    }
    if (code === HTTP_UNAUTHORIZED) {
      await response.body?.cancel().catch(() => undefined);
      this.lastState = 'unauthorized';
      this.blockedUntil = this.now() + UNAUTHORIZED_COOLDOWN_MS;
      throw new MailcowApiError('unauthorized', { status: code });
    }
    if (code === HTTP_FORBIDDEN) {
      await response.body?.cancel().catch(() => undefined);
      this.lastState = 'forbidden';
      throw new MailcowApiError('forbidden', { status: code });
    }
    if (code === HTTP_NOT_FOUND && options.missing === true) {
      await response.body?.cancel().catch(() => undefined);
      this.lastState = 'ok';
      return MISSING;
    }
    if (code !== HTTP_OK) {
      await response.body?.cancel().catch(() => undefined);
      this.lastState = 'unreachable';
      throw new MailcowApiError('http_error', { status: code });
    }
    if (!(response.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) {
      await response.body?.cancel().catch(() => undefined);
      this.lastState = 'unreachable';
      throw new MailcowApiError('invalid_response', { status: code });
    }
    const text = await readCapped(response, options.maxBytes ?? MAX_RESPONSE_BYTES);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new MailcowApiError('invalid_response', { status: code });
    }
    this.lastState = 'ok';
    return parsed;
  }
}

/** The mailbox as mailcow spells it (lower case), or an error when it is not a plain address that is safe to put in a path. */
function parseMailbox(value: string): string {
  const mailbox = value.trim().toLowerCase();
  const [local = '', domain = '', ...rest] = mailbox.split('@');
  const labels = domain.split('.');
  const plain = mailbox.length <= MAX_MAILBOX_CHARS && rest.length === 0 && LOCAL_PART_PATTERN.test(local) && labels.length >= 2 && labels.every((label) => DOMAIN_LABEL_PATTERN.test(label));
  if (!plain) throw new MailcowApiError('invalid_mailbox');
  return mailbox;
}

async function readCapped(response: Response, maxBytes: number): Promise<string> {
  if (Number(response.headers.get('content-length') ?? '0') > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new MailcowApiError('too_large');
  }
  if (response.body === null) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader: ReadableStreamDefaultReader<Uint8Array> = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new MailcowApiError('too_large');
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof MailcowApiError) throw error;
    throw new MailcowApiError('unreachable');
  }
  return Buffer.concat(chunks).toString('utf8');
}
