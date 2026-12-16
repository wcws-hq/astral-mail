/**
 * This phone's registration with the server: register (or refresh), update, remove and the "in use" heartbeat. The server
 * answers are folded into a typed result for the settings screen; nothing here throws.
 */
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import { Platform } from 'react-native';
import { ApiError, isOfflineError } from '@/core/errors';
import {
  deleteDevice,
  markDeviceSeen,
  patchDevice,
  registerDevice,
  type DevicePlatform,
  type PatchBody,
  type RegisterBody,
} from './devices-api';
import { getPushPermission, getPushToken, requestPushPermission } from './push-token';
import { isFeatureEnabled, useSyncSettings } from './settings';

export type DeviceResult =
  | { state: 'registered'; deviceId: string }
  /** Listed on the server, but no push can reach it: notifications are refused, or this build or device has no token. */
  | { state: 'no-token'; deviceId: string; reason: 'permission' | 'unavailable' }
  | { state: 'no-registry' }
  | { state: 'limit' }
  | { state: 'offline' }
  | { state: 'error'; message: string };

export interface RegisterOptions {
  /** Show the OS notification prompt when the choice has not been made yet. */
  askPermission: boolean;
}

const NAME_MAX = 60;
const FALLBACK_NAME = 'Phone';
const FALLBACK_VERSION = '0.0.0';
const FALLBACK_LOCALE = 'en';
const FALLBACK_ZONE = 'UTC';

const LOCALE_PATTERN = /^[A-Za-z]{2,3}(?:[_-][A-Za-z0-9]{2,8}){0,3}$/;
const ZONE_PATTERN = /^[A-Za-z0-9_+/-]{1,64}$/;
const TOKEN_PATTERNS: Record<DevicePlatform, RegExp> = {
  ios: /^[0-9a-fA-F]{32,200}$/,
  android: /^[A-Za-z0-9_:.-]{20,4096}$/,
};

/** One to 32 characters of letters, digits and `. + _ -`, starting with a letter or digit. */
export function sanitizeAppVersion(raw: string | null | undefined): string {
  const cleaned = (raw ?? '')
    .replace(/[^0-9A-Za-z.+_-]/g, '-')
    .replace(/^[^0-9A-Za-z]+/, '')
    .slice(0, 32);
  return cleaned === '' ? FALLBACK_VERSION : cleaned;
}

// eslint-disable-next-line no-control-regex -- control characters are exactly what the server refuses
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/g;

/** One to 60 characters without control characters. */
export function sanitizeDeviceName(raw: string | null | undefined): string {
  let name = (raw ?? '').replace(CONTROL_CHARACTERS, ' ').trim().slice(0, NAME_MAX);
  // a cut can leave half of a surrogate pair at the end
  if (/[\ud800-\udbff]$/.test(name)) name = name.slice(0, -1);
  name = name.trim();
  return name === '' ? FALLBACK_NAME : name;
}

/** A BCP 47 tag the server accepts: unusual extensions (`en-US-u-ca-gregory`) are cut back to language and region. */
export function sanitizeLocale(raw: string | null | undefined): string {
  const tag = raw ?? '';
  if (tag.length <= 35 && LOCALE_PATTERN.test(tag)) return tag;
  const [language, second] = tag.split(/[_-]/);
  if (language && /^[A-Za-z]{2,3}$/.test(language)) {
    return second && /^[A-Za-z0-9]{2,8}$/.test(second) ? `${language}-${second}` : language;
  }
  return FALLBACK_LOCALE;
}

export function sanitizeTimeZone(raw: string | null | undefined): string {
  return raw !== undefined && raw !== null && ZONE_PATTERN.test(raw) ? raw : FALLBACK_ZONE;
}

interface Identity {
  appVersion: string;
  deviceName: string;
  locale: string;
  timeZone: string;
  capabilities: string[];
}

