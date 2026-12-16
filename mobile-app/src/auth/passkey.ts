/**
 * Passkey sign-in and enrollment, the native side of web/js/core/passkey.js and web/js/login.js. The platform passkey
 * dialog (Face ID and iCloud Keychain on iOS 18 and later, Credential Manager on Android) evaluates the WebAuthn PRF
 * extension; the secret never leaves the phone and unwraps the mailbox password that the server stores only as a
 * ciphertext. The password then goes through the normal login, so mailcow's own checks (and its two-factor code) apply.
 */
import { Platform } from 'react-native';
import {
  Passkey,
  type PasskeyCreateRequest,
  type PasskeyCreateResult,
  type PasskeyGetRequest,
  type PasskeyGetResult,
} from 'react-native-passkey';
import { base64ToBytes, bytesToBase64url, toBase64url } from '@/lib/base64';
import {
  deriveWrappingKey,
  normalizeEmail,
  SALT_BYTES,
  unwrapPassword,
  wrapPassword,
  type RandomBytes,
} from './passkey-codec';

export const PASSKEY_MESSAGES = {
  prf: 'This passkey or this phone cannot unlock a saved password (it does not support the WebAuthn PRF extension). Try a different passkey, or keep using your password.',
  cancelled: 'The passkey request was cancelled or timed out.',
  failed: 'The passkey could not be used. Try again, or use your password.',
  unsupported: 'Passkeys are not available on this phone.',
  alreadyAdded: 'This passkey is already added. Remove it first to add it again.',
  notLinked:
    'The phone refused passkeys for this server: this copy of Astral Mail is not linked to it. The server must publish apple-app-site-association (iOS) or assetlinks.json (Android) for this exact app, and the app must be built for this server address. Use your password for now.',
  noPasskey:
    'No passkey for this account was found on this phone. A passkey made on another device appears here only when iCloud Keychain or your password manager syncs it. Use your password, or add a passkey in Settings, Security.',
} as const;

/** `code` says what happened; `message` is for the person. */
export class PasskeyError extends Error {
  readonly code:
    'unsupported' | 'cancelled' | 'already_added' | 'prf_unsupported' | 'not_linked' | 'no_passkey' | 'failed';
  constructor(code: PasskeyError['code'], message: string) {
    super(message);
    this.name = 'PasskeyError';
    this.code = code;
  }
}

/** The part of the native module this file uses, so tests can stand in for the phone. */
export interface PasskeyPort {
  isSupported(): boolean;
  get(request: PasskeyGetRequest): Promise<PasskeyGetResult>;
  create(request: PasskeyCreateRequest): Promise<PasskeyCreateResult>;
}

export const nativePasskeys: PasskeyPort = {
  isSupported: () => Passkey.isSupported(),
  get: (request) => Passkey.get(request),
  create: (request) => Passkey.create(request),
};

/** What the server sent for one address (POST /api/passkey/options). */
export interface AuthOffer {
  email: string;
  options: {
    challenge: string;
    rpId: string;
    timeout?: number;
    allowCredentials?: { id: string; type?: string; transports?: string[] }[];
  };
  /** Credential id to PRF salt. */
  salts: Record<string, string>;
}

/** What react-native-passkey rejects with: a plain `{ error, message }` object, not an Error. */
function nativeFailure(error: unknown): { name: string; message: string } {
  if (error instanceof Error) return { name: error.name, message: error.message };
  if (typeof error === 'object' && error !== null) {
    const { error: name, message } = error as { error?: unknown; message?: unknown };
    return { name: typeof name === 'string' ? name : '', message: typeof message === 'string' ? message : '' };
  }
  return { name: '', message: String(error) };
}

function explain(error: unknown): PasskeyError {
  if (error instanceof PasskeyError) return error;
  const { name, message } = nativeFailure(error);
  const text = `${name} ${message}`;
  // The platform could not tie the app to the site: a configuration problem, not something to retry.
  if (
    name === 'BadConfiguration' ||
    /not associated with domain|RP ID cannot be validated|associated domain/i.test(text)
  )
    return new PasskeyError('not_linked', PASSKEY_MESSAGES.notLinked);
  if (name === 'NoCredentials') return new PasskeyError('no_passkey', PASSKEY_MESSAGES.noPasskey);
  if (name === 'CredentialAlreadyExists' || /already|InvalidState|excluded/i.test(text))
    return new PasskeyError('already_added', PASSKEY_MESSAGES.alreadyAdded);
  if (name === 'UserCancelled' || name === 'TimedOut' || /cancel|NotAllowed|timed out|timeout|dismiss/i.test(text))
    return new PasskeyError('cancelled', PASSKEY_MESSAGES.cancelled);
  if (name === 'NotSupported') return new PasskeyError('unsupported', PASSKEY_MESSAGES.unsupported);
  if (/prf|unsupported/i.test(text)) return new PasskeyError('prf_unsupported', PASSKEY_MESSAGES.prf);
  return new PasskeyError('failed', PASSKEY_MESSAGES.failed);
}

/** The 32 byte PRF secret from a native result, or null. Accepts base64 and base64url. */
function prfSecretOf(result: PasskeyGetResult | PasskeyCreateResult): Uint8Array | null {
  const first = result.clientExtensionResults?.prf?.results?.first;
  if (typeof first !== 'string' || first === '') return null;
  const bytes = base64ToBytes(first);
  return bytes.length === 32 ? bytes : null;
}

/** The assertion in the shape the server checks. The PRF secret is deliberately left out. */
export function assertionToServerJson(result: PasskeyGetResult) {
  return {
    id: toBase64url(result.id),
    rawId: toBase64url(result.rawId ?? result.id),
    type: 'public-key' as const,
    ...attachment(result.authenticatorAttachment),
    clientExtensionResults: {},
    response: {
      clientDataJSON: toBase64url(result.response.clientDataJSON),
      authenticatorData: toBase64url(result.response.authenticatorData),
      signature: toBase64url(result.response.signature),
      ...(result.response.userHandle ? { userHandle: toBase64url(result.response.userHandle) } : {}),
    },
  };
}

