/**
 * The pure part of passkey sign-in, ported from web/js/core/passkey-codec.js so a passkey made in the browser unlocks in
 * the app and the other way round. The authenticator evaluates the WebAuthn PRF extension on a per-passkey salt and
 * returns a 32 byte secret that never reaches the server. HKDF turns it into an AES-256-GCM key, and that key encrypts the
 * mailbox password. The server only holds the ciphertext and the salt, so it cannot decrypt.
 *
 * The browser uses WebCrypto; React Native has none, so HKDF and AES-GCM come from @noble (audited, pure JavaScript).
 */
import { gcm } from '@noble/ciphers/aes.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { base64ToBytes, bytesToBase64url } from '@/lib/base64';

const KEY_LABEL = 'astral-mail passkey password v1';
const AAD_LABEL = 'astral-mail-passkey-v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const BLOCK_BYTES = 64;
const LENGTH_BYTES = 2;
export const SALT_BYTES = 32;
/** Same limit as the sign-in form and the server. */
export const MAX_PASSWORD_CHARS = 1024;
const MAX_PASSWORD_BYTES = 0xffff;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

export type RandomBytes = (length: number) => Uint8Array;

/** The key the server files a passkey under: the address as it is typed, trimmed and in lower case. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** The 32 byte AES key for a PRF secret. */
export function deriveWrappingKey(prfSecret: Uint8Array): Uint8Array {
  return hkdf(sha256, prfSecret, new Uint8Array(SALT_BYTES), encoder.encode(KEY_LABEL), 32);
}

/** The ciphertext is bound to the account and the passkey, so it cannot be moved to another one and still decrypt. */
function additionalData(email: string, credentialId: string): Uint8Array {
  return encoder.encode(`${AAD_LABEL}|${normalizeEmail(email)}|${credentialId}`);
}

export interface WrapContext {
  email: string;
  credentialId: string;
}

/**
 * Encrypts the password. The plaintext is padded to a multiple of 64 bytes first, so the stored size reveals little about
 * the password length. Returns base64url of the IV followed by the ciphertext.
 */
export function wrapPassword(
  key: Uint8Array,
  password: string,
  context: WrapContext,
  randomBytes: RandomBytes,
): string {
  const bytes = encoder.encode(password);
  if (password.length > MAX_PASSWORD_CHARS || bytes.length === 0 || bytes.length > MAX_PASSWORD_BYTES) {
    throw new RangeError('Password length is not supported');
  }
  const padded = new Uint8Array(Math.ceil((LENGTH_BYTES + bytes.length) / BLOCK_BYTES) * BLOCK_BYTES);
  padded[0] = bytes.length >> 8;
  padded[1] = bytes.length & 0xff;
  padded.set(bytes, LENGTH_BYTES);
  const iv = randomBytes(IV_BYTES);
  const sealed = gcm(key, iv, additionalData(context.email, context.credentialId)).encrypt(padded);
  const blob = new Uint8Array(IV_BYTES + sealed.length);
  blob.set(iv);
  blob.set(sealed, IV_BYTES);
  return bytesToBase64url(blob);
}

/** Reverses wrapPassword. Throws when the key, the account or the passkey does not match, or the data was altered. */
export function unwrapPassword(key: Uint8Array, wrapped: string, context: WrapContext): string {
  const blob = base64ToBytes(wrapped);
  if (blob.length < IV_BYTES + TAG_BYTES + BLOCK_BYTES) throw new RangeError('Wrapped password is too short');
  const padded = gcm(key, blob.subarray(0, IV_BYTES), additionalData(context.email, context.credentialId)).decrypt(
    blob.subarray(IV_BYTES),
  );
  const length = ((padded[0] ?? 0) << 8) | (padded[1] ?? 0);
  if (length === 0 || LENGTH_BYTES + length > padded.length) throw new RangeError('Wrapped password is damaged');
  return decoder.decode(padded.subarray(LENGTH_BYTES, LENGTH_BYTES + length));
}
