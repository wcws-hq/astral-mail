/**
 * The one request this server makes to a host named in a mail header: the RFC 8058 one-click unsubscribe POST.
 * The address comes from a message anybody can send, so this is a textbook SSRF risk and every step is defended:
 *
 *  - https only, the default port only, no credentials in the URL, no IP literals, no single-label or internal names;
 *  - the name is resolved here, every address must be public (private, loopback, link-local, carrier-grade NAT,
 *    multicast, documentation, IPv4-mapped, NAT64, 6to4 and cloud metadata ranges are refused), and the connection is
 *    pinned to the addresses that were checked, so a second DNS answer cannot redirect it (DNS rebinding);
 *  - at most two redirects, each one validated and resolved again, and a 301, 302 or 303 turns the POST into a GET
 *    without a body, as browsers do;
 *  - no cookies, no Referer, no credentials, a fixed User-Agent, TLS with certificate checks;
 *  - tight connect, idle and total time limits, a small response header limit, and the response body is never read.
 */
import dns from 'node:dns/promises';
import https from 'node:https';
import net from 'node:net';
import type { LookupFunction } from 'node:net';

const HTTPS_PORT = 443;
const MAX_REDIRECTS = 2;
const MAX_URL_LENGTH = 2048;
const MAX_ADDRESSES = 8;
const MAX_RESPONSE_HEADER_BYTES = 16 * 1024;
const TOTAL_TIMEOUT_MS = 12_000;
const IDLE_TIMEOUT_MS = 6_000;
const DNS_TIMEOUT_MS = 4_000;
const DNS_TRY_TIMEOUT_MS = 1_500;
const DNS_TRIES = 2;
/** Below the libuv threadpool size (4), and well below the 8 requests the routes allow at once. */
const MAX_LOOKUPS = 3;
const HTTP_OK_MIN = 200;
const HTTP_OK_MAX = 299;
const REDIRECTS_AS_GET: ReadonlySet<number> = new Set([301, 302, 303]);
const REDIRECTS_KEEP_METHOD: ReadonlySet<number> = new Set([307, 308]);
const USER_AGENT = 'AstralMail-Unsubscribe/1.0';
const ONE_CLICK_BODY = 'List-Unsubscribe=One-Click';
const INTERNAL_SUFFIXES = ['.local', '.localhost', '.internal', '.intranet', '.lan', '.home', '.home.arpa', '.corp', '.localdomain'];

/** [first address, prefix length] ranges that are never contacted. Cloud metadata services live in 169.254.0.0/16 and 100.64.0.0/10. */
const BLOCKED_V4: readonly (readonly [string, number])[] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
  ['168.63.129.16', 32],
];

const V4_OCTET = /^(?:0|[1-9]\d{0,2})$/;
const V6_GROUP = /^[0-9a-f]{1,4}$/i;
const GROUPS = 8;

function parseV4(text: string): number | undefined {
  const parts = text.split('.');
  if (parts.length !== 4 || !parts.every((part) => V4_OCTET.test(part) && Number(part) <= 255)) return undefined;
  return parts.reduce((total, part) => total * 256 + Number(part), 0);
}

/** The eight 16-bit groups of an IPv6 address in any written form, or undefined. */
export function parseV6(input: string): number[] | undefined {
  const text = input.replace(/^\[|\]$/g, '');
  if (text.includes('%') || !text.includes(':')) return undefined;
  const halves = text.split('::');
  if (halves.length > 2) return undefined;
  const read = (part: string): number[] | undefined => {
    if (part === '') return [];
    const pieces = part.split(':');
    const groups: number[] = [];
    for (const [index, piece] of pieces.entries()) {
      if (index === pieces.length - 1 && piece.includes('.')) {
        const v4 = parseV4(piece);
        if (v4 === undefined) return undefined;
        groups.push(Math.floor(v4 / 65536), v4 % 65536);
      } else if (V6_GROUP.test(piece)) groups.push(parseInt(piece, 16));
      else return undefined;
    }
    return groups;
  };
  const head = read(halves[0] ?? '');
  const tail = halves.length === 2 ? read(halves[1] ?? '') : [];
  if (!head || !tail) return undefined;
  if (halves.length === 1) return head.length === GROUPS ? head : undefined;
  const missing = GROUPS - head.length - tail.length;
  return missing >= 1 ? [...head, ...Array<number>(missing).fill(0), ...tail] : undefined;
}

