/**
 * "Stay signed in on this phone". The server can give a phone that is registered with it a long-lived device token. While
 * it is valid the app gets a new session from it without a password (POST /api/mobile/session/resume), so the person is
 * not asked to sign in again for up to the server's limit (30 days). The token is a credential for this phone only: it is
 * not the mailbox password, the server rotates it on every use, and the person can end it from Settings or the web
 * Security centre.
 *
 * Where it lives: the OS secure store, this device only (never in a backup, never synced), and only the id and the expiry
 * date, which are not secret, in the key-value store. It never reaches the query cache or a log. With the app lock on, the
 * token is read only after the app was unlocked.
 */
import * as SecureStore from 'expo-secure-store';
import { ApiError, NetworkError, TimeoutError } from '@/core/errors';
import { KV_KEYS, kv } from '@/core/kv';
import { getApi, setCsrfToken } from '@/core/runtime';
import { registerThisDevice, unregisterThisDevice } from '@/sync/devices';
import { fetchSession, type SessionInfo } from './auth-api';
import { useAppLock } from './app-lock';

const CURRENT_KEY = 'astral.resume.token';
const PENDING_KEY = 'astral.resume.pending';
const OPTIONS = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY } as const;

/** What is not secret: which phone record and until when. */
export interface ResumeMeta {
  deviceId: string;
  expiresAt: number;
}

export interface StoredResume extends ResumeMeta {
  deviceToken: string;
}

export const RESUME_ENDED_MESSAGE = 'This phone was signed out. Sign in again.';

export function loadResumeMeta(): ResumeMeta | null {
  const meta = kv.getJson<Partial<ResumeMeta> | null>(KV_KEYS.resumeMeta, null);
  return meta && typeof meta.deviceId === 'string' && typeof meta.expiresAt === 'number'
    ? { deviceId: meta.deviceId, expiresAt: meta.expiresAt }
    : null;
}

function parse(raw: string | null): StoredResume | null {
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as Partial<StoredResume>;
    return typeof value.deviceId === 'string' &&
      typeof value.deviceToken === 'string' &&
      typeof value.expiresAt === 'number'
      ? { deviceId: value.deviceId, deviceToken: value.deviceToken, expiresAt: value.expiresAt }
      : null;
  } catch {
    return null;
  }
}

/**
 * The stored token. A token written to PENDING but not yet moved to CURRENT (the app stopped in between) is the newer one,
 * so it is finished here: promoted to CURRENT and removed from PENDING.
 */
export async function readStoredResume(): Promise<StoredResume | null> {
  const pending = parse(await SecureStore.getItemAsync(PENDING_KEY));
  if (pending) {
    await SecureStore.setItemAsync(CURRENT_KEY, JSON.stringify(pending), OPTIONS);
    await SecureStore.deleteItemAsync(PENDING_KEY);
    kv.setJson(KV_KEYS.resumeMeta, { deviceId: pending.deviceId, expiresAt: pending.expiresAt } satisfies ResumeMeta);
    return pending;
  }
  return parse(await SecureStore.getItemAsync(CURRENT_KEY));
}

/**
 * Keeps a token, and replaces an older one safely: the new token is written next to the old one first, then becomes the
 * current one, then the extra copy goes. At every step at least one valid copy exists.
 */
export async function storeResume(token: StoredResume): Promise<void> {
  const json = JSON.stringify(token);
  await SecureStore.setItemAsync(PENDING_KEY, json, OPTIONS);
  await SecureStore.setItemAsync(CURRENT_KEY, json, OPTIONS);
  await SecureStore.deleteItemAsync(PENDING_KEY);
  kv.setJson(KV_KEYS.resumeMeta, { deviceId: token.deviceId, expiresAt: token.expiresAt } satisfies ResumeMeta);
}

export async function clearResume(): Promise<void> {
  kv.remove(KV_KEYS.resumeMeta);
  await SecureStore.deleteItemAsync(PENDING_KEY);
  await SecureStore.deleteItemAsync(CURRENT_KEY);
}

