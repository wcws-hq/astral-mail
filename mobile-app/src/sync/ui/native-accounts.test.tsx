import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import { Linking, Platform } from 'react-native';
import NativeAccountsSettings from '@/app/(app)/settings/native-accounts';
import { useSession } from '@/auth/session-store';
import { useToastStore } from '@/ui';

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual<{ default: object }>('react-native-safe-area-context/jest/mock').default,
);
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(() => Promise.resolve(true)) }));

interface FakeQuery {
  data: unknown;
  isError: boolean;
  isPending: boolean;
  fetchStatus: 'idle' | 'fetching' | 'paused';
  refetch: jest.Mock;
}

const idle = (data: unknown): FakeQuery => ({
  data,
  isError: false,
  isPending: false,
  fetchStatus: 'idle',
  refetch: jest.fn(),
});

let mockCalendars: FakeQuery;
let mockBooks: FakeQuery;
jest.mock('@/calendar/queries', () => ({ useCalendars: () => mockCalendars }));
jest.mock('@/contacts/queries', () => ({ useBooks: () => mockBooks }));

const HOME = 'https://mail.example.com/SOGo/dav/dana@example.com';
const SHARED = 'https://mail.example.com/SOGo/dav/ann@example.com/Calendar/team/';

const own = { name: 'Personal', urls: { calDavURL: `${HOME}/Calendar/personal/` } };
const shared = { name: 'Team', urls: { calDavURL: SHARED } };
const web = { name: 'Holidays', urls: { webCalendarURL: 'https://example.org/h.ics' } };
const work = { name: 'Work', urls: { cardDavURL: `${HOME}/Contacts/work/` } };