/** True when `address` (IPv4 or IPv6 text) is a public unicast address this server may connect to. */
export function isPublicAddress(address: string): boolean {
  const v4 = parseV4(address);
  if (v4 !== undefined) {
    return !BLOCKED_V4.some(([base, bits]) => {
      const first = parseV4(base) ?? 0;
      const size = 2 ** (32 - bits);
      return v4 >= first && v4 < first + size;
    });
  }
  const groups = parseV6(address);
  if (!groups) return false;
  const [first = 0, second = 0] = groups;
  // Only global unicast (2000::/3) is allowed: this drops loopback, unspecified, unique-local, link-local, site-local,
  // multicast, IPv4-compatible and IPv4-mapped (::ffff:0:0/96), and NAT64 (64:ff9b::/96) addresses in one rule.
  if (first < 0x2000 || first > 0x3fff) return false;
  if (first === 0x2001 && (second < 0x200 || second === 0xdb8)) return false; // protocol assignments (Teredo, benchmarking, ORCHID) and documentation
  if (first === 0x2002) return false; // 6to4 embeds an IPv4 address
  return !(first === 0x3fff && second < 0x1000); // documentation 3fff::/20
}

export type ValidatedTarget = { readonly url: URL; readonly port: number };

export interface FetchOptions {
  /** Resolves a host name to its addresses. Tests replace it; production uses the system resolver. */
  readonly resolve?: (host: string) => Promise<readonly string[]>;
  /** Decides whether an address may be contacted. Tests replace it to reach a local fake server; production uses isPublicAddress. */
  readonly allowAddress?: (address: string) => boolean;
  /** Ports that may be contacted (443 only in production). */
  readonly ports?: readonly number[];
  /** TLS trust for tests (a throwaway certificate); production uses the system roots. */
  readonly ca?: string;
  readonly totalTimeoutMs?: number;
  readonly idleTimeoutMs?: number;
}

type PostFailure = 'invalid' | 'blocked' | 'dns' | 'connect' | 'timeout' | 'too_many_redirects' | 'status' | 'tls';
export type PostOutcome = { readonly ok: true; readonly status: number } | { readonly ok: false; readonly reason: PostFailure; readonly status?: number };

const fail = (reason: PostFailure, status?: number): PostOutcome => (status === undefined ? { ok: false, reason } : { ok: false, reason, status });

/**
 * Whether `host` is a name this server may look up and connect to: not empty, at most 253 characters, not an IP address, with at
 * least one dot (so no single-word names such as "localhost" or "intranet") and not under a suffix that means a private network.
 */
export function isPublicName(host: string): boolean {
  const name = host.toLowerCase();
  if (name === '' || name.length > 253) return false;
  if (net.isIP(name.replace(/^\[|\]$/g, '')) !== 0 || name.startsWith('[') || !name.includes('.')) return false;
  return !INTERNAL_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

/** The URL as a safe-to-contact target, or undefined for anything this server refuses to request. */
export function validateTarget(text: string, ports: readonly number[] = [HTTPS_PORT]): ValidatedTarget | undefined {
  if (text.length > MAX_URL_LENGTH) return undefined;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || !isPublicName(url.hostname)) return undefined;
  const port = url.port === '' ? HTTPS_PORT : Number(url.port);
  return ports.includes(port) ? { url, port } : undefined;
}

/**
 * Runs `task` for at most `limit` callers at once; the rest wait their turn. A slot is held until the task really
 * settles, even if its caller stopped waiting, so a lookup that hangs keeps counting.
 */
export function limitConcurrency<Arg, Result>(task: (arg: Arg) => Promise<Result>, limit: number): (arg: Arg) => Promise<Result> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async (arg) => {
    if (active >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    else active += 1;
    try {
      return await task(arg);
    } finally {
      // A waiting caller inherits the slot, so the count never exceeds the limit.
      const next = waiting.shift();
      if (next) next();
      else active -= 1;
    }
  };
}

// c-ares talks to the DNS servers directly, so a name server that never answers cannot occupy the four libuv
// threadpool threads that files, crypto and other work depend on, as getaddrinfo (dns.lookup) would. Its own
// timeout and retries end the query by themselves.
const resolver = new dns.Resolver({ timeout: DNS_TRY_TIMEOUT_MS, tries: DNS_TRIES });

async function queryAddresses(host: string): Promise<readonly string[]> {
  const [v4, v6] = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)]);
  const found = [...(v4.status === 'fulfilled' ? v4.value : []), ...(v6.status === 'fulfilled' ? v6.value : [])];
  if (found.length === 0) throw new Error('no answer');
  return found;
}

const systemResolve = limitConcurrency(queryAddresses, MAX_LOOKUPS);

function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error('timeout'));
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    clearTimeout(timer);
  });
}

