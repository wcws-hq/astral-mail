/**
 * Typed client for the phone registry and the status route of the Astral server (server/mobile-routes.ts). Bodies are
 * strict objects on the server: a field that is not listed here is a 400, so the types below are exactly the accepted keys.
 */
import { getApi } from '@/core/runtime';

export type DevicePlatform = 'ios' | 'android';
export type MailNotifications = 'alert' | 'silent' | 'off';

export interface NotificationPatch {
  mail?: MailNotifications;
  calendar?: boolean;
  contacts?: boolean;
  showSenderAndSubject?: boolean;
  quietHours?: { enabled?: boolean; start?: string; end?: string };
}

export interface RegisterBody {
  platform: DevicePlatform;
  /** Omitted or null for a phone without a token (notifications refused): it is still listed. */
  pushToken?: string | null;
  appVersion: string;
  deviceName: string;
  locale: string;
  timeZone: string;
  capabilities?: string[];
  notifications?: NotificationPatch;
}

/** Any of these; an empty body only counts as the phone being in use. `null` for the token forgets it. */
export interface PatchBody {
  deviceName?: string;
  pushToken?: string | null;
  appVersion?: string;
  locale?: string;
  timeZone?: string;
  capabilities?: string[];
  notifications?: NotificationPatch;
}

export interface RegisteredDevice {
  id: string;
  platform: DevicePlatform;
  name: string;
  appVersion: string;
  locale: string;
  timeZone: string;
  capabilities: string[];
  createdAt: number;
  lastSeenAt: number;
  push: 'registered' | 'none';
  notifications: {
    mail: MailNotifications;
    calendar: boolean;
    contacts: boolean;
    showSenderAndSubject: boolean;
    quietHours: { enabled: boolean; start: string; end: string };
  };
}

export type ProviderState = 'ready' | 'unconfigured' | 'paused';
export type WatchState = 'starting' | 'ok' | 'unreachable' | 'needs_attention';
export type DavWatchState = WatchState | 'needs_access';

export interface MobileStatus {
  registry: boolean;
  maxDevices: number;
  devices: number;
  push: { state: 'off' | 'no_provider' | 'ready'; ios: ProviderState; android: ProviderState };
  /** Null unless push is ready. */
  watch: {
    backgroundAccess: 'ready' | 'missing' | 'rejected' | 'unreadable';
    mail: {
      watching: 'idle' | 'poll' | 'off';
      state: WatchState;
      lastCheckedAt: number | null;
      lastChangeAt: number | null;
    };
    calendar: { watching: boolean; state: DavWatchState; lastChangeAt: number | null };
    contacts: { watching: boolean; state: DavWatchState; lastChangeAt: number | null };
  } | null;
  serverTime: number;
}

const BASE = '/api/mobile';
const deviceUrl = (id: string): string => `${BASE}/devices/${encodeURIComponent(id)}`;

export function getMobileStatus(): Promise<MobileStatus> {
  return getApi().request<MobileStatus>(`${BASE}/status`);
}

export function listDevices(): Promise<{ devices: RegisteredDevice[]; max: number }> {
  return getApi().request<{ devices: RegisteredDevice[]; max: number }>(`${BASE}/devices`);
}

export function registerDevice(body: RegisterBody): Promise<{ device: RegisteredDevice; created: boolean }> {
  return getApi().request<{ device: RegisteredDevice; created: boolean }>(`${BASE}/devices`, {
    method: 'POST',
    json: body,
  });
}

export function patchDevice(id: string, body: PatchBody): Promise<{ device: RegisteredDevice }> {
  return getApi().request<{ device: RegisteredDevice }>(deviceUrl(id), { method: 'PATCH', json: body });
}

export async function deleteDevice(id: string): Promise<void> {
  await getApi().request(deviceUrl(id), { method: 'DELETE' });
}

export async function markDeviceSeen(id: string): Promise<void> {
  await getApi().request(`${deviceUrl(id)}/seen`, { method: 'POST' });
}
