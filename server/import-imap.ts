/**
 * The one connection this server makes to an IMAP server that a person typed in: the check before an import. It signs in with
 * the person's credentials, lists the folders with their message counts and leaves. Nothing is read from a message, nothing
 * is changed, nothing is logged (the library's logger is off, and no error text is passed on).
 *
 * The host name comes from a form, so it is a server-side request forgery risk and every step is defended, with the rules of
 * the one-click unsubscribe request (server/unsubscribe-net.ts):
 *
 *  - only the two standard IMAP ports, and only with TLS: 993 with TLS from the first byte, or 143 upgraded with STARTTLS
 *    (a server that does not offer STARTTLS fails; the password is never sent in the clear);
 *  - only a plain public host name: no IP literal, no single-word or internal name, ASCII only;
 *  - the name is resolved here, every address it resolves to must be public, and the connection is made to the address that was
 *    checked (with the name only as the TLS server name), so a second DNS answer cannot redirect it (DNS rebinding);
 *  - certificates are always verified;
 *  - short connect, greeting and total time limits, a cap on the number of folders.
 *
 * The only exception is the development list (IMPORT_DEV_TARGETS): exact host and port pairs, refused in production by the
 * configuration, that the mock stack uses to reach a fake IMAP server on this machine instead of the real provider (for example
 * imap.gmail.com:993 answered by 127.0.0.1:8994, with the certificate not checked), so a whole import can be tried without any
 * request leaving the machine.
 */
import { ImapFlow, type ListResponse } from 'imapflow';
import { problemFromText, type ProblemCode } from './import-log.ts';
import type { Security, SpecialUse } from './import-presets.ts';
import { isPublicName, publicAddresses, type FetchOptions } from './unsubscribe-net.ts';

export const SSL_PORT = 993;
export const STARTTLS_PORT = 143;
const CONNECT_TIMEOUT_MS = 10_000;
const TOTAL_TIMEOUT_MS = 30_000;
const SOCKET_TIMEOUT_MS = 20_000;
/** Google's own advice is to keep an account under 500 labels; a mailbox with more than this many folders is refused instead of probed folder by folder. */
const MAX_FOLDERS = 1_000;
const MAX_ADDRESSES_TRIED = 3;
const HOST_LABEL = /^[a-z0-9-]{1,63}$/;

export interface SourceEndpoint {
  readonly host: string;
  readonly port: number;
  readonly security: Security;
}

export interface DevTarget {
  /** The host and port an endpoint names... */
  readonly host: string;
  readonly port: number;
  /** ...and where the connection really goes. */
  readonly connectHost: string;
  readonly connectPort: number;
}

export interface SourceFolder {
  /** The name as the server lists it (modified UTF-7 where it has non-ASCII letters): what imapsync's --exclude matches against. */
  readonly path: string;
  /** The name for display. */
  readonly name: string;
  readonly specialUse: SpecialUse | null;
  readonly messages: number;
}

/** Why a probe failed. The problem codes are the ones the finished import uses too. */
export type ProbeFailure = ProblemCode | 'host_not_allowed' | 'dns' | 'timeout' | 'too_many_folders';

export type ProbeOutcome =
  | { readonly ok: true; readonly folders: readonly SourceFolder[]; /** Folders that exist only to hold others (Gmail's "[Gmail]"): they cannot be copied, and imapsync reports an error for each unless it is told to leave them out. */ readonly unselectable: readonly string[]; readonly userName: string }
  | { readonly ok: false; readonly reason: ProbeFailure };

/** What the check needs from an IMAP server. Tests replace it. */
export interface SourceProbe {
  /** Signs in with `userNames` in turn (a second name is tried only when the server refused the first) and lists the folders. */
  probe(endpoint: SourceEndpoint, userNames: readonly string[], password: string): Promise<ProbeOutcome>;
}

export interface ImapSourceProbeOptions {
  /** Exact host and port pairs that may be contacted without the public-address rules and without certificate checks. Development only. */
  readonly devTargets?: readonly DevTarget[];
  /** Resolves a host name; tests replace it. */
  readonly resolve?: FetchOptions['resolve'];
}

