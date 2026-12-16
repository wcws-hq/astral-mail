import { createHmac, randomBytes } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { isIPv4, isIPv6 } from 'node:net';
import { z } from 'zod';
import { ConfigError } from './config.ts';
import { clientKey } from './throttle.ts';

/** Successful sign-ins kept per account. */
export const MAX_SUCCESSES = 30;
/** Failed and blocked attempts kept per account. They have their own budget so guessing can never push real sign-ins out. */
export const MAX_FAILURES = 20;
/** Security actions kept per account (app password created, rotated, removed). */
export const MAX_ACTIONS = 20;
/** Browsers remembered per account, to tell a familiar browser from a new one. */
export const MAX_BROWSERS = 20;
/** Accounts the log holds at once; the one that was active longest ago is dropped first. */
export const MAX_USERS = 5_000;
/** Repeated failures from the same client, with the same outcome, within this time are one entry with a count. */
export const COALESCE_MS = 10 * 60_000;
/** How long a sign-in from a new browser is still reported to the account's other sessions. */
export const ALERT_WINDOW_MS = 14 * 24 * 3_600_000;
const PROOF_TTL_MS = 2 * 60_000;
const MAX_PROOFS = 1_000;
const FLUSH_DELAY_MS = 1_000;
const FILE_MODE = 0o600;
const FILE_VERSION = 1;
const EVENT_ID_BYTES = 6;
const BROWSER_HASH_CHARS = 16;
const MAX_LABEL_CHARS = 64;
const IPV6_GROUPS = 8;
const IPV6_NETWORK_GROUPS = 3;
/** The file never grows past this when written, and a larger one is refused at start. The accounts active longest ago are dropped to stay under it. */
export const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_USER_CHARS = 254;
const ENVELOPE_BYTES = 64;

export type SignInMethod = 'password' | 'passkey';

/**
 * What the account did to its own security settings. `removal_pending` means mailcow could not be told yet; it is retried. The
 * `device_` kinds are about phones registered for notifications: added, removed, or cleared because the push service refused the token.
 * The `phone_sync_` kinds are about the Exchange ActiveSync app passwords that give a phone its calendar and contacts: created, or revoked.
 * The `import_` kinds are about copying mail in from another provider: started (the provider's password is then held by a mailcow sync job), finished, failed, or cancelled.
 */
export type SecurityActionKind =
  | 'app_password_created'
  | 'app_password_rotated'
  | 'app_password_removed'
  | 'app_password_removal_pending'
  | 'device_added'
  | 'device_removed'
  | 'device_token_dropped'
  | 'phone_sync_created'
  | 'phone_sync_revoked'
  | 'device_resume_enabled'
  | 'device_resume_reuse'
  | 'import_started'
  | 'import_finished'
  | 'import_failed'
  | 'import_cancelled';

const storedEvent = z.strictObject({
  id: z.string().min(1).max(32),
  at: z.number().int().nonnegative(),
  method: z.enum(['password', 'passkey']),
  result: z.enum(['success', 'failure', 'blocked']),
  ip: z.string().max(MAX_LABEL_CHARS),
  browser: z.string().max(MAX_LABEL_CHARS),
  os: z.string().max(MAX_LABEL_CHARS),
  count: z.number().int().min(1).max(1_000_000),
  newBrowser: z.boolean(),
});

const storedAction = z.strictObject({
  id: z.string().min(1).max(32),
  at: z.number().int().nonnegative(),
  kind: z.enum([
    'app_password_created',
    'app_password_rotated',
    'app_password_removed',
    'app_password_removal_pending',
    'device_added',
    'device_removed',
    'device_token_dropped',
    'phone_sync_created',
    'phone_sync_revoked',
    'device_resume_enabled',
    'device_resume_reuse',
    'import_started',
    'import_finished',
    'import_failed',
    'import_cancelled',
  ]),
  ip: z.string().max(MAX_LABEL_CHARS),
  browser: z.string().max(MAX_LABEL_CHARS),
  os: z.string().max(MAX_LABEL_CHARS),
});

/** The file's shape only. Single events and browsers that do not fit are dropped one by one when it is loaded, so one bad entry never stops the container. */
const fileSchema = z.strictObject({
  version: z.literal(FILE_VERSION),
  users: z.record(
    z.string(),
    z.strictObject({ successes: z.array(z.unknown()), failures: z.array(z.unknown()), browsers: z.array(z.unknown()), actions: z.array(z.unknown()).optional() }),
  ),
});

