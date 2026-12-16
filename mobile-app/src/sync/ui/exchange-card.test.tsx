import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { Linking, Platform } from 'react-native';
import SyncSettings from '@/app/(app)/settings/sync';
import { ApiError, NetworkError } from '@/core/errors';
import { kv } from '@/core/kv';
import { useToastStore } from '@/ui';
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
  getApi: () => ({ request: mockRequest, url: (path: string) => `https://mail.example.com${path}` }),
}));
jest.mock('../runner', () => ({
  requestSync: () => Promise.resolve(),
  stopSync: () => Promise.resolve(),
  useSyncStatus: () => ({ running: false, lastReports: {} }),
}));
jest.mock('../host', () => ({ enableRealtime: jest.fn(), disableRealtime: jest.fn() }));

const BASE = '/api/mobile/exchange-profile';
const NAME = 'astral-mail phone sync 2026-11-16';
const PROFILE = {
  path: `${BASE}/tok/astral-mail.mobileconfig`,
  expiresInSeconds: 120,
  password: { id: 8, name: NAME },
};
const MOBILE_STATUS = {
  registry: true,
  maxDevices: 10,
  devices: 1,
  push: { state: 'ready', ios: 'ready', android: 'ready' },
  watch: null,
  serverTime: 1,
};

let existing: { id: number; name: string }[];
let max: number;
let statusFailure: Error | undefined;
let createFailure: Error | undefined;
let revokeFailure: Error | undefined;
let openURL: jest.SpyInstance;

function route(path: string, options?: { method?: string }): Promise<unknown> {
  const method = options?.method ?? 'GET';
  if (!path.startsWith(BASE)) return Promise.resolve(MOBILE_STATUS);
  if (method === 'GET') {
    if (statusFailure) return Promise.reject(statusFailure);
    return Promise.resolve({ available: true, host: 'mail.example.com', ssl: true, passwords: existing, max });
  }
  if (method === 'POST') return createFailure ? Promise.reject(createFailure) : Promise.resolve(PROFILE);
  return revokeFailure ? Promise.reject(revokeFailure) : Promise.resolve(null);
}

type Call = [string, { method?: string } | undefined];

const calls = (method: string): Call[] =>
  (mockRequest.mock.calls as Call[]).filter(([path, options]) => {
    return path.startsWith(BASE) && (options?.method ?? 'GET') === method;
  });

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  return render(
    <QueryClientProvider client={client}>
      <SyncSettings />
    </QueryClientProvider>,
  );
}

const ready = async (): Promise<void> => {
  await waitFor(() => {
    expect(screen.getByText(/The account uses the Exchange address mail\.example\.com/)).toBeTruthy();
  });
};