const setStringAsync = jest.mocked(Clipboard.setStringAsync);
let openSettings: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  useSession.setState({ session: { username: 'dana@example.com' } as never, status: 'signed-in' });
  useToastStore.setState({ current: null });
  mockCalendars = idle({ own: [own], subscriptions: [shared], web: [web] });
  mockBooks = idle([work]);
  openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('Native accounts', () => {
  it('explains the alternative and warns against doing both', async () => {
    await render(<NativeAccountsSettings />);
    expect(screen.getByText(/talk to the mail server directly through CalDAV and CardDAV/)).toBeTruthy();
    expect(screen.getByText(/installs an Exchange account for you, with push/)).toBeTruthy();
    expect(screen.getByText(/or items appear twice/)).toBeTruthy();
  });

  it('shows the values derived from the server addresses', async () => {
    await render(<NativeAccountsSettings />);
    expect(within(screen.getByTestId('value-Server')).getByText('mail.example.com')).toBeTruthy();
    expect(within(screen.getByTestId('value-User name')).getByText('dana@example.com')).toBeTruthy();
    expect(within(screen.getByTestId('value-CalDAV address')).getByText(`${HOME}/Calendar/`)).toBeTruthy();
    expect(within(screen.getByTestId('value-CardDAV address')).getByText(`${HOME}/Contacts/`)).toBeTruthy();
    expect(screen.getByText(/only an app password works/)).toBeTruthy();
    expect(screen.queryByTestId('value-Port')).toBeNull();
  });

  it('copies a value when its row is tapped, and says so', async () => {
    await render(<NativeAccountsSettings />);
    await fireEvent.press(screen.getByTestId('value-Server'));
    expect(setStringAsync).toHaveBeenCalledWith('mail.example.com');
    await waitFor(() => {
      expect(useToastStore.getState().current?.message).toBe('Server copied');
    });
  });

  it('copies with the explicit button too', async () => {
    await render(<NativeAccountsSettings />);
    await fireEvent.press(screen.getByRole('button', { name: 'Copy CalDAV address' }));
    expect(setStringAsync).toHaveBeenCalledWith(`${HOME}/Calendar/`);
    await fireEvent.press(screen.getByRole('button', { name: 'Copy User name' }));
    expect(setStringAsync).toHaveBeenLastCalledWith('dana@example.com');
  });

  it('says so when copying fails', async () => {
    setStringAsync.mockRejectedValueOnce(new Error('no'));
    await render(<NativeAccountsSettings />);
    await fireEvent.press(screen.getByRole('button', { name: 'Copy Server' }));
    await waitFor(() => {
      expect(useToastStore.getState().current?.tone).toBe('error');
    });
  });

  it('keeps the individual addresses folded until asked, shared ones included', async () => {
    await render(<NativeAccountsSettings />);
    expect(screen.queryByText(SHARED)).toBeNull();
    expect(screen.getByText('2 calendars, 1 address book')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('individual-toggle'));
    expect(screen.getByText(`${HOME}/Calendar/personal/`)).toBeTruthy();
    expect(screen.getByText(SHARED)).toBeTruthy();
    expect(screen.getByText(`${HOME}/Contacts/work/`)).toBeTruthy();
    expect(screen.queryByText('Holidays')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Copy Team calendar address' }));
    expect(setStringAsync).toHaveBeenCalledWith(SHARED);
    await fireEvent.press(screen.getByTestId('individual-toggle'));
    expect(screen.queryByText(SHARED)).toBeNull();
  });

  it('shows the iPhone steps and says where Settings opens', async () => {
    await render(<NativeAccountsSettings />);
    expect(screen.getByText(/Settings, Calendar, Accounts, Add Account, Other, Add CalDAV Account/)).toBeTruthy();
    expect(screen.getByText(/Settings, Contacts, Accounts, Add Account, Other, Add CardDAV Account/)).toBeTruthy();
    expect(screen.getByText(/equivalent place in your version of iOS/)).toBeTruthy();
    expect(screen.getByText(/Opens the page of Astral Mail in Settings/)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Open Settings' }));
    expect(openSettings).toHaveBeenCalledTimes(1);
  });

  it('shows the Android steps instead', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    await render(<NativeAccountsSettings />);
    expect(screen.getByText(/DAVx5/)).toBeTruthy();
    expect(screen.queryByText(/Add CalDAV Account/)).toBeNull();
    expect(screen.queryByText(/Exchange/)).toBeNull();
  });

  it('shows a port when the server address has one', async () => {
    mockCalendars = idle({
      own: [{ name: 'P', urls: { calDavURL: 'https://dav.example.net:8443/SOGo/dav/dana@example.com/Calendar/p/' } }],
      subscriptions: [],
      web: [],
    });
    mockBooks = idle([]);
    await render(<NativeAccountsSettings />);
    expect(within(screen.getByTestId('value-Port')).getByText('8443')).toBeTruthy();
    expect(within(screen.getByTestId('value-Server')).getByText('dav.example.net')).toBeTruthy();
  });

  it('says so, and never invents a host, when the server reports no addresses', async () => {
    mockCalendars = idle({ own: [{ name: 'P', urls: {} }], subscriptions: [], web: [web] });
    mockBooks = idle([{ name: 'B', urls: {} }]);
    await render(<NativeAccountsSettings />);
    expect(screen.getByText('No addresses to show')).toBeTruthy();
    expect(screen.queryByTestId('value-Server')).toBeNull();
    expect(screen.queryByTestId('value-CalDAV address')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(mockCalendars.refetch).toHaveBeenCalledTimes(1);
    expect(mockBooks.refetch).toHaveBeenCalledTimes(1);
  });

  it('says so when the addresses could not be loaded, and offers a retry', async () => {
    mockCalendars = { ...idle(undefined), isError: true };
    mockBooks = idle(undefined);
    await render(<NativeAccountsSettings />);
    expect(screen.getByText('The addresses could not be loaded')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(mockCalendars.refetch).toHaveBeenCalledTimes(1);
  });

  it('treats a query that waits for a connection as not loaded', async () => {
    mockCalendars = { ...idle(undefined), isPending: true, fetchStatus: 'paused' };
    mockBooks = { ...idle(undefined), isPending: true, fetchStatus: 'paused' };
    await render(<NativeAccountsSettings />);
    expect(screen.getByText('The addresses could not be loaded')).toBeTruthy();
  });

  it('says it is loading while the first answer is on its way', async () => {
    mockCalendars = { ...idle(undefined), isPending: true, fetchStatus: 'fetching' };
    mockBooks = { ...idle(undefined), isPending: true, fetchStatus: 'fetching' };
    await render(<NativeAccountsSettings />);
    expect(screen.getByText('Loading the addresses from the server.')).toBeTruthy();
    expect(screen.queryByText('No addresses to show')).toBeNull();
  });
});
