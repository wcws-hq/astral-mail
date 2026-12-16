import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import MakeEasierScreen from '@/app/(app)/make-easier';
import SecuritySettings from '@/app/(app)/settings/security';
import { useSession } from '@/auth/session-store';

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual<{ default: object }>('react-native-safe-area-context/jest/mock').default,
);
const mockBack = jest.fn();
jest.mock('expo-router', () => ({
  router: {
    back: () => {
      mockBack();
    },
    canGoBack: () => true,
    push: jest.fn(),
  },
}));

const mockEnable = jest.fn();
const mockMeta: { current: { deviceId: string; expiresAt: number } | null } = { current: null };
const mockForget = jest.fn(() => Promise.resolve());
jest.mock('@/auth/resume', () => ({
  RESUME_ENDED_MESSAGE: 'This phone was signed out. Sign in again.',
  loadResumeMeta: () => mockMeta.current,
  resumeSession: jest.fn(),
  clearResume: () => Promise.resolve(),
  enableStaySignedIn: () => mockEnable() as unknown,
  forgetThisPhone: () => mockForget(),
}));
const mockStatus = jest.fn();
jest.mock('@/sync/devices-api', () => ({ getMobileStatus: () => mockStatus() as unknown }));
jest.mock('@/auth/vault', () => ({
  secureStoreVault: { isSupported: () => Promise.resolve(false), wipe: () => Promise.resolve() },
}));
jest.mock('@/auth/passkey-flow', () => ({
  enrollPasskeyWithCode: jest.fn(),
  listPasskeys: jest.fn(() => Promise.resolve({ passkeys: [], max: 10 })),
  removePasskey: jest.fn(),
}));
jest.mock('@/auth/passkey-availability', () => ({
  passkeyAvailability: () => ({ usable: false, reason: 'Needs a newer phone.' }),
}));
jest.mock('@/auth/transient-secret', () => ({
  peekSecret: () => ({ username: 'demo@example.test', password: 'pw' }),
  clearSecret: jest.fn(),
  holdSecret: jest.fn(),
}));

const session = {
  username: 'demo@example.test',
  displayName: 'Demo',
  csrfToken: '',
  mailcowUiUrl: '',
  maxUploadBytes: 0,
  scheduledSend: false,
  scheduleMaxHours: 0,
  passkeys: true,
};

const withClient = (element: ReactElement): ReactElement => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {element}
  </QueryClientProvider>
);

beforeEach(() => {
  jest.clearAllMocks();
  mockMeta.current = null;
  mockStatus.mockResolvedValue({ registry: true });
  useSession.setState({
    session,
    serverUrl: 'https://mail.example.test',
    status: 'signed-in',
    resume: null,
    offerPending: true,
  });
});

describe('the sheet after signing in', () => {
  it('is on by default, in plain words, with the other options hidden under Advanced', async () => {
    await render(<MakeEasierScreen />);
    expect(screen.getByText('Stay signed in on this phone')).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Stay signed in on this phone' }).props.accessibilityState).toMatchObject(
      { checked: true },
    );
    expect(screen.getByText(/not need to sign in again for up to 30 days/)).toBeTruthy();
    expect(screen.getByText(/password is not stored on this phone/)).toBeTruthy();
    expect(screen.getByText(/Settings or in the Security centre/)).toBeTruthy();
    expect(screen.queryByText(/Save your password/)).toBeNull();
    await fireEvent.press(screen.getByTestId('advanced-toggle'));
    expect(screen.getByText(/Passkeys are not available here/)).toBeTruthy();
  });

  it('Continue turns it on, tells the person until when, and closes', async () => {
    mockEnable.mockResolvedValue({ kind: 'enabled', expiresAt: Date.UTC(2026, 11, 15) });
    await render(<MakeEasierScreen />);
    await fireEvent.press(screen.getByTestId('make-easier-done'));
    await waitFor(() => {
      expect(mockEnable).toHaveBeenCalledTimes(1);
      expect(mockBack).toHaveBeenCalled();
    });
    expect(useSession.getState().offerPending).toBe(false);
  });

  it('one tap turns it off and nothing is registered', async () => {
    await render(<MakeEasierScreen />);
    await fireEvent.press(screen.getByRole('switch', { name: 'Stay signed in on this phone' }));
    await fireEvent.press(screen.getByTestId('make-easier-done'));
    expect(mockEnable).not.toHaveBeenCalled();
    expect(mockBack).toHaveBeenCalled();
  });

  it('keeps the sheet open with a plain error when the server cannot be reached', async () => {
    mockEnable.mockResolvedValue({ kind: 'offline' });
    await render(<MakeEasierScreen />);
    await fireEvent.press(screen.getByTestId('make-easier-done'));
    await waitFor(() => {
      expect(screen.getByText(/could not be reached/)).toBeTruthy();
    });
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('does not offer it on a server without the phone registry', async () => {
    mockStatus.mockResolvedValue({ registry: false });
    await render(<MakeEasierScreen />);
    await waitFor(() => {
      expect(screen.getByText(/does not keep phones signed in/)).toBeTruthy();
    });
    expect(screen.queryByRole('switch', { name: 'Stay signed in on this phone' })).toBeNull();
  });
});

describe('Settings, Security', () => {
  it('shows when the phone stays signed in until and can forget it after a confirmation', async () => {
    mockMeta.current = { deviceId: 'dev-1', expiresAt: Date.UTC(2026, 11, 15, 12) };
    useSession.setState({ resume: mockMeta.current });
    await render(withClient(<SecuritySettings />));
    expect(screen.getByText(/Signed in until/)).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Stay signed in on this phone' }).props.accessibilityState).toMatchObject(
      { checked: true },
    );
    await fireEvent.press(screen.getByTestId('forget-phone'));
    expect(screen.getByText('Forget this phone?')).toBeTruthy();
    expect(mockForget).not.toHaveBeenCalled();
    await fireEvent.press(screen.getAllByRole('button', { name: 'Forget this phone' }).at(-1)!);
    await waitFor(() => {
      expect(mockForget).toHaveBeenCalledTimes(1);
    });
  });

  it('turning it on needs no password', async () => {
    mockEnable.mockResolvedValue({ kind: 'enabled', expiresAt: Date.UTC(2026, 11, 15) });
    await render(withClient(<SecuritySettings />));
    expect(screen.getByText('Off')).toBeTruthy();
    expect(screen.queryByTestId('forget-phone')).toBeNull();
    await fireEvent.press(screen.getByRole('switch', { name: 'Stay signed in on this phone' }));
    await waitFor(() => {
      expect(mockEnable).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByText('Enter your password')).toBeNull();
  });
});