async function launch(): Promise<void> {
  await renderPage();
  await ready();
  await fireEvent.press(screen.getByRole('button', { name: 'Set up' }));
  await fireEvent.press(within(screen.getByTestId('exchange-steps')).getByRole('button', { name: 'Continue' }));
  await waitFor(() => {
    expect(screen.getByTestId('exchange-waiting')).toBeTruthy();
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  existing = [];
  max = 5;
  statusFailure = undefined;
  createFailure = undefined;
  revokeFailure = undefined;
  kv.clearAll();
  mockRequest.mockReset();
  mockRequest.mockImplementation(route);
  useSyncSettings.setState({ ...DEFAULT_SYNC_SETTINGS });
  useExchangeState.setState({ ...DEFAULT_EXCHANGE_STATE });
  useToastStore.setState({ current: null });
  openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('the Exchange card', () => {
  it('comes first, says what is created before anything is, and has one button', async () => {
    await renderPage();
    await ready();
    expect(screen.getByText('Sync with the Calendar and Contacts apps')).toBeTruthy();
    expect(screen.getByText(/Mail stays off/)).toBeTruthy();
    expect(screen.getByText(/push when the mail server has it/)).toBeTruthy();
    expect(screen.getByText(/limited to Exchange\. It is shown nowhere/)).toBeTruthy();
    expect(screen.getByText(/remove it at any time here/)).toBeTruthy();
    expect(screen.getByText('Copy without an account (advanced)')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Set up' })).toHaveLength(1);
    expect(calls('POST')).toHaveLength(0);
  });

  it('shows the two iOS steps first and creates nothing when the person cancels', async () => {
    await renderPage();
    await ready();
    await fireEvent.press(screen.getByRole('button', { name: 'Set up' }));
    const steps = within(screen.getByTestId('exchange-steps'));
    expect(steps.getByText(/1\. Safari asks to allow a configuration profile: tap Allow\./)).toBeTruthy();
    expect(steps.getByText(/2\. Open Settings, tap Profile Downloaded near the top, then Install/)).toBeTruthy();
    expect(steps.getByText(/Not Signed: that is expected/)).toBeTruthy();
    expect(steps.getByText(/Mail is already switched off for this account/)).toBeTruthy();
    await fireEvent.press(steps.getByRole('button', { name: 'Cancel' }));
    expect(calls('POST')).toHaveLength(0);
    expect(openURL).not.toHaveBeenCalled();
  });

  it('creates the profile, opens its address in Safari itself and waits', async () => {
    await launch();
    expect(calls('POST')).toHaveLength(1);
    expect(openURL).toHaveBeenCalledWith(`https://mail.example.com${PROFILE.path}`);
    expect(screen.getByText('Waiting for you to finish in Settings')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Set up' })).toBeNull();
    expect(kv.getJson('sync.exchange.v1', null)).toMatchObject({
      started: { passwordId: 8, name: NAME, done: false },
    });
  });

  it('moves to the set up state when the person says Done', async () => {
    await launch();
    await fireEvent.press(screen.getByRole('button', { name: 'Done' }));
    expect(screen.getByText('Set up on this iPhone')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
    expect(useExchangeState.getState().started?.done).toBe(true);
  });

  it('revokes a password that was made when Safari could not be opened', async () => {
    openURL.mockRejectedValue(new Error('no'));
    await renderPage();
    await ready();
    await fireEvent.press(screen.getByRole('button', { name: 'Set up' }));
    await fireEvent.press(within(screen.getByTestId('exchange-steps')).getByRole('button', { name: 'Continue' }));
    await waitFor(() => {
      expect(screen.getByTestId('exchange-notice')).toBeTruthy();
    });
    expect(screen.getByText(/Safari could not be opened, so nothing was set up/)).toBeTruthy();
    expect(calls('DELETE')[0]?.[0]).toBe(`${BASE}/8`);
    expect(useExchangeState.getState().started).toBeNull();
    expect(screen.getByRole('button', { name: 'Set up' })).toBeTruthy();
  });

  it('explains the removal, revokes the password and forgets the profile', async () => {
    await launch();
    await fireEvent.press(screen.getByRole('button', { name: 'Remove' }));
    const dialog = within(screen.getByTestId('exchange-remove-dialog'));
    expect(dialog.getByText(/stops working even before the profile is removed/)).toBeTruthy();
    expect(
      dialog.getByText(
        /Settings, General, VPN and Device Management, Astral Mail calendar and contacts, Remove Profile/,
      ),
    ).toBeTruthy();
    expect(dialog.getByText(/equivalent place/)).toBeTruthy();
    expect(calls('DELETE')).toHaveLength(0);

    await fireEvent.press(dialog.getByRole('button', { name: 'Remove' }));
    await waitFor(() => {
      expect(useExchangeState.getState().started).toBeNull();
    });
    expect(calls('DELETE')[0]?.[0]).toBe(`${BASE}/8`);
    expect(useToastStore.getState().current?.message).toMatch(/Remove the profile in Settings too/);
    expect(kv.get('sync.exchange.v1')).not.toContain('"passwordId"');
  });

  it('keeps the account and says so plainly when the password could not be revoked', async () => {
    await launch();
    revokeFailure = new NetworkError();
    await fireEvent.press(screen.getByRole('button', { name: 'Remove' }));
    await fireEvent.press(within(screen.getByTestId('exchange-remove-dialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => {
      expect(screen.getByTestId('exchange-notice')).toBeTruthy();
    });
    expect(screen.getByText(/The server could not be reached/)).toBeTruthy();
    expect(useExchangeState.getState().started?.passwordId).toBe(8);
    expect(useToastStore.getState().current?.tone).not.toBe('error');
  });

  it('forgets the profile when the server says that password is already gone', async () => {
    await launch();
    revokeFailure = new ApiError(404, 'not_found', 'Not found.');
    await fireEvent.press(screen.getByRole('button', { name: 'Remove' }));
    await fireEvent.press(within(screen.getByTestId('exchange-remove-dialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => {
      expect(useExchangeState.getState().started).toBeNull();
    });
  });
});

describe('what the server says', () => {
  it('lists earlier phone sync passwords, each with its own Revoke', async () => {
    existing = [
      { id: 3, name: 'astral-mail phone sync 2026-10-01' },
      { id: 4, name: 'astral-mail phone sync 2026-10-02 ab' },
    ];
    await renderPage();
    await waitFor(() => {
      expect(screen.getByTestId('exchange-others')).toBeTruthy();
    });
    expect(screen.getByText('Sync passwords of this mailbox')).toBeTruthy();
    expect(screen.getByText('astral-mail phone sync 2026-10-01')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('exchange-revoke-4'));
    const dialog = within(screen.getByTestId('exchange-revoke-dialog'));
    expect(dialog.getByText('astral-mail phone sync 2026-10-02 ab')).toBeTruthy();
    expect(calls('DELETE')).toHaveLength(0);
    await fireEvent.press(dialog.getByRole('button', { name: 'Revoke' }));
    await waitFor(() => {
      expect(calls('DELETE')[0]?.[0]).toBe(`${BASE}/4`);
    });
    expect(useToastStore.getState().current?.message).toBe('Sync password revoked.');
  });

  it('does not list the password of the profile it started a second time', async () => {
    existing = [{ id: 8, name: NAME }];
    useExchangeState.setState({ started: { passwordId: 8, name: NAME, startedAt: 1, done: true } });
    await renderPage();
    await waitFor(() => {
      expect(screen.getByTestId('exchange-done')).toBeTruthy();
    });
    expect(screen.queryByTestId('exchange-others')).toBeNull();
  });

  it('stops offering Set up at the limit and says what to do', async () => {
    existing = [1, 2, 3].map((id) => ({ id, name: `astral-mail phone sync ${String(id)}` }));
    max = 3;
    await renderPage();
    await waitFor(() => {
      expect(screen.getByTestId('exchange-full')).toBeTruthy();
    });
    expect(screen.getByText(/already has 3 phone sync passwords/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Set up' }).props.accessibilityState).toMatchObject({ disabled: true });
  });

  it('says calmly that this server has no such feature, without a button', async () => {
    statusFailure = new ApiError(404, 'not_found', 'Not found.');
    await renderPage();
    await waitFor(() => {
      expect(screen.getByText('This mail server does not offer phone sync accounts yet.')).toBeTruthy();
    });
    expect(screen.queryByRole('button', { name: 'Set up' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('offers to try again when the server could not be reached', async () => {
    statusFailure = new NetworkError();
    await renderPage();
    await waitFor(() => {
      expect(screen.getByTestId('exchange-unavailable')).toBeTruthy();
    });
    expect(screen.getByText(/The server could not be reached/)).toBeTruthy();
    statusFailure = undefined;
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await ready();
    expect(screen.getByRole('button', { name: 'Set up' })).toBeTruthy();
  });

  it('puts a refused creation in plain words and creates nothing', async () => {
    createFailure = new ApiError(409, 'exchange_limit', 'x');
    await renderPage();
    await ready();
    await fireEvent.press(screen.getByRole('button', { name: 'Set up' }));
    await fireEvent.press(within(screen.getByTestId('exchange-steps')).getByRole('button', { name: 'Continue' }));
    await waitFor(() => {
      expect(screen.getByTestId('exchange-notice')).toBeTruthy();
    });
    expect(screen.getByText(/as many phone sync accounts as it is allowed/)).toBeTruthy();
    expect(openURL).not.toHaveBeenCalled();
    expect(useExchangeState.getState().started).toBeNull();
  });
});

describe('the copy switches below the card', () => {
  it('shows the calm note, not an error, when the phone has no On My iPhone account', async () => {
    useExchangeState.setState({ noLocalSource: true });
    await renderPage();
    expect(
      screen.getByText(
        'This phone has no On My iPhone account, so Astral Mail cannot copy into it. Use Sync with the Calendar and Contacts apps above.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Sync stopped/)).toBeNull();
  });

  it('warns once that events can appear twice, and not again after Got it', async () => {
    useExchangeState.setState({ started: { passwordId: 8, name: NAME, startedAt: 1, done: false } });
    useSyncSettings.setState({ calendar: true });
    await renderPage();
    expect(screen.getByText(/they can appear twice/)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Got it' }));
    expect(screen.queryByText(/they can appear twice/)).toBeNull();
    expect(useExchangeState.getState().duplicateNoticeSeen).toBe(true);
  });

  it('does not warn when only one of the two is in use', async () => {
    useExchangeState.setState({ started: { passwordId: 8, name: NAME, startedAt: 1, done: false } });
    await renderPage();
    expect(screen.queryByText(/they can appear twice/)).toBeNull();
    useExchangeState.setState({ started: null });
    useSyncSettings.setState({ calendar: true });
    await renderPage();
    expect(screen.queryByText(/they can appear twice/)).toBeNull();
  });
});

describe('Android', () => {
  beforeEach(() => {
    jest.replaceProperty(Platform, 'OS', 'android');
  });

  it('has no Exchange card, asks the server nothing about it and says what is supported', async () => {
    await renderPage();
    expect(screen.queryByText('Sync with the Calendar and Contacts apps')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Set up' })).toBeNull();
    expect(calls('GET')).toHaveLength(0);
    expect(screen.getByTestId('android-accounts')).toBeTruthy();
    expect(screen.getByText(/does not add accounts on Android/)).toBeTruthy();
    expect(screen.getByText(/Passwords and accounts, Add account, Exchange/)).toBeTruthy();
    expect(screen.getByText(/DAVx5/)).toBeTruthy();
    expect(screen.getByText('On this phone')).toBeTruthy();
    expect(screen.queryByText(/On My iPhone/)).toBeNull();
  });
});