const FLAG_USES: Readonly<Record<string, SpecialUse>> = {
  '\\All': 'all',
  '\\Archive': 'archive',
  '\\Drafts': 'drafts',
  '\\Flagged': 'flagged',
  '\\Important': 'important',
  '\\Junk': 'junk',
  '\\Sent': 'sent',
  '\\Trash': 'trash',
};
const UNSELECTABLE = ['\\Noselect', '\\NonExistent'];
const LOGIN_FAILURES: readonly ProblemCode[] = ['wrong_password', 'app_password_required'];
const TLS_CODES = ['DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'HOSTNAME_MISMATCH', 'CERT_NOT_YET_VALID'];
const TIMEOUT_CODES = ['CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'UPGRADE_TIMEOUT', 'ETIMEOUT', 'ETIMEDOUT'];

/** Whether the endpoint may be contacted at all, before any lookup: the port must fit the security, and the host must be a plain public name. */
export function endpointProblem(endpoint: SourceEndpoint, devTargets: readonly DevTarget[] = []): 'host_not_allowed' | undefined {
  if (devTargets.some((target) => target.host === endpoint.host && target.port === endpoint.port)) return undefined;
  const portFits = endpoint.security === 'ssl' ? endpoint.port === SSL_PORT : endpoint.port === STARTTLS_PORT;
  return portFits && isDnsName(endpoint.host) && isPublicName(endpoint.host) ? undefined : 'host_not_allowed';
}

/** A host name of dot-separated ASCII labels (letters, digits and inner hyphens), at least two of them. */
function isDnsName(host: string): boolean {
  const labels = host.split('.');
  return labels.length >= 2 && labels.every((label) => HOST_LABEL.test(label) && !label.startsWith('-') && !label.endsWith('-'));
}

function specialUseOf(entry: ListResponse): SpecialUse | null {
  for (const flag of entry.flags) {
    const use = FLAG_USES[flag];
    if (use !== undefined) return use;
  }
  return entry.specialUse === undefined ? null : (FLAG_USES[entry.specialUse] ?? null);
}

const isUnselectable = (entry: ListResponse): boolean => UNSELECTABLE.some((flag) => entry.flags.has(flag));

/** Folders that can hold mail, INBOX first and the rest in name order. */
function foldersOf(entries: readonly ListResponse[]): SourceFolder[] {
  return entries
    .filter((entry) => !isUnselectable(entry))
    .map((entry) => ({ path: entry.pathAsListed, name: entry.path, specialUse: specialUseOf(entry), messages: entry.status?.messages ?? 0 }))
    .sort((a, b) => (a.path === 'INBOX' ? -1 : b.path === 'INBOX' ? 1 : a.path.localeCompare(b.path)));
}

/** The reason an imapflow error gives. Only its classification is used: no text of the error ever leaves this function. */
function failureOf(error: unknown): ProbeFailure {
  const failure = typeof error === 'object' && error !== null ? (error as { code?: unknown; authenticationFailed?: unknown; tlsFailed?: unknown; message?: unknown; responseText?: unknown; response?: unknown }) : {};
  const code = typeof failure.code === 'string' ? failure.code : '';
  const words = [failure.responseText, failure.response, failure.message].filter((part): part is string => typeof part === 'string').join(' ');
  const named = problemFromText(words);
  if (failure.authenticationFailed === true) return named !== undefined && (LOGIN_FAILURES.includes(named) || named === 'imap_disabled' || named === 'too_many_connections' || named === 'provider_limit') ? named : 'wrong_password';
  if (failure.tlsFailed === true || TLS_CODES.includes(code) || code.startsWith('ERR_SSL') || /starttls/i.test(words)) return 'tls_failed';
  if (TIMEOUT_CODES.includes(code)) return 'timeout';
  return named ?? 'cannot_connect';
}

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(Object.assign(new Error('timeout'), { code: 'ETIMEOUT' }));
    }, ms);
  });
  return Promise.race([work, timeout]).finally(() => {
    clearTimeout(timer);
  });
}