export function registrationToServerJson(result: PasskeyCreateResult) {
  return {
    id: toBase64url(result.id),
    rawId: toBase64url(result.rawId),
    type: 'public-key' as const,
    ...attachment(result.authenticatorAttachment),
    clientExtensionResults: {},
    response: {
      clientDataJSON: toBase64url(result.response.clientDataJSON),
      attestationObject: toBase64url(result.response.attestationObject),
      transports: (result.response.transports ?? []).map(String),
    },
  };
}

function attachment(value: string | undefined): { authenticatorAttachment?: 'platform' | 'cross-platform' } {
  return value === 'platform' || value === 'cross-platform' ? { authenticatorAttachment: value } : {};
}

export interface Assertion {
  /** Send this to POST /api/passkey/verify. */
  response: ReturnType<typeof assertionToServerJson>;
  /** Decrypts the wrapped password that /api/passkey/verify returns. Throws when it no longer matches. */
  unlock: (wrapped: string) => string;
}

/** Asks the platform to sign the server's challenge and evaluate PRF on the passkey's salt. */
export async function getAssertion(offer: AuthOffer, port: PasskeyPort = nativePasskeys): Promise<Assertion> {
  if (!port.isSupported()) throw new PasskeyError('unsupported', PASSKEY_MESSAGES.unsupported);
  const evalByCredential: Record<string, { first: string }> = {};
  for (const [credentialId, salt] of Object.entries(offer.salts))
    evalByCredential[credentialId] = { first: toBase64url(salt) };
  const request: PasskeyGetRequest = {
    challenge: offer.options.challenge,
    rpId: offer.options.rpId,
    userVerification: 'required',
    ...(offer.options.timeout === undefined ? {} : { timeout: offer.options.timeout }),
    allowCredentials: (offer.options.allowCredentials ?? []).map((entry) => ({
      type: 'public-key' as const,
      id: entry.id,
    })),
    extensions: { prf: { evalByCredential } },
  };
  try {
    const result = await port.get(request);
    const secret = prfSecretOf(result);
    if (!secret) throw new PasskeyError('prf_unsupported', PASSKEY_MESSAGES.prf);
    const key = deriveWrappingKey(secret);
    const credentialId = toBase64url(result.id);
    return {
      response: assertionToServerJson(result),
      unlock: (wrapped) => unwrapPassword(key, wrapped, { email: offer.email, credentialId }),
    };
  } catch (error) {
    throw explain(error);
  }
}

/** The registration options JSON the server returns (POST /api/passkeys/register/options). */
export interface RegistrationOptions {
  challenge: string;
  rp: { id: string; name: string };
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: { type: 'public-key'; alg: number }[];
  timeout?: number;
  excludeCredentials?: { id: string; type?: string; transports?: string[] }[];
  authenticatorSelection?: PasskeyCreateRequest['authenticatorSelection'];
}

export interface Enrollment {
  /** Send these to POST /api/passkeys/register/verify together with the challenge. */
  response: ReturnType<typeof registrationToServerJson>;
  salt: string;
  wrapped: string;
}

/**
 * Creates a passkey and wraps `password` with its PRF secret. Some authenticators only evaluate PRF when signing in, so a
 * second prompt is made once before giving up.
 */
export async function createEnrollment(
  {
    options,
    email,
    password,
    randomBytes,
  }: { options: RegistrationOptions; email: string; password: string; randomBytes: RandomBytes },
  port: PasskeyPort = nativePasskeys,
): Promise<Enrollment> {
  if (!port.isSupported()) throw new PasskeyError('unsupported', PASSKEY_MESSAGES.unsupported);
  const salt = randomBytes(SALT_BYTES);
  const request: PasskeyCreateRequest = {
    challenge: options.challenge,
    rp: options.rp,
    user: options.user,
    pubKeyCredParams: options.pubKeyCredParams,
    attestation: 'none',
    ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
    excludeCredentials: (options.excludeCredentials ?? []).map((entry) => ({
      type: 'public-key' as const,
      id: entry.id,
    })),
    ...(options.authenticatorSelection ? { authenticatorSelection: options.authenticatorSelection } : {}),
    extensions: { prf: { eval: { first: bytesToBase64url(salt) } } },
  };
  try {
    const created = await port.create(request);
    let secret = prfSecretOf(created);
    if (!secret) {
      if (created.clientExtensionResults?.prf?.enabled !== true)
        throw new PasskeyError('prf_unsupported', PASSKEY_MESSAGES.prf);
      const again = await port.get({
        challenge: bytesToBase64url(randomBytes(32)),
        rpId: options.rp.id,
        userVerification: 'required',
        allowCredentials: [{ type: 'public-key', id: toBase64url(created.rawId) }],
        extensions: { prf: { eval: { first: bytesToBase64url(salt) } } },
      });
      secret = prfSecretOf(again);
      if (!secret) throw new PasskeyError('prf_unsupported', PASSKEY_MESSAGES.prf);
    }
    const wrapped = wrapPassword(
      deriveWrappingKey(secret),
      password,
      { email: normalizeEmail(email), credentialId: toBase64url(created.id) },
      randomBytes,
    );
    return { response: registrationToServerJson(created), salt: bytesToBase64url(salt), wrapped };
  } catch (error) {
    throw explain(error);
  }
}

/** The name shown in the passkey list. */
export function deviceLabel(): string {
  return Platform.OS === 'ios' ? 'iPhone' : 'Android phone';
}