function identity(platform: DevicePlatform): Identity {
  const resolved = Intl.DateTimeFormat().resolvedOptions();
  return {
    appVersion: sanitizeAppVersion(Constants.expoConfig?.version),
    deviceName: sanitizeDeviceName(Device.deviceName),
    locale: sanitizeLocale(resolved.locale),
    timeZone: sanitizeTimeZone(resolved.timeZone),
    capabilities: [platform === 'ios' ? 'silent-push' : 'data-push'],
  };
}

function toResult(error: unknown): DeviceResult {
  if (isOfflineError(error)) return { state: 'offline' };
  if (error instanceof ApiError) {
    if (error.status === 404 || error.status === 503) return { state: 'no-registry' };
    if (error.status === 409 && error.code === 'device_limit') return { state: 'limit' };
    return { state: 'error', message: error.message };
  }
  return { state: 'error', message: error instanceof Error ? error.message : 'The phone could not be registered.' };
}

/** Registrations run one after another, so the settings screen and the host never race into two POSTs. */
let queue: Promise<unknown> = Promise.resolve();
function serial<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task, task);
  queue = next.catch(() => undefined);
  return next;
}

async function sync(options: RegisterOptions): Promise<DeviceResult> {
  const platform = Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : null;
  if (platform === null) return { state: 'error', message: 'Only iOS and Android phones can be registered.' };
  const permission = options.askPermission ? await requestPushPermission() : await getPushPermission();
  const rawToken = permission === 'granted' ? await getPushToken() : null;
  const token = rawToken !== null && TOKEN_PATTERNS[platform].test(rawToken) ? rawToken : null;
  const who = identity(platform);
  const calendar = isFeatureEnabled('calendar');
  const contacts = isFeatureEnabled('contacts');

  let deviceId = useSyncSettings.getState().deviceId;
  if (deviceId) {
    // a granted permission without a token is a failure to read it, which must not wipe the stored one
    const pushToken = token ?? (permission === 'granted' ? undefined : null);
    const body: PatchBody = {
      ...who,
      ...(pushToken === undefined ? {} : { pushToken }),
      notifications: { calendar, contacts },
    };
    try {
      await patchDevice(deviceId, body);
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) return toResult(error);
      deviceId = null;
    }
  }
  if (!deviceId) {
    const body: RegisterBody = {
      platform,
      ...(token === null ? {} : { pushToken: token }),
      ...who,
      notifications: { mail: 'off', calendar, contacts },
    };
    try {
      const { device } = await registerDevice(body);
      deviceId = device.id;
    } catch (error) {
      const result = toResult(error);
      if (result.state === 'no-registry') useSyncSettings.getState().set({ deviceId: null });
      return result;
    }
  }
  useSyncSettings.getState().set({ deviceId });
  if (token === null)
    return { state: 'no-token', deviceId, reason: permission === 'granted' ? 'unavailable' : 'permission' };
  return { state: 'registered', deviceId };
}

/** Registers this phone, or refreshes the stored registration (PATCH first, a new POST when the server forgot it). */
export function registerThisDevice(options: RegisterOptions): Promise<DeviceResult> {
  return serial(() => sync(options));
}

/** Sends the current details, the token and the calendar and contacts switches. Never shows the permission prompt. */
export function updateThisDevice(): Promise<DeviceResult> {
  return serial(() => sync({ askPermission: false }));
}

/** Removes the registration and forgets its id. A server that cannot be reached, or already forgot the phone, is fine. */
export function unregisterThisDevice(): Promise<void> {
  return serial(async () => {
    const { deviceId, set } = useSyncSettings.getState();
    if (!deviceId) return;
    try {
      await deleteDevice(deviceId);
    } catch {
      // 404, an ended session or no network: the server drops the phone when the session ends, and the id is cleared anyway
    }
    set({ deviceId: null });
  });
}

/** Tells the server the app is in use now, which keeps the inbox watch hot. Registers again when the server forgot the phone. */
export async function sendHeartbeat(): Promise<void> {
  const { deviceId } = useSyncSettings.getState();
  if (!deviceId) return;
  try {
    await markDeviceSeen(deviceId);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) await updateThisDevice();
  }
}
