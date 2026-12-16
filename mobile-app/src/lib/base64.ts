/** base64 and base64url without relying on atob/btoa, which differ between runtimes. */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const LOOKUP = new Map<string, number>(Array.from(ALPHABET).map((char, index) => [char, index]));

export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index] ?? 0;
    const b = bytes[index + 1] ?? 0;
    const c = bytes[index + 2] ?? 0;
    const word = (a << 16) | (b << 8) | c;
    out += ALPHABET.charAt((word >> 18) & 63) + ALPHABET.charAt((word >> 12) & 63);
    out += index + 1 < bytes.length ? ALPHABET.charAt((word >> 6) & 63) : '=';
    out += index + 2 < bytes.length ? ALPHABET.charAt(word & 63) : '=';
  }
  return out;
}

/** Accepts base64 and base64url, with or without padding. Throws a TypeError for anything else. */
export function base64ToBytes(text: string): Uint8Array {
  const clean = text.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  if (!/^[A-Za-z0-9+/]*$/.test(clean) || clean.length % 4 === 1) throw new TypeError('Not base64');
  const bytes = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let written = 0;
  for (let index = 0; index < clean.length; index += 4) {
    const a = LOOKUP.get(clean.charAt(index)) ?? 0;
    const b = LOOKUP.get(clean.charAt(index + 1)) ?? 0;
    const c = index + 2 < clean.length ? (LOOKUP.get(clean.charAt(index + 2)) ?? 0) : 0;
    const d = index + 3 < clean.length ? (LOOKUP.get(clean.charAt(index + 3)) ?? 0) : 0;
    const word = (a << 18) | (b << 12) | (c << 6) | d;
    bytes[written++] = (word >> 16) & 255;
    if (index + 2 < clean.length) bytes[written++] = (word >> 8) & 255;
    if (index + 3 < clean.length) bytes[written++] = word & 255;
  }
  return bytes;
}

export function bytesToBase64url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Re-encodes any base64 flavour as base64url without padding (what the server's checks want). */
export function toBase64url(text: string): string {
  return bytesToBase64url(base64ToBytes(text));
}
