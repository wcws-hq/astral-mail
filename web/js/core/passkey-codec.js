/**
 * The pure part of passkey sign-in: base64url helpers, the WebCrypto wrapping of the mailbox password, and the
 * conversions between the server's JSON and the binary objects WebAuthn wants. Nothing here touches the page or
 * navigator.credentials, so it runs the same in a browser and in the tests.
 *
 * How the password is protected: the authenticator evaluates the WebAuthn PRF extension on a random salt and returns a
 * 32 byte secret that never leaves the browser and is not sent to the server. HKDF turns it into an AES-GCM key, and that
 * key encrypts the password. The server stores the ciphertext and the salt, but not the secret, so it cannot decrypt.
 */

const KEY_LABEL = 'astral-mail passkey password v1';
const AAD_LABEL = 'astral-mail-passkey-v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const BLOCK_BYTES = 64;
const LENGTH_BYTES = 2;
export const SALT_BYTES = 32;
export const CHALLENGE_BYTES = 32;
/** Same limit as the sign-in form and the server. */
export const MAX_PASSWORD_CHARS = 1024;
const MAX_PASSWORD_BYTES = 0xffff;

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

export function bytesToBase64url(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64urlToBytes(text) {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new TypeError('Not base64url');
  const padded = text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** The key the server files a passkey under: the address as it is typed, trimmed and in lower case. */
export function normalizeEmail(email) {
  return String(email).trim().toLowerCase();
}

export function randomBytes(length, cryptoApi = globalThis.crypto) {
  return cryptoApi.getRandomValues(new Uint8Array(length));
}

/** Turns the PRF secret from the authenticator into an AES-GCM key that cannot be exported. */
export async function deriveWrappingKey(prfOutput, subtle = globalThis.crypto.subtle) {
  const material = await subtle.importKey('raw', prfOutput, 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(SALT_BYTES), info: encoder.encode(KEY_LABEL) },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** The ciphertext is bound to the account and the passkey, so it cannot be moved to another one and still decrypt. */
function additionalData(email, credentialId) {
  return encoder.encode(`${AAD_LABEL}|${normalizeEmail(email)}|${credentialId}`);
}

/**
 * Encrypts the password. The plaintext is padded to a multiple of 64 bytes first, so the stored size reveals little about
 * the password length. Returns base64url of IV followed by ciphertext.
 */
export async function wrapPassword(key, password, { email, credentialId }, cryptoApi = globalThis.crypto) {
  const bytes = encoder.encode(password);
  if (password.length > MAX_PASSWORD_CHARS || bytes.length === 0 || bytes.length > MAX_PASSWORD_BYTES) {
    throw new RangeError('Password length is not supported');
  }
  const padded = new Uint8Array(Math.ceil((LENGTH_BYTES + bytes.length) / BLOCK_BYTES) * BLOCK_BYTES);
  padded[0] = bytes.length >> 8;
  padded[1] = bytes.length & 0xff;
  padded.set(bytes, LENGTH_BYTES);
  const iv = randomBytes(IV_BYTES, cryptoApi);
  const sealed = new Uint8Array(
    await cryptoApi.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: additionalData(email, credentialId) }, key, padded),
  );
  const blob = new Uint8Array(IV_BYTES + sealed.length);
  blob.set(iv);
  blob.set(sealed, IV_BYTES);
  return bytesToBase64url(blob);
}

/** Reverses wrapPassword. Throws when the key, the account or the passkey does not match, or the data was altered. */
export async function unwrapPassword(key, wrapped, { email, credentialId }, subtle = globalThis.crypto.subtle) {
  const blob = base64urlToBytes(wrapped);
  if (blob.length < IV_BYTES + TAG_BYTES + BLOCK_BYTES) throw new RangeError('Wrapped password is too short');
  const padded = new Uint8Array(
    await subtle.decrypt(
      { name: 'AES-GCM', iv: blob.subarray(0, IV_BYTES), additionalData: additionalData(email, credentialId) },
      key,
      blob.subarray(IV_BYTES),
    ),
  );
  const length = (padded[0] << 8) | padded[1];
  if (length === 0 || LENGTH_BYTES + length > padded.length) throw new RangeError('Wrapped password is damaged');
  return decoder.decode(padded.subarray(LENGTH_BYTES, LENGTH_BYTES + length));
}

/** navigator.credentials.create() options from the server's JSON, asking the authenticator to evaluate PRF on `salt`. */
export function creationOptionsFromJSON(json, salt) {
  return {
    rp: json.rp,
    user: { id: base64urlToBytes(json.user.id), name: json.user.name, displayName: json.user.displayName },
    challenge: base64urlToBytes(json.challenge),
    pubKeyCredParams: json.pubKeyCredParams,
    timeout: json.timeout,
    excludeCredentials: (json.excludeCredentials ?? []).map(descriptorFromJSON),
    authenticatorSelection: json.authenticatorSelection,
    attestation: 'none',
    extensions: { prf: { eval: { first: salt } } },
  };
}

/** navigator.credentials.get() options from the server's JSON; `salts` maps each credential id to its PRF salt. */
export function requestOptionsFromJSON(json, salts) {
  const evalByCredential = {};
  for (const [credentialId, salt] of Object.entries(salts)) evalByCredential[credentialId] = { first: base64urlToBytes(salt) };
  return {
    challenge: base64urlToBytes(json.challenge),
    rpId: json.rpId,
    timeout: json.timeout,
    userVerification: 'required',
    allowCredentials: (json.allowCredentials ?? []).map(descriptorFromJSON),
    extensions: { prf: { evalByCredential } },
  };
}

function descriptorFromJSON(descriptor) {
  return { type: 'public-key', id: base64urlToBytes(descriptor.id), transports: descriptor.transports };
}

/** The 32 byte PRF secret from a credential's client extension results, or null when there is none. */
export function prfSecret(credential) {
  const first = credential.getClientExtensionResults().prf?.results?.first;
  return first ? new Uint8Array(first) : null;
}

/** What the server needs from a new credential. The PRF secret is deliberately left out. */
export function registrationToJSON(credential) {
  const transports = typeof credential.response.getTransports === 'function' ? credential.response.getTransports() : [];
  return {
    id: credential.id,
    rawId: bytesToBase64url(credential.rawId),
    type: credential.type,
    ...attachmentField(credential),
    clientExtensionResults: {},
    response: {
      clientDataJSON: bytesToBase64url(credential.response.clientDataJSON),
      attestationObject: bytesToBase64url(credential.response.attestationObject),
      transports,
    },
  };
}

/** What the server needs from a sign-in assertion. The PRF secret is deliberately left out. */
export function assertionToJSON(credential) {
  const { userHandle } = credential.response;
  return {
    id: credential.id,
    rawId: bytesToBase64url(credential.rawId),
    type: credential.type,
    ...attachmentField(credential),
    clientExtensionResults: {},
    response: {
      clientDataJSON: bytesToBase64url(credential.response.clientDataJSON),
      authenticatorData: bytesToBase64url(credential.response.authenticatorData),
      signature: bytesToBase64url(credential.response.signature),
      ...(userHandle && userHandle.byteLength > 0 ? { userHandle: bytesToBase64url(userHandle) } : {}),
    },
  };
}

/** The attachment field, only when the browser reported one of the two values WebAuthn defines. */
function attachmentField({ authenticatorAttachment }) {
  return authenticatorAttachment === 'platform' || authenticatorAttachment === 'cross-platform' ? { authenticatorAttachment } : {};
}
