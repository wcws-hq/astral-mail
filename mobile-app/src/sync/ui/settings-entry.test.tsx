import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import { Platform } from 'react-native';
import SettingsHome from '@/app/(app)/settings/index';
import { useSession } from '@/auth/session-store';
import { DEFAULT_EXCHANGE_STATE, useExchangeState } from '../exchange/state';
import { DEFAULT_SYNC_SETTINGS, useSyncSettings } from '../settings';

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual<{ default: object }>('react-native-safe-area-context/jest/mock').default,
);
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
}));
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn(() => Promise.resolve({ type: 'opened' })) }));
jest.mock('@/mail/queries', () => ({
  useFolders: () => ({ quota: null, accounts: [] }),
  useSogoPreferences: () => ({ data: { defaults: { SOGoTimeZone: 'UTC' }, settings: {} } }),
}));

function renderHome() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SettingsHome />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  jest.restoreAllMocks();
});

beforeEach(() => {
  jest.clearAllMocks();
  useSyncSettings.setState({ ...DEFAULT_SYNC_SETTINGS });
  useExchangeState.setState({ ...DEFAULT_EXCHANGE_STATE });
  useSession.setState({
    session: { username: 'dana@example.com', displayName: 'Dana', mailcowUiUrl: '' } as never,
    status: 'signed-in',
  });
});

describe('Settings home sync rows', () => {
  it('opens the Calendar and contacts page and says it is off', async () => {
    await renderHome();
    const row = screen.getByRole('button', { name: 'Calendar and contacts. Off' });
    await fireEvent.press(row);
    expect(router.push).toHaveBeenCalledWith('/settings/sync');
  });

  it.each([
    [{ calendar: true, contacts: false }, 'Calendar synced'],
    [{ calendar: false, contacts: true }, 'Contacts synced'],
    [{ calendar: true, contacts: true }, 'Calendar and contacts synced'],
  ])('says what is on for %j', async (settings, words) => {
    useSyncSettings.setState(settings);
    await renderHome();
    expect(screen.getByText(words)).toBeTruthy();
  });

  it.each([
    [false, 'Sync with the Calendar and Contacts apps: finish in Settings'],
    [true, 'Sync with the Calendar and Contacts apps: set up'],
  ])('says where the Exchange account stands (done: %s)', async (done, words) => {
    useExchangeState.setState({ started: { passwordId: 8, name: 'astral-mail phone sync', startedAt: 1, done } });
    await renderHome();
    expect(screen.getByText(words)).toBeTruthy();
  });

  it('ignores an Exchange account that was set up on iPhone when this is Android', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    useExchangeState.setState({ started: { passwordId: 8, name: 'astral-mail phone sync', startedAt: 1, done: true } });
    await renderHome();
    expect(screen.getByRole('button', { name: 'Calendar and contacts. Off' })).toBeTruthy();
  });

  it('keeps the mail notifications row honest and without a destination', async () => {
    await renderHome();
    expect(screen.getByText('Mail notifications')).toBeTruthy();
    expect(screen.getByText(/Mail alerts are not set up yet in this release/)).toBeTruthy();
    expect(screen.queryByText('Notifications are not set up yet')).toBeNull();
    expect(screen.queryByRole('button', { name: /Mail notifications/ })).toBeNull();
  });
});
