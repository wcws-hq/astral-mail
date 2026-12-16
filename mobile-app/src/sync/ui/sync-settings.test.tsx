import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { router } from 'expo-router';
import { Linking } from 'react-native';
import SyncSettings from '@/app/(app)/settings/sync';
import { useToastStore } from '@/ui';
import { blankReport, type FeatureId, type FeatureReport } from '../feature';
import { registerFeature, resetFeatures } from '../registry';
import { DEFAULT_EXCHANGE_STATE, useExchangeState } from '../exchange/state';
import { DEFAULT_SYNC_SETTINGS, useSyncSettings } from '../settings';

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual<{ default: object }>('react-native-safe-area-context/jest/mock').default,
);
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
}));

const mockRequest = jest.fn();
jest.mock('@/core/runtime', () => ({
  ...jest.requireActual<object>('@/core/runtime'),
  getApi: () => ({ request: mockRequest }),
}));

const mockRequestSync = jest.fn((..._args: unknown[]) => Promise.resolve());
const mockStopSync = jest.fn(() => Promise.resolve());
let mockRunning = false;
jest.mock('../runner', () => {
  const settings = jest.requireActual<{ useSyncSettings: typeof useSyncSettings }>('../settings');
  return {
    requestSync: (...args: unknown[]) => mockRequestSync(...args),
    stopSync: () => mockStopSync(),
    useSyncStatus: () => ({
      running: mockRunning,
      lastReports: settings.useSyncSettings((state) => state.lastReports),
    }),
  };
});

const mockEnable = jest.fn();
const mockDisable = jest.fn(() => Promise.resolve());
jest.mock('../host', () => ({
  enableRealtime: () => mockEnable() as unknown,
  disableRealtime: () => mockDisable(),
}));

const STATUS = {
  registry: true,
  maxDevices: 10,
  devices: 1,
  push: { state: 'ready', ios: 'ready', android: 'ready' },
  watch: null,
  serverTime: 1,
};

const EXCHANGE = { available: true, host: 'mail.example.com', ssl: true, passwords: [], max: 5 };

function fake(id: FeatureId, granted = true) {
  return {
    id,
    label: id,
    isEnabled: () => false,
    permission: jest.fn(() => Promise.resolve('granted' as const)),
    requestPermission: jest.fn(() => Promise.resolve(granted)),
    run: jest.fn(() => Promise.resolve(blankReport(id, 'manual', 0))),
    clear: jest.fn(() => Promise.resolve()),
  };
}

function renderScreen() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  return render(
    <QueryClientProvider client={client}>
      <SyncSettings />
    </QueryClientProvider>,
  );
}

const report = (feature: FeatureId, patch: Partial<FeatureReport> = {}): FeatureReport => ({
  ...blankReport(feature, 'manual', Date.now()),
  ...patch,
});