export type SignInEvent = z.infer<typeof storedEvent>;
export type SecurityAction = z.infer<typeof storedAction>;

interface UserRecord {
  successes: SignInEvent[];
  failures: SignInEvent[];
  browsers: string[];
  actions: SecurityAction[];
}

/** A User-Agent can make these long; whatever the caller passes, an event always fits what the file accepts. */
function clampClient(client: ClientInfo): ClientInfo {
  return { browser: clampLabel(client.browser), os: clampLabel(client.os), ip: clampLabel(client.ip) };
}

interface Fragment {
  readonly text: string;
  readonly bytes: number;
}

export interface ClientInfo {
  /** For example "Chrome 126" or "Firefox 128". */
  readonly browser: string;
  /** For example "macOS" or "Windows". */
  readonly os: string;
  /** The client address cut to its /24 (IPv4) or /48 (IPv6) network, or "unknown". */
  readonly ip: string;
}

export const UNKNOWN_CLIENT: ClientInfo = { browser: 'Unknown browser', os: 'Unknown system', ip: 'unknown' };

interface ParsedAgent {
  readonly family: string;
  readonly version: string;
  readonly os: string;
}

const BROWSERS: readonly (readonly [string, RegExp])[] = [
  ['Edge', /\bEdgA?\/(\d{1,4})/],
  ['Edge', /\bEdgiOS\/(\d{1,4})/],
  ['Opera', /\bOPR\/(\d{1,4})/],
  ['Samsung Internet', /\bSamsungBrowser\/(\d{1,4})/],
  ['Firefox', /\b(?:Firefox|FxiOS)\/(\d{1,4})/],
  ['Chrome', /\b(?:Chrome|CriOS)\/(\d{1,4})/],
  ['Safari', /\bVersion\/(\d{1,4})/],
];

const SYSTEMS: readonly (readonly [string, RegExp])[] = [
  ['Windows', /\bWindows NT\b/],
  ['Android', /\bAndroid\b/],
  ['iOS', /\b(?:iPhone|iPod)\b/],
  ['iPadOS', /\biPad\b/],
  ['ChromeOS', /\bCrOS\b/],
  ['macOS', /\bMac OS X\b|\bMacintosh\b/],
  ['Linux', /\b(?:Linux|X11)\b/],
];

/** A small hand-written reader for the parts of a User-Agent header that are worth showing. Anything else is unknown. */
function readAgent(userAgent: string | undefined): ParsedAgent {
  const text = (userAgent ?? '').slice(0, 512);
  let family = 'Unknown browser';
  let version = '';
  for (const [name, pattern] of BROWSERS) {
    const match = pattern.exec(text);
    if (match) {
      family = name;
      version = match[1] ?? '';
      break;
    }
  }
  const os = SYSTEMS.find(([, pattern]) => pattern.test(text))?.[0] ?? UNKNOWN_CLIENT.os;
  return { family, version, os };
}

/** Browser name with its major version, and the operating system, for display. */
export function parseUserAgent(userAgent: string | undefined): Pick<ClientInfo, 'browser' | 'os'> {
  const { family, version, os } = readAgent(userAgent);
  return { browser: clampLabel(version === '' ? family : `${family} ${version}`), os: clampLabel(os) };
}

function clampLabel(label: string): string {
  return label.slice(0, MAX_LABEL_CHARS);
}

function expandIpv6(ip: string): string[] {
  const [head = '', tail] = ip.split('::');
  const headGroups = head === '' ? [] : head.split(':');
  const tailGroups = tail === undefined || tail === '' ? [] : tail.split(':');
  const missing = tail === undefined ? 0 : Math.max(0, IPV6_GROUPS - headGroups.length - tailGroups.length);
  return [...headGroups, ...Array.from({ length: missing }, () => '0'), ...tailGroups];
}

/** The address as it is shown and stored: its /24 or /48 network, never the full address. */
export function truncateIp(rawIp: string): string {
  const key = clientKey(rawIp);
  if (isIPv4(key)) return `${key.split('.').slice(0, 3).join('.')}.0/24`;
  if (!isIPv6(rawIp)) return UNKNOWN_CLIENT.ip;
  const groups = expandIpv6(rawIp)
    .slice(0, IPV6_NETWORK_GROUPS)
    .map((group) => group.toLowerCase().replace(/^0+(?=.)/, ''));
  return `${groups.join(':')}::/48`;
}

