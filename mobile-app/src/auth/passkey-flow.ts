/** The server calls around a passkey sign-in or enrollment, composed with passkey.ts. */
import { ApiError } from '@/core/errors';
import { getApi } from '@/core/runtime';
import { randomBytes } from '@/lib/random';
import { login, type LoginResult } from './auth-api';
import {
  PASSKEY_MESSAGES,
  PasskeyError,
  createEnrollment,
  deviceLabel,
  getAssertion,
  type AuthOffer,
  type PasskeyPort,
  type RegistrationOptions,
  nativePasskeys,
} from './passkey';
import { SIGN_IN_MESSAGES, STALE_PASSKEY_MESSAGE } from './messages';
import { normalizeEmail } from './passkey-codec';

/** A passkey's saved password the server refused: do not offer it again until the password is typed. */
const stale = new Set<string>();

/** Asks the server whether this address has a passkey. Null when it has none or passkeys are off. */
export async function requestOffer(email: string): Promise<AuthOffer | null> {
  const normalized = normalizeEmail(email);
  try {
    const body = await getApi().request<{
      available?: boolean;
      options?: AuthOffer['options'];
      salts?: Record<string, string>;
    }>('/api/passkey/options', {
      method: 'POST',
      json: { email: normalized },
      keepSessionOn401: true,
    });
    return body.available === true && body.options
      ? { email: normalized, options: body.options, salts: body.salts ?? {} }
      : null;
  } catch (error) {
    if (error instanceof ApiError) return null;
    throw error;
  }
}

export type PasskeySignIn =
  LoginResult | { kind: 'passkey-error'; code: PasskeyError['code'] | 'stale'; message: string };

/**
 * Signs in with a passkey. `askCode` supplies the mailbox two-factor code when mailcow asks for it: the saved password
 * and the code go in one login request, like the web.
 */
export async function signInWithPasskey(
  offer: AuthOffer,
  askCode: () => Promise<string | null>,
  port: PasskeyPort = nativePasskeys,
): Promise<PasskeySignIn> {
  let assertion;
  try {
    assertion = await getAssertion(offer, port);
  } catch (error) {
    return failure(error);
  }
  if (stale.has(assertion.response.id)) return { kind: 'passkey-error', code: 'stale', message: STALE_PASSKEY_MESSAGE };
  let wrapped: string;
  try {
    const verified = await getApi().request<{ wrapped: string }>('/api/passkey/verify', {
      method: 'POST',
      json: { challenge: offer.options.challenge, response: assertion.response },
      keepSessionOn401: true,
    });
    wrapped = verified.wrapped;
  } catch (error) {
    if (error instanceof ApiError) {
      return {
        kind: 'passkey-error',
        code: 'failed',
        message: SIGN_IN_MESSAGES[error.code] ?? PASSKEY_MESSAGES.failed,
      };
    }
    throw error;
  }
  let password: string;
  try {
    password = assertion.unlock(wrapped);
  } catch {
    return { kind: 'passkey-error', code: 'stale', message: STALE_PASSKEY_MESSAGE };
  }
  let result = await login(offer.email, password);
  if (result.kind === 'totp-required') {
    const code = await askCode();
    if (code === null) return { kind: 'passkey-error', code: 'cancelled', message: PASSKEY_MESSAGES.cancelled };
    result = await login(offer.email, password, code);
  }
  if (result.kind === 'failed' && result.code === 'invalid_credentials') {
    stale.add(assertion.response.id);
    return { kind: 'passkey-error', code: 'stale', message: STALE_PASSKEY_MESSAGE };
  }
  return result;
}

function failure(error: unknown): PasskeySignIn {
  if (error instanceof PasskeyError) return { kind: 'passkey-error', code: error.code, message: error.message };
  return { kind: 'passkey-error', code: 'failed', message: PASSKEY_MESSAGES.failed };
}

/** Forget which passkeys were refused (the person typed a password). */
export function clearStalePasskeys(): void {
  stale.clear();
}

export type EnrollResult =
  { kind: 'added'; name: string } | { kind: 'totp-required' } | { kind: 'error'; message: string };

/**
 * Adds a passkey for the signed-in mailbox. The server checks `password` with mailcow first, so a typo is never locked in.
 */
export async function enrollPasskey(
  {
    email,
    password,
    verificationCode,
    replaceId,
  }: { email: string; password: string; verificationCode?: string; replaceId?: string },
  port: PasskeyPort = nativePasskeys,
): Promise<EnrollResult> {
  const api = getApi();
  let options: RegistrationOptions;
  try {
    const answer = await api.request<{ status?: string; options?: RegistrationOptions }>(
      '/api/passkeys/register/options',
      {
        method: 'POST',
        json: { password, ...(verificationCode ? { verificationCode } : {}), ...(replaceId ? { replaceId } : {}) },
      },
    );
    if (answer.status === 'totp_required') return { kind: 'totp-required' };
    if (!answer.options) return { kind: 'error', message: PASSKEY_MESSAGES.failed };
    options = answer.options;
  } catch (error) {
    if (error instanceof ApiError)
      return {
        kind: 'error',
        message: error.code === 'invalid_credentials' ? 'That is not your mailbox password.' : error.message,
      };
    throw error;
  }
  try {
    const enrollment = await createEnrollment({ options, email, password, randomBytes }, port);
    const name = deviceLabel();
    await api.request('/api/passkeys/register/verify', {
      method: 'POST',
      json: {
        challenge: options.challenge,
        response: enrollment.response,
        salt: enrollment.salt,
        wrapped: enrollment.wrapped,
        name,
      },
    });
    return { kind: 'added', name };
  } catch (error) {
    if (error instanceof ApiError) return { kind: 'error', message: error.message };
    if (error instanceof PasskeyError) return { kind: 'error', message: error.message };
    throw error;
  }
}

export interface PasskeyEntry {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
}

export async function listPasskeys(): Promise<{ passkeys: PasskeyEntry[]; max: number }> {
  return getApi().request('/api/passkeys');
}

export async function removePasskey(id: string): Promise<void> {
  await getApi().request(`/api/passkeys/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function renamePasskey(id: string, name: string): Promise<void> {
  await getApi().request(`/api/passkeys/${encodeURIComponent(id)}`, { method: 'PATCH', json: { name } });
}

/**
 * Adds a passkey, asking for the two-factor code through `askCode` when the mailbox needs one. The server checks the
 * password and code before anything is created.
 */
export async function enrollPasskeyWithCode(
  input: { email: string; password: string; replaceId?: string },
  askCode: () => Promise<string | null>,
  port: PasskeyPort = nativePasskeys,
): Promise<EnrollResult> {
  let result = await enrollPasskey(input, port);
  if (result.kind === 'totp-required') {
    const code = await askCode();
    if (code === null) return { kind: 'error', message: PASSKEY_MESSAGES.cancelled };
    result = await enrollPasskey({ ...input, verificationCode: code }, port);
  }
  return result;
}
