import { Platform } from 'react-native';
import type * as ZustandModule from 'zustand';
import { ApiError, NetworkError } from '@/core/errors';
import {
  registerThisDevice,
  sanitizeAppVersion,
  sanitizeDeviceName,
  sanitizeLocale,
  sanitizeTimeZone,
  sendHeartbeat,
  unregisterThisDevice,
  updateThisDevice,
} from './devices';
import * as pushToken from './push-token';
import { useSyncSettings } from './settings';

interface Sent {
  path: string;
  method: string;
  json: Record<string, unknown>;
}
interface RequestOptions {
  method: string;
  json: Record<string, unknown>;
}

const mockRequest = jest.fn<Promise<unknown>, [string, RequestOptions]>();

/** Every request made so far, as the server would see it. */
function sent(): Sent[] {
  return mockRequest.mock.calls.map(([path, options]) => ({ path, method: options.method, json: options.json }));
}

jest.mock('@/core/runtime', () => ({ getApi: () => ({ request: mockRequest }) }));
jest.mock('expo-constants', () => ({ __esModule: true, default: { expoConfig: { version: '1.2.3' } } }));
jest.mock('expo-device', () => ({ deviceName: "Sam's iPhone" }));
jest.mock('./push-token', () => ({
  getPushPermission: jest.fn(),
  requestPushPermission: jest.fn(),
  getPushToken: jest.fn(),
}));
jest.mock(
  './settings',
  () => {
    const { create } = jest.requireActual<typeof ZustandModule>('zustand');
    const useSyncSettings = create<{
      calendar: boolean;
      contacts: boolean;
      realtime: boolean;
      deviceId: string | null;
      set: (patch: object) => void;
    }>((set) => ({
      calendar: true,
      contacts: false,
      realtime: true,
      deviceId: null,
      set: (patch) => {
        set(patch);
      },
    }));
    return {
      useSyncSettings,
      isFeatureEnabled: (id: 'calendar' | 'contacts') => useSyncSettings.getState()[id],
    };
  },
  { virtual: true },
);

const permission = jest.mocked(pushToken.getPushPermission);
const askPermission = jest.mocked(pushToken.requestPushPermission);
const token = jest.mocked(pushToken.getPushToken);

const IOS_TOKEN = 'ab'.repeat(32);
const DEVICE_ID = 'q3Zk0b1nQhK8m4m7yJq9Ug';
const DEVICE = { id: DEVICE_ID };

// the server's rules (server/mobile-devices.ts, server/mobile-routes.ts), written out again so a drift shows up here
const SERVER_RULES = {
  appVersion: /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,31}$/,
  locale: /^[A-Za-z]{2,3}(?:[_-][A-Za-z0-9]{2,8}){0,3}$/,
  timeZone: /^[A-Za-z0-9_+/-]+$/,
  capability: /^[a-z][a-z0-9._-]{0,31}$/,
  iosToken: /^[0-9a-fA-F]{32,200}$/,
  androidToken: /^[A-Za-z0-9_:.-]{20,4096}$/,
};
const REGISTER_KEYS = [
  'platform',
  'pushToken',
  'appVersion',
  'deviceName',
  'locale',
  'timeZone',
  'capabilities',
  'notifications',
];
const PATCH_KEYS = REGISTER_KEYS.filter((key) => key !== 'platform');
const NOTIFICATION_KEYS = ['mail', 'calendar', 'contacts', 'showSenderAndSubject', 'quietHours'];

function expectServerAccepts(body: Record<string, unknown>, keys: string[], platform: 'ios' | 'android'): void {
  expect(Object.keys(body).every((key) => keys.includes(key))).toBe(true);
  expect(body.appVersion).toMatch(SERVER_RULES.appVersion);
  const name = body.deviceName as string;
  expect(name.length).toBeGreaterThanOrEqual(1);
  expect(name.length).toBeLessThanOrEqual(60);
  // eslint-disable-next-line no-control-regex -- the server refuses control characters
  expect(name).not.toMatch(/[\u0000-\u001f\u007f]/);
  expect(body.locale as string).toMatch(SERVER_RULES.locale);
  expect((body.locale as string).length).toBeLessThanOrEqual(35);
  expect(body.timeZone as string).toMatch(SERVER_RULES.timeZone);
  expect(() => new Intl.DateTimeFormat('en-GB', { timeZone: body.timeZone as string })).not.toThrow();
  const capabilities = body.capabilities as string[];
  expect(capabilities.length).toBeLessThanOrEqual(16);
  for (const capability of capabilities) expect(capability).toMatch(SERVER_RULES.capability);
  if (typeof body.pushToken === 'string')
    expect(body.pushToken).toMatch(platform === 'ios' ? SERVER_RULES.iosToken : SERVER_RULES.androidToken);
  const notifications = body.notifications as Record<string, unknown>;
  expect(Object.keys(notifications).every((key) => NOTIFICATION_KEYS.includes(key))).toBe(true);
  if ('mail' in notifications) expect(['alert', 'silent', 'off']).toContain(notifications.mail);
  if ('calendar' in notifications) expect(typeof notifications.calendar).toBe('boolean');
}