export function describeClient(userAgent: string | undefined, rawIp: string): ClientInfo {
  return { ...parseUserAgent(userAgent), ip: truncateIp(rawIp) };
}

export interface SignInInput {
  readonly method: SignInMethod;
  readonly client: ClientInfo;
}

export interface Recorded {
  readonly event: SignInEvent;
  /** A successful sign-in from a browser this account has not signed in from before (and had signed in from other browsers). */
  readonly unfamiliar: boolean;
}

function normalizeUser(username: string): string {
  return username.trim().toLowerCase();
}

function errorCode(error: unknown): string {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'unknown';
}

export interface SignInLogOptions {
  /** Keys the browser fingerprints; they are not reversible and change when it changes. */
  readonly secret: string;
  /** JSON file for the log. Without it the log lives in memory and a restart empties it. */
  readonly path?: string | undefined;
  readonly now?: () => number;
  /** Called when the file could not be written (the log stays in memory). */
  readonly onWriteError?: (code: string) => void;
}

/**
 * The per-account record of who signed in and who tried to: the last 30 successful sign-ins and the last 20 failed or
 * blocked attempts, each with time, method, result, browser, system and the network (/24 or /48) the client came from.
 * Passwords, tokens, session ids, full addresses and raw User-Agent strings are never stored.
 *
 * Failed attempts are kept only for accounts that have signed in here before, so someone guessing random addresses
 * cannot grow the log, and failures have a budget of their own so guessing can never push real sign-ins out.
 *
 * With a path the log is a JSON file (mode 0600, written to a temp file and renamed, at most once a second, and only
 * when something changed). It never grows past 32 MB: the accounts active longest ago are dropped first. A file that
 * is not this format stops startup and is left as it is; single events inside it that do not fit are dropped. Run a
 * single replica.
 */
export class SignInLog {
  private readonly users = new Map<string, UserRecord>();
  private readonly secret: string;
  private readonly filePath: string | undefined;
  private readonly now: () => number;
  private readonly onWriteError: ((code: string) => void) | undefined;
  private readonly proofs = new Map<string, number>();
  private timer: NodeJS.Timeout | undefined;
  private writing: Promise<void> = Promise.resolve();
  private dirty = false;
  /** Each account's JSON, kept until it changes, so a write only re-serializes the accounts that were touched. */
  private readonly encoded = new Map<string, Fragment>();

  private constructor(options: SignInLogOptions) {
    this.secret = options.secret;
    this.filePath = options.path;
    this.now = options.now ?? Date.now;
    this.onWriteError = options.onWriteError;
  }

