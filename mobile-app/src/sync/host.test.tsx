import { act, render } from '@testing-library/react-native';
import { ensureBackgroundTask } from './background';
import { watchNativeContacts } from './contacts/register';
import { registerThisDevice, unregisterThisDevice, updateThisDevice } from './devices';
import { disableRealtime, enableRealtime, SyncHost } from './host';
import { configureNotificationHandler, listenForPushes, registerNotificationTask } from './notifications';
import { watchPushToken } from './push-token';
import { useSyncSettings } from './settings';

jest.mock('./background', () => ({ ensureBackgroundTask: jest.fn() }));
jest.mock('./contacts/register', () => ({ watchNativeContacts: jest.fn() }));
jest.mock('./devices', () => ({
  registerThisDevice: jest.fn(),
  unregisterThisDevice: jest.fn(),
  updateThisDevice: jest.fn(),
}));
jest.mock('./foreground', () => ({ useForegroundTriggers: jest.fn() }));
jest.mock('./notifications', () => ({
  configureNotificationHandler: jest.fn(),
  listenForPushes: jest.fn(),
  registerNotificationTask: jest.fn(),
}));
jest.mock('./push-token', () => ({ watchPushToken: jest.fn() }));
jest.mock(
  './settings',
  () => {
    const { create } = jest.requireActual<typeof import('zustand')>('zustand');
    const useSyncSettings = create<{
      calendar: boolean;
      contacts: boolean;
      realtime: boolean;
      deviceId: string | null;
      set: (patch: object) => void;
    }>((set) => ({
      calendar: false,
      contacts: false,
      realtime: false,
      deviceId: null,
      set: (patch) => {
        set(patch);
      },
    }));
    return { useSyncSettings };
  },
  { virtual: true },
);

const stopListening = jest.fn();
const stopWatching = jest.fn();
let tokenChanged: () => void = () => undefined;

function settings() {
  return useSyncSettings.getState();
}

beforeEach(() => {
  jest.mocked(ensureBackgroundTask).mockReset().mockResolvedValue();
  jest.mocked(registerThisDevice).mockReset();
  jest.mocked(unregisterThisDevice).mockReset().mockResolvedValue();
  jest.mocked(updateThisDevice).mockReset().mockResolvedValue({ state: 'registered', deviceId: 'd' });
  jest.mocked(configureNotificationHandler).mockReset();
  jest.mocked(registerNotificationTask).mockReset().mockResolvedValue(true);
  stopListening.mockReset();
  stopWatching.mockReset();
  jest.mocked(listenForPushes).mockReset().mockReturnValue(stopListening);
  jest
    .mocked(watchPushToken)
    .mockReset()
    .mockImplementation((onChange) => {
      tokenChanged = onChange;
      return stopWatching;
    });
  settings().set({ calendar: false, contacts: false, realtime: false, deviceId: null });
});

describe('enableRealtime', () => {
  it('asks for permission, registers and switches on when a push can arrive', async () => {
    jest.mocked(registerThisDevice).mockResolvedValue({ state: 'registered', deviceId: 'd' });
    const result = await enableRealtime();
    expect(result).toEqual({ state: 'registered', deviceId: 'd' });
    expect(registerThisDevice).toHaveBeenCalledWith({ askPermission: true });
    expect(settings().realtime).toBe(true);
    expect(unregisterThisDevice).not.toHaveBeenCalled();
  });

  it('leaves the switch off and the server clean when no token could be had', async () => {
    jest.mocked(registerThisDevice).mockResolvedValue({ state: 'no-token', deviceId: 'd', reason: 'permission' });
    const result = await enableRealtime();
    expect(result).toEqual({ state: 'no-token', deviceId: 'd', reason: 'permission' });
    expect(settings().realtime).toBe(false);
    expect(unregisterThisDevice).toHaveBeenCalledTimes(1);
  });

  it.each([
    { state: 'no-registry' },
    { state: 'limit' },
    { state: 'offline' },
    { state: 'error', message: 'x' },
  ] as const)('leaves the switch off for %j', async (outcome) => {
    jest.mocked(registerThisDevice).mockResolvedValue(outcome);
    expect(await enableRealtime()).toEqual(outcome);
    expect(settings().realtime).toBe(false);
    expect(unregisterThisDevice).not.toHaveBeenCalled();
  });
});

describe('disableRealtime', () => {
  it('removes the phone and clears the flag', async () => {
    settings().set({ realtime: true });
    await disableRealtime();
    expect(unregisterThisDevice).toHaveBeenCalledTimes(1);
    expect(settings().realtime).toBe(false);
  });
});

describe('SyncHost', () => {
  it('renders nothing and wires the notification task and listeners once', async () => {
    const view = await render(<SyncHost />);
    expect(view.toJSON()).toBeNull();
    expect(configureNotificationHandler).toHaveBeenCalledTimes(1);
    expect(registerNotificationTask).toHaveBeenCalledTimes(1);
    expect(listenForPushes).toHaveBeenCalledTimes(1);
    await view.unmount();
    expect(stopListening).toHaveBeenCalledTimes(1);
  });

  it('does not register the phone while instant updates are off', async () => {
    await render(<SyncHost />);
    expect(updateThisDevice).not.toHaveBeenCalled();
    expect(watchPushToken).not.toHaveBeenCalled();
  });

  it('registers when instant updates are on, and again when a toggle or the token changes', async () => {
    settings().set({ realtime: true });
    await render(<SyncHost />);
    expect(updateThisDevice).toHaveBeenCalledTimes(1);

    await act(() => {
      settings().set({ calendar: true });
    });
    expect(updateThisDevice).toHaveBeenCalledTimes(2);
    expect(stopWatching).toHaveBeenCalledTimes(1);

    await act(() => {
      tokenChanged();
    });
    expect(updateThisDevice).toHaveBeenCalledTimes(3);
  });

  it('never unregisters on its own, not even when instant updates are switched off or it unmounts', async () => {
    settings().set({ realtime: true });
    const view = await render(<SyncHost />);
    await act(() => {
      settings().set({ realtime: false });
    });
    await view.unmount();
    expect(unregisterThisDevice).not.toHaveBeenCalled();
    expect(stopWatching).toHaveBeenCalled();
  });

  it('watches the phone contacts only while contacts sync is on', async () => {
    const stop = jest.fn();
    jest.mocked(watchNativeContacts).mockReset().mockReturnValue(stop);
    await render(<SyncHost />);
    expect(watchNativeContacts).not.toHaveBeenCalled();
    await act(() => {
      settings().set({ contacts: true });
    });
    expect(watchNativeContacts).toHaveBeenCalledTimes(1);
    await act(() => {
      settings().set({ contacts: false });
    });
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('keeps the background task for calendar or contacts only', async () => {
    await render(<SyncHost />);
    expect(ensureBackgroundTask).toHaveBeenLastCalledWith(false);
    await act(() => {
      settings().set({ contacts: true });
    });
    expect(ensureBackgroundTask).toHaveBeenLastCalledWith(true);
    await act(() => {
      settings().set({ contacts: false, calendar: true });
    });
    expect(ensureBackgroundTask).toHaveBeenLastCalledWith(true);
    await act(() => {
      settings().set({ calendar: false });
    });
    expect(ensureBackgroundTask).toHaveBeenLastCalledWith(false);
  });
});
