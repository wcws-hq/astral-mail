/** The sign-in routes of the server (server/app.ts, server/passkey-routes.ts), typed. */
import { ApiError, NetworkError, TimeoutError } from '@/core/errors';
import { getApi, setCsrfToken } from '@/core/runtime';
import { OFFLINE_SIGN_IN_MESSAGE, signInMessage } from './messages';

export interface SessionInfo {
  username: string;
  displayName: string;
  csrfToken: string;
  mailcowUiUrl: string;
  maxUploadBytes: number;
  scheduledSend: boolean;
  scheduleMaxHours: number;
  passkeys: boolean;
}

export type LoginResult =
  | { kind: 'signed-in'; session: SessionInfo }
  | { kind: 'totp-required' }
  | { kind: 'failed'; code: string; message: string };

interface LoginBody {
  username: string;
  password: string;
  verificationCode?: string;
}

const text = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback);

function toSession(raw: Record<string, unknown>): SessionInfo {
  return {
    username: text(raw.username),
    displayName: text(raw.displayName, text(raw.username)),
    csrfToken: text(raw.csrfToken),
    mailcowUiUrl: text(raw.mailcowUiUrl),
    maxUploadBytes: Number(raw.maxUploadBytes ?? 0),
    scheduledSend: raw.scheduledSend === true,
    scheduleMaxHours: Number(raw.scheduleMaxHours ?? 0),
    passkeys: raw.passkeys === true,
  };
}

/** POST /api/auth/login. The password is only in this request body; nothing here keeps it. */
export async function login(username: string, password: string, verificationCode?: string): Promise<LoginResult> {
  const body: LoginBody = { username: username.trim(), password };
  if (verificationCode !== undefined && verificationCode.trim() !== '') body.verificationCode = verificationCode.trim();
  try {
    const result = await getApi().request<Record<string, unknown>>('/api/auth/login', {
      method: 'POST',
      json: body,
      keepSessionOn401: true,
    });
    if (result.status === 'totp_required') return { kind: 'totp-required' };
    const session = toSession(result);
    setCsrfToken(session.csrfToken);
    return { kind: 'signed-in', session };
  } catch (error) {
    if (error instanceof ApiError) return { kind: 'failed', code: error.code, message: signInMessage(error.code) };
    if (error instanceof NetworkError || error instanceof TimeoutError)
      return { kind: 'failed', code: 'offline', message: OFFLINE_SIGN_IN_MESSAGE };
    return { kind: 'failed', code: 'unknown', message: signInMessage(undefined) };
  }
}

/** GET /api/auth/session: the current session, null when the server does not know the cookie. Throws a NetworkError when nothing answers. */
export async function fetchSession(): Promise<SessionInfo | null> {
  try {
    const raw = await getApi().request<Record<string, unknown>>('/api/auth/session', { keepSessionOn401: true });
    const session = toSession(raw);
    setCsrfToken(session.csrfToken);
    return session;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}

/** POST /api/auth/logout. Best effort: the local session is dropped whether or not the server answers. */
export async function logout(): Promise<void> {
  try {
    await getApi().request('/api/auth/logout', { method: 'POST', keepSessionOn401: true, timeoutMs: 8000 });
  } catch {
    // the session ends here either way
  }
}