function settings() {
  return useSyncSettings.getState();
}

beforeEach(() => {
  mockRequest.mockReset();
  permission.mockReset().mockResolvedValue('granted');
  askPermission.mockReset().mockResolvedValue('granted');
  token.mockReset().mockResolvedValue(IOS_TOKEN);
  settings().set({ deviceId: null, calendar: true, contacts: false });
  jest.replaceProperty(Platform, 'OS', 'ios');
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('sanitizers', () => {
  it('keeps what the server accepts and repairs what it does not', () => {
    expect(sanitizeAppVersion('1.2.3')).toBe('1.2.3');
    expect(sanitizeAppVersion('1.2.3 (build 4)')).toBe('1.2.3--build-4-');
    expect(sanitizeAppVersion('-v1')).toBe('v1');
    expect(sanitizeAppVersion('1'.repeat(50))).toHaveLength(32);
    expect(sanitizeAppVersion(undefined)).toBe('0.0.0');
    expect(sanitizeAppVersion('')).toBe('0.0.0');

    expect(sanitizeDeviceName("  Sam's\tiPhone  ")).toBe("Sam's iPhone");
    expect(sanitizeDeviceName('x'.repeat(80))).toHaveLength(60);
    expect(sanitizeDeviceName(null)).toBe('Phone');
    expect(sanitizeDeviceName('\n\u0007')).toBe('Phone');
    const cut = sanitizeDeviceName(`${'a'.repeat(59)}\u{1F600}`);
    expect(cut).toBe('a'.repeat(59));

    expect(sanitizeLocale('en-GB')).toBe('en-GB');
    expect(sanitizeLocale('en_US')).toBe('en_US');
    expect(sanitizeLocale('en-US-u-ca-gregory')).toBe('en-US');
    expect(sanitizeLocale('')).toBe('en');
    expect(sanitizeLocale('x')).toBe('en');

    expect(sanitizeTimeZone('Europe/London')).toBe('Europe/London');
    expect(sanitizeTimeZone('Not a zone!')).toBe('UTC');
    expect(sanitizeTimeZone(undefined)).toBe('UTC');
  });
});

describe('registerThisDevice', () => {
  it('posts a body the server accepts on iOS', async () => {
    mockRequest.mockResolvedValue({ device: DEVICE, created: true });
    const result = await registerThisDevice({ askPermission: true });

    expect(result).toEqual({ state: 'registered', deviceId: DEVICE_ID });
    expect(askPermission).toHaveBeenCalledTimes(1);
    expect(mockRequest).toHaveBeenCalledTimes(1);
    const [call] = sent();
    expect(call?.path).toBe('/api/mobile/devices');
    expect(call?.method).toBe('POST');
    expect(call?.json).toMatchObject({
      platform: 'ios',
      pushToken: IOS_TOKEN,
      appVersion: '1.2.3',
      deviceName: "Sam's iPhone",
      capabilities: ['silent-push'],
      notifications: { mail: 'off', calendar: true, contacts: false },
    });
    expectServerAccepts(call?.json ?? {}, REGISTER_KEYS, 'ios');
    expect(settings().deviceId).toBe(DEVICE_ID);
  });

  it('uses data-push and an FCM token on Android', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    const fcm = 'dXNlci1kZXZpY2U6QVBBOTFiR3-abcdefghijklmnop';
    token.mockResolvedValue(fcm);
    mockRequest.mockResolvedValue({ device: DEVICE, created: true });
    await registerThisDevice({ askPermission: false });

    const json = sent()[0]?.json ?? {};
    expect(json).toMatchObject({ platform: 'android', pushToken: fcm, capabilities: ['data-push'] });
    expectServerAccepts(json, REGISTER_KEYS, 'android');
    expect(askPermission).not.toHaveBeenCalled();
  });

  it('lists a phone without a token and says why', async () => {
    permission.mockResolvedValue('denied');
    mockRequest.mockResolvedValue({ device: DEVICE, created: true });
    const refused = await registerThisDevice({ askPermission: false });
    expect(refused).toEqual({ state: 'no-token', deviceId: DEVICE_ID, reason: 'permission' });
    expect(sent()[0]?.json).not.toHaveProperty('pushToken');
    expect(token).not.toHaveBeenCalled();

    permission.mockResolvedValue('granted');
    token.mockResolvedValue(null);
    expect(await registerThisDevice({ askPermission: false })).toEqual({
      state: 'no-token',
      deviceId: DEVICE_ID,
      reason: 'unavailable',
    });
  });

  it('never sends a token the server would refuse', async () => {
    token.mockResolvedValue('not hex!');
    mockRequest.mockResolvedValue({ device: DEVICE, created: true });
    const result = await registerThisDevice({ askPermission: false });
    expect(result.state).toBe('no-token');
    expect(sent()[0]?.json).not.toHaveProperty('pushToken');
  });

  it('refreshes with PATCH when an id is stored, sending only what the patch schema allows', async () => {
    settings().set({ deviceId: DEVICE_ID });
    mockRequest.mockResolvedValue({ device: DEVICE });
    const result = await updateThisDevice();

    expect(result).toEqual({ state: 'registered', deviceId: DEVICE_ID });
    expect(mockRequest).toHaveBeenCalledTimes(1);
    const [call] = sent();
    expect(call?.path).toBe(`/api/mobile/devices/${DEVICE_ID}`);
    expect(call?.method).toBe('PATCH');
    expectServerAccepts(call?.json ?? {}, PATCH_KEYS, 'ios');
    expect(call?.json.pushToken).toBe(IOS_TOKEN);
    expect(call?.json.notifications).toEqual({ calendar: true, contacts: false });
  });

  it('re-sends a changed token and the calendar and contacts switches', async () => {
    settings().set({ deviceId: DEVICE_ID });
    mockRequest.mockResolvedValue({ device: DEVICE });
    await updateThisDevice();
    const next = 'cd'.repeat(32);
    token.mockResolvedValue(next);
    settings().set({ contacts: true });
    await updateThisDevice();

    const second = sent()[1]?.json;
    expect(second?.pushToken).toBe(next);
    expect(second?.notifications).toEqual({ calendar: true, contacts: true });
  });

  it('forgets the server token when permission is refused, but keeps it when only reading failed', async () => {
    settings().set({ deviceId: DEVICE_ID });
    mockRequest.mockResolvedValue({ device: DEVICE });
    permission.mockResolvedValue('denied');
    await updateThisDevice();
    expect(sent()[0]?.json.pushToken).toBeNull();

    permission.mockResolvedValue('granted');
    token.mockResolvedValue(null);
    await updateThisDevice();
    expect(sent()[1]?.json).not.toHaveProperty('pushToken');
  });

  it('registers anew when the PATCH finds no such phone', async () => {
    settings().set({ deviceId: 'old-id' });
    mockRequest
      .mockRejectedValueOnce(new ApiError(404, 'not_found', 'That phone is not registered.'))
      .mockResolvedValueOnce({ device: DEVICE, created: true });
    const result = await updateThisDevice();

    expect(result).toEqual({ state: 'registered', deviceId: DEVICE_ID });
    expect(sent().map((call) => call.method)).toEqual(['PATCH', 'POST']);
    expect(settings().deviceId).toBe(DEVICE_ID);
  });

  it('turns server answers into results and never throws', async () => {
    mockRequest.mockRejectedValue(new ApiError(404, 'not_found', 'Not found.'));
    settings().set({ deviceId: 'stale' });
    expect(await registerThisDevice({ askPermission: false })).toEqual({ state: 'no-registry' });
    expect(settings().deviceId).toBeNull();

    mockRequest.mockRejectedValue(new ApiError(503, 'unavailable', 'Unavailable.'));
    expect(await registerThisDevice({ askPermission: false })).toEqual({ state: 'no-registry' });

    mockRequest.mockRejectedValue(new ApiError(409, 'device_limit', 'Too many phones.'));
    expect(await registerThisDevice({ askPermission: false })).toEqual({ state: 'limit' });

    mockRequest.mockRejectedValue(new ApiError(409, 'something_else', 'Conflict.'));
    expect(await registerThisDevice({ askPermission: false })).toEqual({ state: 'error', message: 'Conflict.' });

    mockRequest.mockRejectedValue(new NetworkError());
    expect(await registerThisDevice({ askPermission: false })).toEqual({ state: 'offline' });

    mockRequest.mockRejectedValue(new ApiError(429, 'too_many_requests', 'Slow down.'));
    expect(await registerThisDevice({ askPermission: false })).toEqual({ state: 'error', message: 'Slow down.' });

    mockRequest.mockRejectedValue(new Error('boom'));
    expect(await registerThisDevice({ askPermission: false })).toEqual({ state: 'error', message: 'boom' });
  });

  it('keeps the stored id when a PATCH fails for a reason other than 404', async () => {
    settings().set({ deviceId: DEVICE_ID });
    mockRequest.mockRejectedValue(new NetworkError());
    expect(await updateThisDevice()).toEqual({ state: 'offline' });
    expect(settings().deviceId).toBe(DEVICE_ID);
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  it('refuses platforms without a phone registry', async () => {
    jest.replaceProperty(Platform, 'OS', 'web');
    expect((await registerThisDevice({ askPermission: false })).state).toBe('error');
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('runs overlapping calls one after another so a phone is posted once', async () => {
    const gate = Promise.withResolvers<unknown>();
    mockRequest.mockImplementationOnce(() => gate.promise);
    mockRequest.mockResolvedValue({ device: DEVICE });
    const first = registerThisDevice({ askPermission: false });
    const second = updateThisDevice();
    gate.resolve({ device: DEVICE, created: true });
    await Promise.all([first, second]);

    expect(sent().map((call) => call.method)).toEqual(['POST', 'PATCH']);
  });
});

describe('unregisterThisDevice', () => {
  it('deletes the registration and clears the id', async () => {
    settings().set({ deviceId: DEVICE_ID });
    mockRequest.mockResolvedValue(null);
    await unregisterThisDevice();
    expect(mockRequest).toHaveBeenCalledWith(`/api/mobile/devices/${DEVICE_ID}`, { method: 'DELETE' });
    expect(settings().deviceId).toBeNull();
  });

  it.each([
    ['404', new ApiError(404, 'not_found', 'gone')],
    ['401', new ApiError(401, 'session_expired', 'ended')],
    ['network', new NetworkError()],
  ])('ignores %s and still clears the id', async (_name, error) => {
    settings().set({ deviceId: DEVICE_ID });
    mockRequest.mockRejectedValue(error);
    await expect(unregisterThisDevice()).resolves.toBeUndefined();
    expect(settings().deviceId).toBeNull();
  });

  it('does nothing without an id', async () => {
    await unregisterThisDevice();
    expect(mockRequest).not.toHaveBeenCalled();
  });
});

describe('sendHeartbeat', () => {
  it('posts seen for the stored id', async () => {
    settings().set({ deviceId: DEVICE_ID });
    mockRequest.mockResolvedValue(null);
    await sendHeartbeat();
    expect(mockRequest).toHaveBeenCalledWith(`/api/mobile/devices/${DEVICE_ID}/seen`, { method: 'POST' });
  });

  it('does nothing without an id', async () => {
    await sendHeartbeat();
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('registers again when the server forgot the phone', async () => {
    settings().set({ deviceId: DEVICE_ID });
    mockRequest
      .mockRejectedValueOnce(new ApiError(404, 'not_found', 'gone'))
      .mockRejectedValueOnce(new ApiError(404, 'not_found', 'gone'))
      .mockResolvedValueOnce({ device: { id: 'bbbbbbbbbbbbbbbbbbbbbb' }, created: true });
    await sendHeartbeat();

    expect(sent().map((call) => `${call.method} ${call.path}`)).toEqual([
      `POST /api/mobile/devices/${DEVICE_ID}/seen`,
      `PATCH /api/mobile/devices/${DEVICE_ID}`,
      'POST /api/mobile/devices',
    ]);
    expect(settings().deviceId).toBe('bbbbbbbbbbbbbbbbbbbbbb');
  });

  it('swallows other failures', async () => {
    settings().set({ deviceId: DEVICE_ID });
    mockRequest.mockRejectedValue(new NetworkError());
    await expect(sendHeartbeat()).resolves.toBeUndefined();
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });
});
