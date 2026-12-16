/**
 * The image proxy only fetches addresses this server itself found in a message of the signed-in user. Each address is signed
 * with an HMAC over the user and the address, so the proxy cannot be used to fetch an address of someone's choosing, and a
 * signed address copied to another account is worthless there. The signature key is derived from the session secret for this
 * one purpose.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

const IMAGE_PATH = '/api/cards/image';
const MAX_URL_CHARS = 2048;
const PURPOSE = 'astral-mail card image v1';

function signature(secret: string, user: string, url: string): Buffer {
  const key = createHmac('sha256', secret).update(PURPOSE).digest();
  return createHmac('sha256', key).update(`${user.toLowerCase()}\u0000${url}`).digest();
}

/** The same-origin path the browser may load instead of the sender's image address. */
export function imageProxyPath(secret: string, user: string, url: string): string {
  return `${IMAGE_PATH}?u=${Buffer.from(url, 'utf8').toString('base64url')}&s=${signature(secret, user, url).toString('base64url')}`;
}

/** The address behind a proxy path's `u` and `s` values, or undefined when the signature is not this user's for it. */
export function verifyImageToken(secret: string, user: string, encoded: string, given: string): string | undefined {
  if (encoded.length > Math.ceil((MAX_URL_CHARS * 4) / 3) + 4 || !/^[A-Za-z0-9_-]+$/.test(encoded) || !/^[A-Za-z0-9_-]{43}$/.test(given)) return undefined;
  const url = Buffer.from(encoded, 'base64url').toString('utf8');
  if (url.length > MAX_URL_CHARS) return undefined;
  const expected = signature(secret, user, url);
  const supplied = Buffer.from(given, 'base64url');
  return supplied.length === expected.length && timingSafeEqual(supplied, expected) ? url : undefined;
}
