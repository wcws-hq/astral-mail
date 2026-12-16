/**
 * Browser side of passkey sign-in: the navigator.credentials calls around the pure helpers in passkey-codec.js.
 * `credentials` is navigator.credentials; it can be replaced in tests.
 */
import {
  CHALLENGE_BYTES,
  SALT_BYTES,
  assertionToJSON,
  bytesToBase64url,
  creationOptionsFromJSON,
  deriveWrappingKey,
  prfSecret,
  randomBytes,
  registrationToJSON,
  requestOptionsFromJSON,
  unwrapPassword,
  wrapPassword,
} from './passkey-codec.js';

const PRF_MESSAGE =
  'This passkey or browser cannot unlock a saved password (it does not support the WebAuthn PRF extension). Try a different passkey, or keep using your password.';

/** `code` is one of: unsupported, cancelled, already_added, prf_unsupported, failed. */
export class PasskeyError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PasskeyError';
    this.code = code;
  }
}

/** True when this browser can create and use passkeys on this page. */
export function passkeysSupported(env = globalThis) {
  return (
    env.isSecureContext !== false &&
    typeof env.PublicKeyCredential === 'function' &&
    typeof env.navigator?.credentials?.create === 'function' &&
    typeof env.crypto?.subtle?.deriveKey === 'function'
  );
}

function explain(error) {
  if (error instanceof PasskeyError) return error;
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'AbortError') {
    return new PasskeyError('cancelled', 'The passkey request was cancelled or timed out.');
  }
  if (name === 'InvalidStateError') {
    return new PasskeyError('already_added', 'This passkey is already added. Remove it first to add it again.');
  }
  if (name === 'NotSupportedError') return new PasskeyError('prf_unsupported', PRF_MESSAGE);
  return new PasskeyError('failed', 'The passkey could not be used. Try again, or use your password.');
}

/**
 * Creates a passkey for the signed-in account and wraps `password` with its PRF secret.
 * `options` is the registration options JSON from the server. Resolves to what the server stores.
 */
export async function createPasskey({ options, email, password, credentials = globalThis.navigator?.credentials }) {
  const salt = randomBytes(SALT_BYTES);
  try {
    const credential = await credentials.create({ publicKey: creationOptionsFromJSON(options, salt) });
    if (!credential) throw new PasskeyError('cancelled', 'The passkey request was cancelled or timed out.');
    const results = credential.getClientExtensionResults().prf;
    let secret = prfSecret(credential);
    if (!secret) {
      // Some authenticators, security keys mostly, only evaluate PRF when signing in, so ask once more before giving up.
      if (!results?.enabled) throw new PasskeyError('prf_unsupported', PRF_MESSAGE);
      secret = await evaluateOnly({ credentials, rawId: credential.rawId, rpId: options.rp.id, salt });
    }
    const key = await deriveWrappingKey(secret);
    const wrapped = await wrapPassword(key, password, { email, credentialId: credential.id });
    return { response: registrationToJSON(credential), salt: bytesToBase64url(salt), wrapped };
  } catch (error) {
    throw explain(error);
  }
}

/** A sign-in made only to read the PRF secret. Its assertion is never sent anywhere. */
async function evaluateOnly({ credentials, rawId, rpId, salt }) {
  const assertion = await credentials.get({
    publicKey: {
      challenge: randomBytes(CHALLENGE_BYTES),
      rpId,
      allowCredentials: [{ type: 'public-key', id: rawId }],
      userVerification: 'required',
      extensions: { prf: { eval: { first: salt } } },
    },
  });
  const secret = assertion ? prfSecret(assertion) : null;
  if (!secret) throw new PasskeyError('prf_unsupported', PRF_MESSAGE);
  return secret;
}

/**
 * Asks the person's passkey to sign the server's challenge. `options` and `salts` come from POST /api/passkey/options.
 * Resolves to the assertion to send to the server, plus a function that unlocks the wrapped password the server returns.
 */
export async function getAssertion({ options, salts, email, credentials = globalThis.navigator?.credentials }) {
  try {
    const assertion = await credentials.get({ publicKey: requestOptionsFromJSON(options, salts) });
    if (!assertion) throw new PasskeyError('cancelled', 'The passkey request was cancelled or timed out.');
    const secret = prfSecret(assertion);
    if (!secret) throw new PasskeyError('prf_unsupported', PRF_MESSAGE);
    const key = await deriveWrappingKey(secret);
    return {
      response: assertionToJSON(assertion),
      unlock: (wrapped) => unwrapPassword(key, wrapped, { email, credentialId: assertion.id }),
    };
  } catch (error) {
    throw explain(error);
  }
}