/** Resolves the host and returns its addresses only if every one of them is allowed. */
export async function publicAddresses(host: string, options: FetchOptions): Promise<readonly string[] | 'dns' | 'blocked'> {
  let addresses: readonly string[];
  try {
    addresses = await withDeadline((options.resolve ?? systemResolve)(host), DNS_TIMEOUT_MS);
  } catch {
    return 'dns';
  }
  if (addresses.length === 0) return 'dns';
  const allow = options.allowAddress ?? isPublicAddress;
  // One private answer among public ones is enough to refuse: the resolver could return any of them to the connection.
  return addresses.every((address) => allow(address)) ? addresses.slice(0, MAX_ADDRESSES) : 'blocked';
}

/** A socket `lookup` that answers with the addresses that were checked, whatever name the socket layer asks for (so a second DNS answer cannot redirect the connection). */
export function pinnedLookup(addresses: readonly string[]): LookupFunction {
  const pinned = addresses.map((address) => ({ address, family: net.isIPv6(address) ? 6 : 4 }));
  return (_name, lookupOptions, callback) => {
    const first = pinned[0];
    if (!first) {
      callback(new Error('no address'), '', 4);
    } else if (lookupOptions.all) {
      (callback as unknown as (error: null, all: typeof pinned) => void)(null, pinned);
    } else {
      callback(null, first.address, first.family);
    }
  };
}

interface Hop {
  readonly target: ValidatedTarget;
  readonly addresses: readonly string[];
  readonly method: 'POST' | 'GET';
}

function requestOnce(hop: Hop, options: FetchOptions, signal: AbortSignal): Promise<PostOutcome | { readonly redirect: string; readonly status: number }> {
  return new Promise((resolve) => {
    const { url } = hop.target;
    const lookup = pinnedLookup(hop.addresses);
    const post = hop.method === 'POST';
    const request = https.request(
      {
        host: url.hostname,
        port: hop.target.port,
        path: `${url.pathname}${url.search}`,
        method: hop.method,
        lookup,
        agent: false,
        timeout: options.idleTimeoutMs ?? IDLE_TIMEOUT_MS,
        maxHeaderSize: MAX_RESPONSE_HEADER_BYTES,
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true,
        signal,
        ...(options.ca === undefined ? {} : { ca: options.ca }),
        headers: {
          'User-Agent': USER_AGENT,
          Accept: '*/*',
          Connection: 'close',
          ...(post ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': String(ONE_CLICK_BODY.length) } : {}),
        },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        const location = response.headers.location;
        // Only the status line and headers matter; the body is never read.
        response.destroy();
        if ((REDIRECTS_AS_GET.has(status) || REDIRECTS_KEEP_METHOD.has(status)) && typeof location === 'string') resolve({ redirect: location, status });
        else resolve(status >= HTTP_OK_MIN && status <= HTTP_OK_MAX ? { ok: true, status } : fail('status', status));
      },
    );
    request.on('timeout', () => {
      request.destroy(new Error('timeout'));
    });
    request.on('error', (error: NodeJS.ErrnoException) => {
      if (signal.aborted || error.message === 'timeout') resolve(fail('timeout'));
      else if (/certificate|self.signed|altnames|SSL|TLS/i.test(`${error.code ?? ''} ${error.message}`)) resolve(fail('tls'));
      else resolve(fail('connect'));
    });
    if (post) request.write(ONE_CLICK_BODY);
    request.end();
  });
}

/**
 * Sends the RFC 8058 one-click POST (body `List-Unsubscribe=One-Click`) to `text`. Resolves to ok for a 2xx answer after at
 * most two validated redirects, otherwise to the reason (for the log only: the browser is told nothing more specific).
 */
export async function postOneClick(text: string, options: FetchOptions = {}): Promise<PostOutcome> {
  const abort = new AbortController();
  const timer = setTimeout(() => {
    abort.abort();
  }, options.totalTimeoutMs ?? TOTAL_TIMEOUT_MS);
  try {
    let current = text;
    let method: 'POST' | 'GET' = 'POST';
    for (let redirects = 0; ; redirects += 1) {
      const target = validateTarget(current, options.ports);
      if (!target) return fail(redirects === 0 ? 'invalid' : 'blocked');
      const addresses = await publicAddresses(target.url.hostname, options);
      if (addresses === 'dns' || addresses === 'blocked') return fail(addresses);
      const outcome = await requestOnce({ target, addresses, method }, options, abort.signal);
      if (!('redirect' in outcome)) return outcome;
      if (redirects >= MAX_REDIRECTS) return fail('too_many_redirects', outcome.status);
      if (REDIRECTS_AS_GET.has(outcome.status)) method = 'GET';
      try {
        current = new URL(outcome.redirect, target.url).href;
      } catch {
        return fail('invalid');
      }
    }
  } finally {
    clearTimeout(timer);
  }
}
