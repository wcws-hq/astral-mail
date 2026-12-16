import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { getPushPermission, getPushToken, requestPushPermission, watchPushToken } from './push-token';

jest.mock('expo-notifications', () => ({
  PermissionStatus: { GRANTED: 'granted', DENIED: 'denied', UNDETERMINED: 'undetermined' },
  AndroidImportance: { LOW: 4 },
  getPermissionsAsync: jest.fn(),
  requestPermissionsAsync: jest.fn(),
  getDevicePushTokenAsync: jest.fn(),
  setNotificationChannelAsync: jest.fn(),
  addPushTokenListener: jest.fn(),
}));

const getPermissions = jest.mocked(Notifications.getPermissionsAsync);
const requestPermissions = jest.mocked(Notifications.requestPermissionsAsync);
const getToken = jest.mocked(Notifications.getDevicePushTokenAsync);
const setChannel = jest.mocked(Notifications.setNotificationChannelAsync);

function answer(status: Notifications.PermissionStatus): Notifications.NotificationPermissionsStatus {
  return { status } as Notifications.NotificationPermissionsStatus;
}

beforeEach(() => {
  getPermissions.mockReset().mockResolvedValue(answer(Notifications.PermissionStatus.GRANTED));
  requestPermissions.mockReset().mockResolvedValue(answer(Notifications.PermissionStatus.GRANTED));
  getToken.mockReset().mockResolvedValue({ type: 'ios', data: 'ab'.repeat(32) });
  setChannel.mockReset().mockResolvedValue(null);
  jest.replaceProperty(Platform, 'OS', 'ios');
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('permission', () => {
  it('maps the three states and treats a failing module as refused', async () => {
    expect(await getPushPermission()).toBe('granted');
    getPermissions.mockResolvedValue(answer(Notifications.PermissionStatus.DENIED));
    expect(await getPushPermission()).toBe('denied');
    getPermissions.mockResolvedValue(answer(Notifications.PermissionStatus.UNDETERMINED));
    expect(await getPushPermission()).toBe('undetermined');
    getPermissions.mockRejectedValue(new Error('no module'));
    expect(await getPushPermission()).toBe('denied');
  });

  it('asks through the OS prompt', async () => {
    requestPermissions.mockResolvedValue(answer(Notifications.PermissionStatus.DENIED));
    expect(await requestPushPermission()).toBe('denied');
    requestPermissions.mockRejectedValue(new Error('no module'));
    expect(await requestPushPermission()).toBe('denied');
    expect(requestPermissions).toHaveBeenCalledTimes(2);
  });
});

describe('getPushToken', () => {
  it('returns the native token', async () => {
    expect(await getPushToken()).toBe('ab'.repeat(32));
    expect(setChannel).not.toHaveBeenCalled();
  });

  it('is null without permission and does not ask for a token', async () => {
    getPermissions.mockResolvedValue(answer(Notifications.PermissionStatus.DENIED));
    expect(await getPushToken()).toBeNull();
    expect(getToken).not.toHaveBeenCalled();
  });

  it('is null, not an error, when the platform cannot supply one', async () => {
    getToken.mockRejectedValue(new Error('Make sure your app is correctly set up with Firebase'));
    expect(await getPushToken()).toBeNull();
    getToken.mockResolvedValue({ type: 'ios', data: '' });
    expect(await getPushToken()).toBeNull();
    getToken.mockResolvedValue({ type: 'web', data: { endpoint: 'x', keys: { p256dh: 'a', auth: 'b' } } });
    expect(await getPushToken()).toBeNull();
  });

  it('creates the three low importance channels on Android first', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    getToken.mockResolvedValue({ type: 'android', data: 'fcm-token-value-0123456789' });
    expect(await getPushToken()).toBe('fcm-token-value-0123456789');
    expect(setChannel.mock.calls.map(([id]) => id)).toEqual(['mail', 'calendar', 'contacts']);
    for (const [, channel] of setChannel.mock.calls)
      expect(channel.importance).toBe(Notifications.AndroidImportance.LOW);
  });

  it('still returns null when a channel cannot be created', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    setChannel.mockRejectedValue(new Error('no'));
    expect(await getPushToken()).toBeNull();
  });
});

describe('watchPushToken', () => {
  it('calls back when the token changes and unsubscribes', () => {
    const remove = jest.fn();
    jest.mocked(Notifications.addPushTokenListener).mockReturnValue({ remove });
    const changed = jest.fn();
    const stop = watchPushToken(changed);
    jest.mocked(Notifications.addPushTokenListener).mock.calls[0]?.[0]({ type: 'ios', data: 'cd'.repeat(32) });
    expect(changed).toHaveBeenCalledTimes(1);
    stop();
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