export type ResumeResult =
  /** `session` is null when the new session is live but its details could not be read right now. */
  | { kind: 'resumed'; session: SessionInfo | null }
  /** The server no longer accepts the token. It was removed from the phone. */
  | { kind: 'expired' }
  /** Nothing answered. The token is kept. */
  | { kind: 'offline' }
  /** The server answered with an error that is not a refusal (busy, down). The token is kept. */
  | { kind: 'unavailable' }
  /** The app lock was not opened. The token is kept. */
  | { kind: 'locked' }
  | { kind: 'none' };

interface ResumeAnswer {
  csrfToken: string;
  deviceToken: string;
  expiresAt: number;
}

async function resumeNow(): Promise<ResumeResult> {
  const stored = await readStoredResume();
  if (!stored) return { kind: 'none' };
  const lock = useAppLock.getState();
  if (lock.enabled && lock.locked && !(await lock.unlock())) return { kind: 'locked' };
  let answer: ResumeAnswer;
  try {
    answer = await getApi().request<ResumeAnswer>('/api/mobile/session/resume', {
      method: 'POST',
      json: { deviceId: stored.deviceId, deviceToken: stored.deviceToken },
      anonymous: true,
      keepSessionOn401: true,
    });
  } catch (error) {
    if (error instanceof NetworkError || error instanceof TimeoutError) return { kind: 'offline' };
    if (error instanceof ApiError) {
      // 401 is a refusal (session_expired, invalid_token); 404 means this server does not do it (any more).
      if (error.status === 401 || error.status === 404) {
        await clearResume();
        return { kind: 'expired' };
      }
      return { kind: 'unavailable' };
    }
    throw error;
  }
  // The server already rotated the token: keep the new one before anything else can fail.
  await storeResume({ deviceId: stored.deviceId, deviceToken: answer.deviceToken, expiresAt: answer.expiresAt });
  setCsrfToken(answer.csrfToken);
  try {
    return { kind: 'resumed', session: await fetchSession() };
  } catch {
    return { kind: 'resumed', session: null };
  }
}

let inflight: Promise<ResumeResult> | null = null;

/**
 * Gets a new session from the stored device token. Callers that ask while one is running share it, so a burst of failed
 * requests makes one resume (and one rotation). It never retries by itself.
 */
export function resumeSession(): Promise<ResumeResult> {
  inflight ??= resumeNow().finally(() => {
    inflight = null;
  });
  return inflight;
}

export type StayResult =
  | { kind: 'enabled'; expiresAt: number }
  | { kind: 'unsupported' }
  | { kind: 'limit' }
  | { kind: 'offline' }
  | { kind: 'error'; message: string };

interface StayAnswer {
  deviceToken: string;
  expiresAt: number;
}

/**
 * Registers this phone with the server if it is not yet (a push token is not needed) and asks for a device token.
 * The person is signed in at this point, so no password is involved.
 */
export async function enableStaySignedIn(): Promise<StayResult> {
  const device = await registerThisDevice({ askPermission: false });
  if (device.state === 'offline') return { kind: 'offline' };
  if (device.state === 'no-registry') return { kind: 'unsupported' };
  if (device.state === 'limit') return { kind: 'limit' };
  if (device.state === 'error') return { kind: 'error', message: device.message };
  try {
    const answer = await getApi().request<StayAnswer>(
      `/api/mobile/devices/${encodeURIComponent(device.deviceId)}/stay-signed-in`,
      { method: 'POST' },
    );
    await storeResume({ deviceId: device.deviceId, deviceToken: answer.deviceToken, expiresAt: answer.expiresAt });
    return { kind: 'enabled', expiresAt: answer.expiresAt };
  } catch (error) {
    if (error instanceof NetworkError || error instanceof TimeoutError) return { kind: 'offline' };
    if (error instanceof ApiError) {
      if (error.status === 404 || error.status === 503) return { kind: 'unsupported' };
      return { kind: 'error', message: error.message };
    }
    throw error;
  }
}

/** Removes this phone from the server's list (which ends its token) and from the phone. */
export async function forgetThisPhone(): Promise<void> {
  await unregisterThisDevice();
  await clearResume();
}