  /** Loads the file (or creates it) when a path is given. Fails when the directory is not writable or the file is damaged. */
  public static async open(options: SignInLogOptions): Promise<SignInLog> {
    const log = new SignInLog(options);
    if (options.path === undefined) return log;
    let bytes: Buffer | undefined;
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is fixed startup configuration
      bytes = await readFile(options.path);
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw new ConfigError(`Invalid configuration:\n  AUDIT_STORE_PATH: cannot read the sign-in log (${errorCode(error)})`);
    }
    if (bytes === undefined) {
      try {
        await log.write();
      } catch (error) {
        throw new ConfigError(`Invalid configuration:\n  AUDIT_STORE_PATH: cannot write the sign-in log (${errorCode(error)})`);
      }
      return log;
    }
    const parsed = bytes.byteLength > MAX_FILE_BYTES ? undefined : parseJson(bytes.toString('utf8'));
    if (parsed === undefined) throw new ConfigError('Invalid configuration:\n  AUDIT_STORE_PATH: the sign-in log is damaged; fix or remove the file (it was not changed)');
    for (const [user, record] of Object.entries(parsed.users)) {
      if (user === '' || user.length > MAX_USER_CHARS) continue;
      log.users.set(user, {
        successes: validEvents(record.successes, MAX_SUCCESSES),
        failures: validEvents(record.failures, MAX_FAILURES),
        browsers: record.browsers.filter((known): known is string => typeof known === 'string' && known.length <= MAX_LABEL_CHARS).slice(-MAX_BROWSERS),
        actions: validActions(record.actions ?? []),
      });
    }
    log.trimUsers();
    return log;
  }

  public get persistent(): boolean {
    return this.filePath !== undefined;
  }

  /** The browser fingerprint for an account: stable across browser updates, and not reversible without the secret. */
  private fingerprint(user: string, client: ClientInfo): string {
    const name = client.browser.replace(/ \d+$/, '');
    return createHmac('sha256', this.secret).update(`astral-mail/audit/browser/${user}/${name}/${client.os}`).digest('base64url').slice(0, BROWSER_HASH_CHARS);
  }

  /** Notes a successful sign-in. `unfamiliar` is true when the account had signed in before, but never from this browser. */
  public recordSuccess(username: string, input: SignInInput): Recorded {
    const user = normalizeUser(username);
    const record = this.users.get(user) ?? { successes: [], failures: [], browsers: [], actions: [] };
    const client = clampClient(input.client);
    const hash = this.fingerprint(user, client);
    const unfamiliar = record.browsers.length > 0 && !record.browsers.includes(hash);
    const event: SignInEvent = {
      id: randomBytes(EVENT_ID_BYTES).toString('base64url'),
      at: this.now(),
      method: input.method,
      result: 'success',
      ip: client.ip,
      browser: client.browser,
      os: client.os,
      count: 1,
      newBrowser: unfamiliar,
    };
    if (user === '' || user.length > MAX_USER_CHARS) return { event, unfamiliar };
    record.successes.push(event);
    if (record.successes.length > MAX_SUCCESSES) record.successes.splice(0, record.successes.length - MAX_SUCCESSES);
    record.browsers = [...record.browsers.filter((known) => known !== hash), hash].slice(-MAX_BROWSERS);
    this.users.delete(user);
    this.users.set(user, record);
    this.encoded.delete(user);
    this.trimUsers();
    this.schedule();
    return { event, unfamiliar };
  }

  /**
   * Notes a failed or blocked attempt. Returns undefined, and records nothing, for an account that has no sign-in on
   * record. A repeat from the same client with the same outcome shortly after becomes a higher count on one entry.
   */
  public recordFailure(username: string, result: 'failure' | 'blocked', input: SignInInput): SignInEvent | undefined {
    const user = normalizeUser(username);
    const record = this.users.get(user);
    if (!record) return undefined;
    const client = clampClient(input.client);
    const now = this.now();
    const last = record.failures.at(-1);
    this.encoded.delete(user);
    if (
      last !== undefined &&
      last.result === result &&
      last.method === input.method &&
      last.ip === client.ip &&
      last.browser === client.browser &&
      last.os === client.os &&
      now - last.at <= COALESCE_MS
    ) {
      last.count = Math.min(last.count + 1, 1_000_000);
      last.at = now;
      this.schedule();
      return last;
    }
    const event: SignInEvent = {
      id: randomBytes(EVENT_ID_BYTES).toString('base64url'),
      at: now,
      method: input.method,
      result,
      ip: client.ip,
      browser: client.browser,
      os: client.os,
      count: 1,
      newBrowser: false,
    };
    record.failures.push(event);
    if (record.failures.length > MAX_FAILURES) record.failures.splice(0, record.failures.length - MAX_FAILURES);
    this.schedule();
    return event;
  }

  /** Notes that the account changed its own security settings. Nothing but the kind, the time and the client network is kept. */
  public recordAction(username: string, kind: SecurityActionKind, client: ClientInfo = UNKNOWN_CLIENT): void {
    const user = normalizeUser(username);
    if (user === '' || user.length > MAX_USER_CHARS) return;
    const record = this.users.get(user) ?? { successes: [], failures: [], browsers: [], actions: [] };
    const { browser, os, ip } = clampClient(client);
    record.actions.push({ id: randomBytes(EVENT_ID_BYTES).toString('base64url'), at: this.now(), kind, ip, browser, os });
    if (record.actions.length > MAX_ACTIONS) record.actions.splice(0, record.actions.length - MAX_ACTIONS);
    this.users.delete(user);
    this.users.set(user, record);
    this.encoded.delete(user);
    this.trimUsers();
    this.schedule();
  }

  /** The account's security actions, newest first. */
  public actions(username: string): SecurityAction[] {
    return [...(this.users.get(normalizeUser(username))?.actions ?? [])].reverse();
  }

  /** The account's events, newest first. */
  public list(username: string): SignInEvent[] {
    const record = this.users.get(normalizeUser(username));
    if (!record) return [];
    return [...record.successes, ...record.failures].sort((a, b) => b.at - a.at);
  }

  /** The newest sign-in from an unfamiliar browser that is still recent, or undefined. */
  public latestUnfamiliar(username: string): SignInEvent | undefined {
    const record = this.users.get(normalizeUser(username));
    const found = record?.successes.findLast((event) => event.newBrowser);
    return found !== undefined && this.now() - found.at <= ALERT_WINDOW_MS ? found : undefined;
  }

  /** Remembers that a passkey sign-in check just succeeded for this client, so the password sign-in that follows is labelled a passkey one. */
  public noteProof(rawIp: string): void {
    const now = this.now();
    for (const [key, expiresAt] of this.proofs) if (expiresAt <= now) this.proofs.delete(key);
    if (this.proofs.size >= MAX_PROOFS) {
      const oldest = this.proofs.keys().next().value;
      if (oldest !== undefined) this.proofs.delete(oldest);
    }
    this.proofs.set(clientKey(rawIp), now + PROOF_TTL_MS);
  }

  /** How the sign-in now arriving from this client is labelled: a passkey if one was just checked for it, otherwise a password. */
  public methodFor(rawIp: string): SignInMethod {
    const expiresAt = this.proofs.get(clientKey(rawIp));
    return expiresAt !== undefined && expiresAt > this.now() ? 'passkey' : 'password';
  }

  /** A passkey check labels one sign-in only. */
  public spendProof(rawIp: string): void {
    this.proofs.delete(clientKey(rawIp));
  }

  /** Writes any pending change now. Calls that arrive while a write is waiting or running share it. */
  public flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (this.filePath === undefined) return this.writing;
    this.writing = this.writing
      .then(() => (this.dirty ? this.write() : undefined))
      .catch((error: unknown) => {
        this.dirty = true;
        this.onWriteError?.(errorCode(error));
      });
    return this.writing;
  }

  private trimUsers(): void {
    while (this.users.size > MAX_USERS) {
      const oldest = this.users.keys().next().value;
      if (oldest === undefined) return;
      this.users.delete(oldest);
      this.encoded.delete(oldest);
    }
  }

  private schedule(): void {
    if (this.filePath === undefined) return;
    this.dirty = true;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, FLUSH_DELAY_MS);
    this.timer.unref();
  }

  /** The file's text. Accounts active longest ago are dropped (here too) until it fits MAX_FILE_BYTES. */
  private encode(): string {
    const fragments: Fragment[] = [];
    const names: string[] = [];
    let bytes = ENVELOPE_BYTES;
    for (const [user, record] of this.users) {
      let fragment = this.encoded.get(user);
      if (fragment === undefined) {
        const text = `${JSON.stringify(user)}:${JSON.stringify(record)}`;
        fragment = { text, bytes: Buffer.byteLength(text) + 1 };
        this.encoded.set(user, fragment);
      }
      fragments.push(fragment);
      names.push(user);
      bytes += fragment.bytes;
    }
    let first = 0;
    while (bytes > MAX_FILE_BYTES && first < fragments.length) {
      bytes -= fragments[first]?.bytes ?? 0;
      const name = names[first];
      if (name !== undefined) {
        this.users.delete(name);
        this.encoded.delete(name);
      }
      first += 1;
    }
    return `{"version":${FILE_VERSION},"users":{${fragments
      .slice(first)
      .map((fragment) => fragment.text)
      .join(',')}}}`;
  }

  private async write(): Promise<void> {
    const filePath = this.filePath;
    if (filePath === undefined) return;
    this.dirty = false;
    const body = this.encode();
    const temp = `${filePath}.${randomBytes(6).toString('hex')}.tmp`;
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is fixed startup configuration
    await mkdir(dirname(filePath), { recursive: true });
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is fixed startup configuration
      const handle = await open(temp, 'w', FILE_MODE);
      try {
        await handle.writeFile(body);
        await handle.sync();
      } finally {
        await handle.close();
      }
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is fixed startup configuration
      await rename(temp, filePath);
    } catch (error) {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is fixed startup configuration
      await unlink(temp).catch(() => undefined);
      throw error;
    }
  }
}

function parseJson(text: string): z.infer<typeof fileSchema> | undefined {
  try {
    const result = fileSchema.safeParse(JSON.parse(text));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

function validEvents(values: readonly unknown[], max: number): SignInEvent[] {
  const events: SignInEvent[] = [];
  for (const value of values) {
    const result = storedEvent.safeParse(value);
    if (result.success) events.push(result.data);
  }
  return events.slice(-max);
}

function validActions(values: readonly unknown[]): SecurityAction[] {
  const actions: SecurityAction[] = [];
  for (const value of values) {
    const result = storedAction.safeParse(value);
    if (result.success) actions.push(result.data);
  }
  return actions.slice(-MAX_ACTIONS);
}