let openSettings: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  mockRunning = false;
  mockRequest.mockReset();
  mockRequest.mockImplementation((path: string) =>
    Promise.resolve(path.startsWith('/api/mobile/exchange-profile') ? EXCHANGE : STATUS),
  );
  useSyncSettings.setState({ ...DEFAULT_SYNC_SETTINGS });
  useExchangeState.setState({ ...DEFAULT_EXCHANGE_STATE });
  useToastStore.setState({ current: null });
  resetFeatures();
  openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('turning a feature on', () => {
  it('starts off, explains the permission, and asks before it does anything', async () => {
    const calendar = fake('calendar');
    registerFeature(calendar);
    await renderScreen();
    expect(screen.getByRole('switch', { name: 'Calendar sync' }).props.accessibilityState).toMatchObject({
      checked: false,
    });
    expect(screen.getByText(/Needs permission to read and change your calendars\./)).toBeTruthy();
    expect(screen.getByText(/a contact you add to one of those groups is uploaded/)).toBeTruthy();

    await fireEvent.press(screen.getByRole('switch', { name: 'Calendar sync' }));
    expect(screen.getByText('Copy your calendars to this phone?')).toBeTruthy();
    expect(screen.getByText(/not copied to the server/)).toBeTruthy();
    expect(screen.getByText(/turn this off at any time/)).toBeTruthy();
    expect(calendar.requestPermission).not.toHaveBeenCalled();
    expect(useSyncSettings.getState().calendar).toBe(false);
  });

  it('does nothing when the person cancels', async () => {
    const calendar = fake('calendar');
    registerFeature(calendar);
    await renderScreen();
    await fireEvent.press(screen.getByRole('switch', { name: 'Calendar sync' }));
    await fireEvent.press(within(screen.getByTestId('calendar-consent')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Copy your calendars to this phone?')).toBeNull();
    expect(calendar.requestPermission).not.toHaveBeenCalled();
    expect(useSyncSettings.getState().calendar).toBe(false);
  });

  it('sets the flag and syncs once the permission is granted', async () => {
    const calendar = fake('calendar');
    registerFeature(calendar);
    await renderScreen();
    await fireEvent.press(screen.getByRole('switch', { name: 'Calendar sync' }));
    await fireEvent.press(within(screen.getByTestId('calendar-consent')).getByRole('button', { name: 'Turn on' }));
    await waitFor(() => {
      expect(useSyncSettings.getState().calendar).toBe(true);
    });
    expect(calendar.requestPermission).toHaveBeenCalledTimes(1);
    expect(mockRequestSync).toHaveBeenCalledWith('enabled', ['calendar']);
    expect(screen.queryByText('Copy your calendars to this phone?')).toBeNull();
    expect(useSyncSettings.getState().contacts).toBe(false);
  });

  it('forgets the note about a missing On My iPhone account when the person tries again', async () => {
    registerFeature(fake('calendar'));
    useExchangeState.setState({ noLocalSource: true });
    await renderScreen();
    expect(screen.getByTestId('no-local-source-note')).toBeTruthy();
    await fireEvent.press(screen.getByRole('switch', { name: 'Calendar sync' }));
    await fireEvent.press(within(screen.getByTestId('calendar-consent')).getByRole('button', { name: 'Turn on' }));
    await waitFor(() => {
      expect(useSyncSettings.getState().calendar).toBe(true);
    });
    expect(useExchangeState.getState().noLocalSource).toBe(false);
    expect(screen.queryByTestId('no-local-source-note')).toBeNull();
  });

  it('keeps it off and offers Settings when the permission is refused', async () => {
    registerFeature(fake('contacts', false));
    await renderScreen();
    await fireEvent.press(screen.getByRole('switch', { name: 'Contacts sync' }));
    await fireEvent.press(within(screen.getByTestId('contacts-consent')).getByRole('button', { name: 'Turn on' }));
    await waitFor(() => {
      expect(screen.getByText(/does not have permission to read and change your contacts/)).toBeTruthy();
    });
    expect(useSyncSettings.getState().contacts).toBe(false);
    expect(mockRequestSync).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Open Settings' }));
    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it('says so when the feature is not available in this build', async () => {
    await renderScreen();
    await fireEvent.press(screen.getByRole('switch', { name: 'Calendar sync' }));
    await fireEvent.press(within(screen.getByTestId('calendar-consent')).getByRole('button', { name: 'Turn on' }));
    await waitFor(() => {
      expect(useToastStore.getState().current?.message).toMatch(/not available in this version/);
    });
    expect(useSyncSettings.getState().calendar).toBe(false);
  });
});

describe('turning a feature off', () => {
  it('asks, then clears the phone and turns the flag off', async () => {
    const calendar = fake('calendar');
    registerFeature(calendar);
    useSyncSettings.setState({ calendar: true });
    await renderScreen();
    await fireEvent.press(screen.getByRole('switch', { name: 'Calendar sync' }));
    expect(screen.getByText('Remove Astral Mail calendars from this phone?')).toBeTruthy();
    expect(screen.getByText(/The mailbox is not changed/)).toBeTruthy();
    expect(calendar.clear).not.toHaveBeenCalled();
    expect(useSyncSettings.getState().calendar).toBe(true);

    await fireEvent.press(within(screen.getByTestId('calendar-disable')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => {
      expect(calendar.clear).toHaveBeenCalledTimes(1);
    });
    expect(mockStopSync).toHaveBeenCalledTimes(1);
    expect(mockStopSync.mock.invocationCallOrder[0]).toBeLessThan(calendar.clear.mock.invocationCallOrder[0] ?? 0);
    expect(useSyncSettings.getState().calendar).toBe(false);
    await waitFor(() => {
      expect(screen.queryByText('Remove Astral Mail calendars from this phone?')).toBeNull();
    });
  });

  it('keeps the switch off and shows an error when the phone could not be cleaned', async () => {
    const contacts = fake('contacts');
    contacts.clear.mockRejectedValue(new Error('The phone said no.'));
    registerFeature(contacts);
    useSyncSettings.setState({ contacts: true });
    await renderScreen();
    await fireEvent.press(screen.getByRole('switch', { name: 'Contacts sync' }));
    await fireEvent.press(within(screen.getByTestId('contacts-disable')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => {
      expect(useToastStore.getState().current?.tone).toBe('error');
    });
    expect(useToastStore.getState().current?.message).toContain('could not be fully removed');
    expect(useSyncSettings.getState().contacts).toBe(false);
  });
});

describe('status', () => {
  it('shows nothing under a switch that is off', async () => {
    await renderScreen();
    expect(screen.queryByTestId('calendar-status')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sync now' })).toBeNull();
  });

  it('words the last report and syncs on demand', async () => {
    useSyncSettings.setState({
      calendar: true,
      lastReports: {
        calendar: report('calendar', {
          finishedAt: Date.now() - 5 * 60_000 - 1_000,
          counts: { ...blankReport('calendar', 'manual', 0).counts, createdNative: 12, createdRemote: 3 },
          conflicts: 2,
          guarded: 40,
        }),
      },
    });
    await renderScreen();
    const status = within(screen.getByTestId('calendar-status'));
    expect(status.getByText('Synced 5 minutes ago')).toBeTruthy();
    expect(status.getByText('12 events copied to the phone, 3 to the server.')).toBeTruthy();
    expect(status.getByText('2 items were changed on both sides; the server version was kept.')).toBeTruthy();
    expect(
      status.getByText('Deleting 40 events on the phone was not copied to the server. They were restored.'),
    ).toBeTruthy();

    await fireEvent.press(status.getByRole('button', { name: 'Sync now' }));
    expect(mockRequestSync).toHaveBeenCalledWith('manual', ['calendar']);
  });

  it('shows a run in progress and cannot be pressed again', async () => {
    mockRunning = true;
    useSyncSettings.setState({ contacts: true });
    await renderScreen();
    const status = within(screen.getByTestId('contacts-status'));
    expect(status.getByText('Syncing now')).toBeTruthy();
    expect(status.getByRole('button', { name: 'Sync now' }).props.accessibilityState).toMatchObject({
      busy: true,
      disabled: true,
    });
  });

  it('keeps Sync now busy until the requested run is done', async () => {
    const { promise, resolve } = Promise.withResolvers<undefined>();
    mockRequestSync.mockReturnValueOnce(promise);
    useSyncSettings.setState({ calendar: true });
    await renderScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Sync now' }));
    expect(screen.getByRole('button', { name: 'Sync now' }).props.accessibilityState).toMatchObject({ busy: true });
    await act(async () => {
      resolve(undefined);
      await promise;
    });
    expect(screen.getByRole('button', { name: 'Sync now' }).props.accessibilityState).toMatchObject({ busy: false });
  });

  it('says when the run stopped because the sign-in is no longer accepted', async () => {
    useSyncSettings.setState({
      calendar: true,
      lastReports: { calendar: report('calendar', { ok: false, fatal: 'session' }) },
    });
    await renderScreen();
    expect(screen.getByText(/Open the app and sign in again/)).toBeTruthy();
  });

  it('lists the first three errors and counts the rest', async () => {
    useSyncSettings.setState({
      contacts: true,
      lastReports: {
        contacts: report('contacts', {
          ok: false,
          errors: ['Ann', 'Bo', 'Cy', 'Di', 'Ed'].map((name) => ({ message: `${name} could not be saved` })),
        }),
      },
    });
    await renderScreen();
    expect(screen.getByText('Cy could not be saved.')).toBeTruthy();
    expect(screen.queryByText('Di could not be saved.')).toBeNull();
    expect(screen.getByText('and 2 more')).toBeTruthy();
  });
});

describe('instant updates', () => {
  it('cannot be turned on while no feature is on', async () => {
    await renderScreen();
    const control = screen.getByRole('switch', { name: 'Instant updates' });
    expect(control.props.accessibilityState).toMatchObject({ checked: false, disabled: true });
    expect(screen.getByText('Turn on calendar or contacts above to use instant updates.')).toBeTruthy();
  });

  it('shows the real state from the server in words', async () => {
    useSyncSettings.setState({ calendar: true });
    await renderScreen();
    await waitFor(() => {
      expect(screen.getByText('Instant updates are off')).toBeTruthy();
    });
    expect(screen.getByText(/The server only sends a hint that something changed/)).toBeTruthy();
    expect(screen.getByText(/No message, event or contact text passes through Apple or Google/)).toBeTruthy();
  });

  it('shows it as on when the phone is registered and the server can reach it', async () => {
    useSyncSettings.setState({ calendar: true, realtime: true, deviceId: 'd1' });
    await renderScreen();
    await waitFor(() => {
      expect(screen.getByText('Instant updates are on')).toBeTruthy();
    });
    expect(screen.getByRole('switch', { name: 'Instant updates' }).props.accessibilityState).toMatchObject({
      checked: true,
      disabled: false,
    });
  });

  it('says when the server cannot be asked', async () => {
    mockRequest.mockRejectedValue(new Error('offline'));
    useSyncSettings.setState({ calendar: true });
    await renderScreen();
    await waitFor(() => {
      expect(screen.getByText('The server could not be reached')).toBeTruthy();
    });
  });

  it('turns on without a warning when the phone registered', async () => {
    mockEnable.mockResolvedValue({ state: 'registered', deviceId: 'd1' });
    useSyncSettings.setState({ contacts: true });
    await renderScreen();
    await fireEvent.press(screen.getByRole('switch', { name: 'Instant updates' }));
    await waitFor(() => {
      expect(mockEnable).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByTestId('realtime-notice')).toBeNull();
  });

  it('offers Settings when notifications are refused', async () => {
    mockEnable.mockResolvedValue({ state: 'no-token', deviceId: 'd1', reason: 'permission' });
    useSyncSettings.setState({ calendar: true });
    await renderScreen();
    await fireEvent.press(screen.getByRole('switch', { name: 'Instant updates' }));
    const notice = await screen.findByTestId('realtime-notice');
    expect(within(notice).getByText(/Notifications are turned off for Astral Mail/)).toBeTruthy();
    await fireEvent.press(within(notice).getByRole('button', { name: 'Open Settings' }));
    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ state: 'no-token', deviceId: 'd1', reason: 'unavailable' }, /Simulators and builds without push credentials/],
    [{ state: 'no-registry' }, /does not keep a list of phones/],
    [{ state: 'limit' }, /most phones the server allows/],
    [{ state: 'offline' }, /You are offline/],
    [{ state: 'error', message: 'The server said no' }, /The server said no\./],
  ])('words %j', async (result, text) => {
    mockEnable.mockResolvedValue(result);
    useSyncSettings.setState({ calendar: true });
    await renderScreen();
    await fireEvent.press(screen.getByRole('switch', { name: 'Instant updates' }));
    const notice = await screen.findByTestId('realtime-notice');
    expect(within(notice).getByText(text)).toBeTruthy();
    expect(within(notice).queryByRole('button', { name: 'Open Settings' })).toBeNull();
  });

  it('turns off through the host', async () => {
    useSyncSettings.setState({ calendar: true, realtime: true, deviceId: 'd1' });
    await renderScreen();
    await fireEvent.press(screen.getByRole('switch', { name: 'Instant updates' }));
    await waitFor(() => {
      expect(mockDisable).toHaveBeenCalledTimes(1);
    });
    expect(mockEnable).not.toHaveBeenCalled();
  });
});

describe('the rest of the page', () => {
  it('states what to expect and leads to the native accounts', async () => {
    await renderScreen();
    expect(screen.getByText(/the server version wins/)).toBeTruthy();
    expect(screen.getByText(/Repeating events appear as separate events on the phone/)).toBeTruthy();
    expect(screen.getByText(/Contact photos and notes are not copied/)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: /Add to Calendar and Contacts apps natively/ }));
    expect(router.push).toHaveBeenCalledWith('/settings/native-accounts');
  });
});