export class ImapSourceProbe implements SourceProbe {
  private readonly devTargets: readonly DevTarget[];
  private readonly resolve: FetchOptions['resolve'];

  public constructor(options: ImapSourceProbeOptions = {}) {
    this.devTargets = options.devTargets ?? [];
    this.resolve = options.resolve;
  }

  public async probe(endpoint: SourceEndpoint, userNames: readonly string[], password: string): Promise<ProbeOutcome> {
    if (endpointProblem(endpoint, this.devTargets) !== undefined) return { ok: false, reason: 'host_not_allowed' };
    const target = this.devTargets.find((candidate) => candidate.host === endpoint.host && candidate.port === endpoint.port);
    const development = target !== undefined;
    let addresses: readonly string[];
    if (target) {
      addresses = [target.connectHost];
    } else {
      const found = await publicAddresses(endpoint.host, this.resolve === undefined ? {} : { resolve: this.resolve });
      if (found === 'dns') return { ok: false, reason: 'dns' };
      if (found === 'blocked') return { ok: false, reason: 'host_not_allowed' };
      // IPv4 first: a host without IPv6 connectivity should not make the check wait for an address that cannot answer.
      addresses = [...found].sort((a, b) => Number(a.includes(':')) - Number(b.includes(':'))).slice(0, MAX_ADDRESSES_TRIED);
    }
    let reason: ProbeFailure = 'cannot_connect';
    for (const address of addresses) {
      for (const [index, userName] of userNames.entries()) {
        const outcome = await this.attempt(endpoint, address, target?.connectPort ?? endpoint.port, userName, password, development);
        if (outcome.ok) return outcome;
        reason = outcome.reason;
        // Another name is only worth a try after a refused sign-in. Any other failure is about the server, not the name.
        if (!LOGIN_FAILURES.includes(outcome.reason as ProblemCode) || index === userNames.length - 1) break;
      }
      // Another address of the same host is only worth a try when the server could not be reached.
      if (reason !== 'cannot_connect' && reason !== 'timeout') return { ok: false, reason };
    }
    return { ok: false, reason };
  }

  private async attempt(endpoint: SourceEndpoint, address: string, port: number, userName: string, password: string, development: boolean): Promise<ProbeOutcome> {
    const client = new ImapFlow({
      host: address,
      port,
      secure: endpoint.security === 'ssl',
      doSTARTTLS: endpoint.security === 'starttls',
      // The name is only for the TLS handshake and the certificate check; the socket goes to the address that was checked.
      ...(development ? {} : { servername: endpoint.host }),
      auth: { user: userName, pass: password },
      tls: { rejectUnauthorized: !development, minVersion: 'TLSv1.2' },
      logger: false,
      disableAutoIdle: true,
      connectionTimeout: CONNECT_TIMEOUT_MS,
      greetingTimeout: CONNECT_TIMEOUT_MS,
      socketTimeout: SOCKET_TIMEOUT_MS,
    });
    // A dropped connection is reported by the running call; without a listener the event would crash the process.
    client.on('error', () => undefined);
    try {
      return await withDeadline(this.listFolders(client, userName), TOTAL_TIMEOUT_MS);
    } catch (error) {
      return { ok: false, reason: failureOf(error) };
    } finally {
      client.close();
    }
  }

  private async listFolders(client: ImapFlow, userName: string): Promise<ProbeOutcome> {
    await client.connect();
    // Not `listOnly`: that option skips the STATUS queries that give the message counts.
    const entries = await client.list({ statusQuery: { messages: true } });
    await client.logout().catch(() => undefined);
    if (entries.length > MAX_FOLDERS) return { ok: false, reason: 'too_many_folders' };
    return { ok: true, folders: foldersOf(entries), unselectable: entries.filter(isUnselectable).map((entry) => entry.pathAsListed), userName };
  }
}
