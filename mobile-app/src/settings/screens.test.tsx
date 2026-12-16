import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { useSession } from '@/auth/session-store';
import AppearanceScreen from '@/app/(app)/settings/appearance';
import ScheduledScreen from '@/app/(app)/scheduled';
import SettingsHome from '@/app/(app)/settings/index';
import { usePreferences, DEFAULT_PREFERENCES } from './preferences';

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual<{ default: object }>('react-native-safe-area-context/jest/mock').default,
);
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
}));
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn(() => Promise.resolve({ type: 'opened' })) }));
jest.mock('@/mail/queries', () => ({
  useFolders: () => ({ quota: { percent: 12, label: '120 MB of 1000 MB used' }, accounts: [] }),
  useSogoPreferences: () => ({ data: { defaults: { SOGoTimeZone: 'UTC' }, settings: {} } }),
}));

const mockRequest = jest.fn();
jest.mock('@/core/runtime', () => ({
  ...jest.requireActual<object>('@/core/runtime'),
  getApi: () => ({ request: mockRequest }),
}));

const session = {
  username: 'dana@example.com',
  displayName: 'Dana Reyes',
  csrfToken: '',
  mailcowUiUrl: 'https://mail.example.com/',
  maxUploadBytes: 0,
  scheduledSend: true,
  scheduleMaxHours: 168,
  passkeys: false,
};

function withClient(element: ReactElement): ReactElement {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  return <QueryClientProvider client={client}>{element}</QueryClientProvider>;
}

beforeEach(() => {
  mockRequest.mockReset();
  usePreferences.setState({ ...DEFAULT_PREFERENCES });
  useSession.setState({ session, serverUrl: 'https://mail.example.com', status: 'signed-in' });
});

describe('Settings home', () => {
  it('shows the account, the storage line and the honest notifications row', async () => {
    await render(<SettingsHome />);
    expect(screen.getByText('Dana Reyes')).toBeTruthy();
    expect(screen.getByText('dana@example.com')).toBeTruthy();
    expect(screen.getByText('120 MB of 1000 MB used')).toBeTruthy();
    expect(screen.getByText('Mail notifications')).toBeTruthy();
    expect(screen.getByText('mail.example.com')).toBeTruthy();
  });

  it('asks before signing out and signs out on confirm', async () => {
    const signOut = jest.fn(() => Promise.resolve());
    useSession.setState({ signOut });
    await render(<SettingsHome />);
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
    expect(screen.getByText('Sign out of Astral Mail?')).toBeTruthy();
    expect(signOut).not.toHaveBeenCalled();
    await fireEvent.press(within(screen.getByTestId('sign-out-dialog')).getByRole('button', { name: 'Sign out' }));
    await waitFor(() => {
      expect(signOut).toHaveBeenCalledTimes(1);
    });
  });

  it('changes the undo send delay', async () => {
    await render(<SettingsHome />);
    await fireEvent.press(screen.getByRole('radio', { name: '20 s' }));
    expect(usePreferences.getState().undoSendSeconds).toBe(20);
  });
});

describe('Appearance', () => {
  it('updates the preference from the control', async () => {
    await render(<AppearanceScreen />);
    await fireEvent.press(screen.getByRole('radio', { name: 'Light' }));
    expect(usePreferences.getState().appearance).toBe('light');
    await fireEvent.press(screen.getByRole('radio', { name: 'Dark' }));
    expect(usePreferences.getState().appearance).toBe('dark');
  });

  it('explains that text follows the phone', async () => {
    await render(<AppearanceScreen />);
    expect(screen.getByText(/Text follows the font size of your phone/)).toBeTruthy();
  });
});

describe('Scheduled', () => {
  it('lists the messages the server holds', async () => {
    mockRequest.mockResolvedValue({
      jobs: [
        {
          id: 'a1',
          status: 'pending',
          sendAt: new Date(Date.now() + 3 * 3_600_000).toISOString(),
          summary: { to: ['Bob <bob@x.test>'], subject: 'Quarterly numbers' },
        },
      ],
      credential: { configured: true, state: 'ok' },
      autoSetup: null,
    });
    await render(withClient(<ScheduledScreen />));
    expect(await screen.findByText('Quarterly numbers')).toBeTruthy();
    expect(screen.getByText('To: Bob')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Quarterly numbers.*Scheduled/ })).toBeTruthy();
    expect(mockRequest).toHaveBeenCalledWith('/api/scheduled');
  });

  it('says so when the server has scheduling turned off', async () => {
    useSession.setState({ session: { ...session, scheduledSend: false } });
    await render(withClient(<ScheduledScreen />));
    expect(screen.getByText('Scheduled sending is turned off')).toBeTruthy();
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('cancels a waiting message after confirming', async () => {
    mockRequest.mockImplementation((_path: string, options?: { method?: string }) => {
      if (options?.method === 'DELETE') return Promise.resolve(null);
      return Promise.resolve({
        jobs: [
          {
            id: 'a1',
            status: 'pending',
            sendAt: new Date(Date.now() + 3_600_000).toISOString(),
            summary: { to: ['bob@x.test'], subject: 'Hello' },
          },
        ],
        credential: { configured: true, state: 'ok' },
        autoSetup: null,
      });
    });
    await render(withClient(<ScheduledScreen />));
    await fireEvent.press(await screen.findByRole('button', { name: 'Cancel scheduled send' }));
    await fireEvent.press(within(screen.getByTestId('scheduled-dialog')).getByRole('button', { name: 'Cancel send' }));
    await waitFor(() => {
      expect(mockRequest).toHaveBeenCalledWith('/api/scheduled/a1', { method: 'DELETE' });
    });
  });
});
