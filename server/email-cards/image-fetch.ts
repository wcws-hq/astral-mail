/**
 * Fetches one image for the card image proxy, under the same outbound rules as the unsubscribe request (unsubscribe-net.ts):
 * https only on the default port, no credentials or IP literals in the address, a name that resolves only to public addresses
 * with the connection pinned to them (DNS rebinding), at most two redirects that are each checked again, no cookies, no Referer,
 * a fixed User-Agent and certificate checks. On top of that for a body that is read: 6 seconds in total, 2 MB at most, and
 * the type must be PNG, JPEG, GIF or WebP both as declared and by the file's first bytes (never SVG, which can carry script).
 */
import https from 'node:https';
import { pinnedLookup, publicAddresses, validateTarget } from '../unsubscribe-net.ts';
import type { FetchOptions } from '../unsubscribe-net.ts';

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const TOTAL_TIMEOUT_MS = 6_000;
const MAX_REDIRECTS = 2;
const MAX_RESPONSE_HEADER_BYTES = 16 * 1024;
const USER_AGENT = 'AstralMail-CardImage/1.0';
const HTTP_OK = 200;
const HTTP_REDIRECT: readonly number[] = [301, 302, 303, 307, 308];

export type ImageType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
type ImageFailure = 'invalid' | 'blocked' | 'dns' | 'connect' | 'timeout' | 'too_many_redirects' | 'status' | 'tls' | 'type' | 'too_large';
export type ImageOutcome = { readonly ok: true; readonly type: ImageType; readonly body: Buffer } | { readonly ok: false; readonly reason: ImageFailure };

const fail = (reason: ImageFailure): ImageOutcome => ({ ok: false, reason });
const DECLARED: Readonly<Record<string, ImageType>> = { 'image/png': 'image/png', 'image/jpeg': 'image/jpeg', 'image/jpg': 'image/jpeg', 'image/gif': 'image/gif', 'image/webp': 'image/webp' };

/** The image type the first bytes show, or undefined. */
export function sniffImage(bytes: Uint8Array): ImageType | undefined {
  const at = (index: number): number => bytes[index] ?? -1;
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47 && at(4) === 0x0d && at(5) === 0x0a && at(6) === 0x1a && at(7) === 0x0a) return 'image/png';
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'image/jpeg';
  if (at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x38 && (at(4) === 0x37 || at(4) === 0x39) && at(5) === 0x61) return 'image/gif';
  if (at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 && at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50) return 'image/webp';
  return undefined;
}

type Hop = { readonly ok: true; readonly type: ImageType; readonly body: Buffer } | { readonly ok: false; readonly reason: ImageFailure } | { readonly redirect: string };

function requestOnce(url: URL, port: number, addresses: readonly string[], options: FetchOptions, signal: AbortSignal): Promise<Hop> {
  return new Promise((resolve) => {
    const request = https.request(
      {
        host: url.hostname,
        port,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        lookup: pinnedLookup(addresses),
        agent: false,
        timeout: options.idleTimeoutMs ?? TOTAL_TIMEOUT_MS,
        maxHeaderSize: MAX_RESPONSE_HEADER_BYTES,
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true,
        signal,
        ...(options.ca === undefined ? {} : { ca: options.ca }),
        headers: { 'User-Agent': USER_AGENT, Accept: 'image/png,image/jpeg,image/gif,image/webp', 'Accept-Encoding': 'identity', Connection: 'close' },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        const location = response.headers.location;
        if (HTTP_REDIRECT.includes(status) && typeof location === 'string') {
          response.destroy();
          resolve({ redirect: location });
          return;
        }
        const declared = DECLARED[(response.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() ?? ''];
        const length = Number(response.headers['content-length'] ?? 0);
        if (status !== HTTP_OK) {
          response.destroy();
          resolve(fail('status'));
        } else if (declared === undefined) {
          response.destroy();
          resolve(fail('type'));
        } else if (length > MAX_IMAGE_BYTES) {
          response.destroy();
          resolve(fail('too_large'));
        } else {
          const chunks: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_IMAGE_BYTES) {
              response.destroy();
              resolve(fail('too_large'));
            } else {
              chunks.push(chunk);
            }
          });
          response.on('end', () => {
            const body = Buffer.concat(chunks);
            resolve(sniffImage(body) === declared ? { ok: true, type: declared, body } : fail('type'));
          });
          response.on('error', () => {
            resolve(fail(signal.aborted ? 'timeout' : 'connect'));
          });
        }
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
    request.end();
  });
}

/** Fetches `text` (an https address) and returns the image, or the reason it was refused (for the log only). */
export async function fetchImage(text: string, options: FetchOptions = {}): Promise<ImageOutcome> {
  const abort = new AbortController();
  const timer = setTimeout(() => {
    abort.abort();
  }, options.totalTimeoutMs ?? TOTAL_TIMEOUT_MS);
  try {
    let current = text;
    for (let redirects = 0; ; redirects += 1) {
      const target = validateTarget(current, options.ports);
      if (!target) return fail(redirects === 0 ? 'invalid' : 'blocked');
      const addresses = await publicAddresses(target.url.hostname, options);
      if (addresses === 'dns' || addresses === 'blocked') return fail(addresses);
      const outcome = await requestOnce(target.url, target.port, addresses, options, abort.signal);
      if (!('redirect' in outcome)) return outcome;
      if (redirects >= MAX_REDIRECTS) return fail('too_many_redirects');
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
