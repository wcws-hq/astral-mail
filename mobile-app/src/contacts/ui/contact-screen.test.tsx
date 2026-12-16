import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { Linking } from 'react-native';
import { requestSync } from '@/sync/runner';
import { useToastStore } from '@/ui';
import type { Book } from '../books';
import type { Entry } from '../api';
import type { ListMember } from '../lists';
import { ContactScreen } from './contact-screen';
import { book, sampleBooks, sampleCard, sampleList } from './fixtures';

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual<{ default: object }>('react-native-safe-area-context/jest/mock').default,
);
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) },
  useLocalSearchParams: () => mockParams,
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(() => Promise.resolve(true)) }));
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn(() => Promise.resolve({ type: 'opened' })) }));
jest.mock('@/sync/runner', () => ({ requestSync: jest.fn(() => Promise.resolve()) }));

let mockParams: Record<string, string> = {};
const mockBooks = { data: sampleBooks() as Book[] | undefined };
interface EntryState {
  data: Entry | undefined;
  isError: boolean;
  error: unknown;
  refetch: jest.Mock;
}
let mockEntry: EntryState = { data: undefined, isError: false, error: null, refetch: jest.fn() };
let mockMembers: {
  data: ListMember[] | undefined;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetch: jest.Mock;
} = {
  data: [],
  isLoading: false,
  isError: false,
  error: null,
  refetch: jest.fn(),
};
const mockDelete = { mutateAsync: jest.fn(() => Promise.resolve()), isPending: false };
jest.mock('@/contacts/queries', () => ({
  useBooks: () => mockBooks,
  useCard: () => mockEntry,
  useGroupMembers: () => mockMembers,
  useDeleteCards: () => mockDelete,
}));

function showCard(patch: Record<string, unknown> = {}): void {
  mockEntry = { data: { kind: 'card', card: sampleCard(patch) }, isError: false, error: null, refetch: jest.fn() };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = { book: 'personal', id: 'ada.vcf' };
  mockBooks.data = sampleBooks();
  mockDelete.mutateAsync.mockResolvedValue(undefined);
  useToastStore.setState({ current: null });
  jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  showCard();
});

describe('a contact', () => {
  it('shows who it is and everything known about them', async () => {
    await render(<ContactScreen />);
    expect(screen.getByTestId('contact-name').props.children).toBe('Ada Lovelace');
    expect(screen.getByText('Analytical Engines')).toBeTruthy();
    expect(screen.getByText('Mathematician')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Mobile number +1 555 0100' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Work number +1 555 0111' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Work email ada@engines.test' })).toBeTruthy();
    expect(screen.getByText('1 Babbage Way')).toBeTruthy();
    expect(screen.getByText('N1 9GU London')).toBeTruthy();
    expect(screen.getByText('https://engines.test/ada')).toBeTruthy();
    expect(screen.getByTestId('birthday').props.children).toBe('December 10, 1815');
    expect(screen.getByText('First programmer.')).toBeTruthy();
    expect(screen.getByText('Friends')).toBeTruthy();
    expect(screen.getByTestId('detail-book').props.children).toBe('Address book: Personal Address Book');
  });

  it('leaves out sections that have nothing in them', async () => {
    showCard({ title: '', phones: [], urls: [], addresses: [], birthday: '', notes: [], categories: [] });
    await render(<ContactScreen />);
    expect(screen.queryByText('Phone')).toBeNull();
    expect(screen.queryByText('Web')).toBeNull();
    expect(screen.queryByText('Address')).toBeNull();
    expect(screen.queryByText('Birthday')).toBeNull();
    expect(screen.queryByText('Notes')).toBeNull();
    expect(screen.queryByText('Categories')).toBeNull();
    expect(screen.getByRole('header', { name: 'Email' })).toBeTruthy();
    expect(screen.queryByText('Mathematician')).toBeNull();
  });

  it('says so when nothing but a name is saved', async () => {
    showCard({
      org: '',
      title: '',
      phones: [],
      emails: [],
      urls: [],
      addresses: [],
      birthday: '',
      notes: [],
      categories: [],
    });
    await render(<ContactScreen />);
    expect(screen.getByTestId('detail-bare')).toBeTruthy();
  });

  it('shows a web address that is not safe as text, not as a link', async () => {
    await render(<ContactScreen />);
    expect(screen.getByText('javascript:alert(1)')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /javascript/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Work web address https://engines.test/ada' })).toBeTruthy();
  });

  it('shows the loading state, then an error with Try again', async () => {
    mockEntry = { data: undefined, isError: false, error: null, refetch: jest.fn() };
    await render(<ContactScreen />);
    expect(screen.getByLabelText('Loading contact')).toBeTruthy();
    await screen.unmount();
    mockEntry = { data: undefined, isError: true, error: new Error('x'), refetch: jest.fn() };
    await render(<ContactScreen />);
    expect(screen.getByText('Could not open this contact')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(mockEntry.refetch).toHaveBeenCalled();
  });
});

describe('call, message and email', () => {
  it('asks which number to call when there are several, then dials it', async () => {
    await render(<ContactScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Call' }));
    expect(Linking.openURL).not.toHaveBeenCalled();
    expect(screen.getByTestId('action-sheet')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('option-phone-1'));
    expect(Linking.openURL).toHaveBeenCalledWith('tel:+15550111');
  });

  it('texts the only mobile number at once', async () => {
    await render(<ContactScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Message' }));
    expect(Linking.openURL).toHaveBeenCalledWith('sms:+15550100');
  });

  it('asks which address to write to, then opens the composer', async () => {
    await render(<ContactScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Email' }));
    await fireEvent.press(screen.getByTestId('option-email-1'));
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/compose',
      params: { mode: 'new', to: 'Ada Lovelace <ada@home.test>' },
    });
  });

  it('writes at once when there is one address', async () => {
    showCard({ emails: [{ type: 'work', value: 'ada@engines.test' }] });
    await render(<ContactScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Email' }));
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/compose',
      params: { mode: 'new', to: 'Ada Lovelace <ada@engines.test>' },
    });
  });

  it('dims and disables the buttons that have nothing to use', async () => {
    showCard({ phones: [], emails: [] });
    await render(<ContactScreen />);
    for (const kind of ['call', 'message', 'email']) {
      expect(screen.getByTestId(`action-${kind}`).props.accessibilityState.disabled).toBe(true);
    }
    await fireEvent.press(screen.getByTestId('action-call'));
    expect(Linking.openURL).not.toHaveBeenCalled();
  });

  it('tells the person when the device cannot place the call', async () => {
    jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('no'));
    showCard({ phones: [{ type: 'work', value: '555 0111' }] });
    await render(<ContactScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Call' }));
    await waitFor(() => {
      expect(useToastStore.getState().current?.message).toBe('This device cannot place calls.');
    });
  });
});

describe('the rows', () => {
  it('calls a number when it is tapped and copies it on a long press', async () => {
    await render(<ContactScreen />);
    const row = screen.getByRole('button', { name: 'Mobile number +1 555 0100' });
    await fireEvent.press(row);
    expect(Linking.openURL).toHaveBeenCalledWith('tel:+15550100');
    await fireEvent(row, 'longPress');
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith('+1 555 0100');
    await waitFor(() => {
      expect(useToastStore.getState().current?.message).toBe('Number copied');
    });
  });

  it('writes to an address and copies it on a long press', async () => {
    await render(<ContactScreen />);
    const row = screen.getByRole('button', { name: 'Home email ada@home.test' });
    await fireEvent.press(row);
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/compose',
      params: { mode: 'new', to: 'Ada Lovelace <ada@home.test>' },
    });
    await fireEvent(row, 'longPress');
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith('ada@home.test');
  });

  it('opens a postal address on the map', async () => {
    await render(<ContactScreen />);
    await fireEvent.press(screen.getByTestId('address-0'));
    expect(Linking.openURL).toHaveBeenCalledWith(expect.stringContaining('https://maps.apple.com/?q='));
  });

  it('opens a web address in the in-app browser', async () => {
    await render(<ContactScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Work web address https://engines.test/ada' }));
    expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith('https://engines.test/ada');
  });
});

describe('editing and deleting', () => {
  it('opens the editor', async () => {
    await render(<ContactScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Edit contact' }));
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/contact-edit',
      params: { book: 'personal', id: 'ada.vcf' },
    });
  });

  it('asks before deleting, then deletes, goes back, says so and asks the sync to follow', async () => {
    await render(<ContactScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'More actions' }));
    await fireEvent.press(screen.getByTestId('detail-delete'));
    expect(screen.getByText('Delete Ada Lovelace?')).toBeTruthy();
    expect(mockDelete.mutateAsync).not.toHaveBeenCalled();
    await fireEvent.press(within(screen.getByTestId('delete-dialog')).getByRole('button', { name: 'Delete contact' }));
    expect(mockDelete.mutateAsync).toHaveBeenCalledWith({ bookId: 'personal', ids: ['ada.vcf'] });
    await waitFor(() => {
      expect(router.back).toHaveBeenCalled();
    });
    expect(useToastStore.getState().current?.message).toBe('Contact deleted');
    expect(requestSync).toHaveBeenCalledWith('app-edit', ['contacts']);
  });

  it('stays when the delete fails, and says why', async () => {
    mockDelete.mutateAsync.mockRejectedValue(new Error('boom'));
    await render(<ContactScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'More actions' }));
    await fireEvent.press(screen.getByTestId('detail-delete'));
    await fireEvent.press(within(screen.getByTestId('delete-dialog')).getByRole('button', { name: 'Delete contact' }));
    expect(router.back).not.toHaveBeenCalled();
    expect(requestSync).not.toHaveBeenCalled();
    expect(useToastStore.getState().current?.tone).toBe('error');
  });

  it('hides edit and delete in a read-only address book', async () => {
    mockParams = { book: 'partners', id: 'ada.vcf' };
    await render(<ContactScreen />);
    expect(screen.queryByRole('button', { name: 'Edit contact' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
    expect(screen.getByTestId('detail-book').props.children).toBe('Address book: Partners');
    expect(book('partners').can.edit).toBe(false);
  });
});

describe('a group', () => {
  beforeEach(() => {
    mockEntry = { data: { kind: 'list', list: sampleList() }, isError: false, error: null, refetch: jest.fn() };
    mockParams = { book: 'personal', id: 'design.vcf' };
  });

  it('shows the name, the description and the members', async () => {
    await render(<ContactScreen />);
    expect(screen.getByTestId('group-name').props.children).toBe('Design team');
    expect(screen.getByText('People on the design side.')).toBeTruthy();
    expect(screen.getByText('2 members')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Ada Lovelace. ada@engines.test' })).toBeTruthy();
    expect(screen.getByLabelText('Guest. guest@elsewhere.test')).toBeTruthy();
  });

  it('opens a member that is a card, and not one that is only an address', async () => {
    await render(<ContactScreen />);
    await fireEvent.press(screen.getByTestId('member-ada.vcf'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/contact', params: { book: 'personal', id: 'ada.vcf' } });
    expect(screen.queryByRole('button', { name: /^Guest/ })).toBeNull();
  });

  it('writes to everyone', async () => {
    await render(<ContactScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Email everyone' }));
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/compose',
      params: { mode: 'new', to: 'Ada Lovelace <ada@engines.test>, Guest <guest@elsewhere.test>' },
    });
  });

  it('cannot write to a group of nobody', async () => {
    mockEntry = {
      data: { kind: 'list', list: sampleList({ refs: [] }) },
      isError: false,
      error: null,
      refetch: jest.fn(),
    };
    await render(<ContactScreen />);
    expect(screen.getByTestId('email-everyone').props.accessibilityState.disabled).toBe(true);
    expect(screen.getByText('Nobody is in this group yet.')).toBeTruthy();
  });

  it('opens the group editor and deletes the group after asking', async () => {
    await render(<ContactScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Edit group' }));
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/contact-group-edit',
      params: { book: 'personal', id: 'design.vcf' },
    });
    await fireEvent.press(screen.getByRole('button', { name: 'More actions' }));
    await fireEvent.press(screen.getByTestId('detail-delete'));
    expect(screen.getByText('Delete Design team?')).toBeTruthy();
    await fireEvent.press(within(screen.getByTestId('delete-dialog')).getByRole('button', { name: 'Delete group' }));
    expect(mockDelete.mutateAsync).toHaveBeenCalledWith({ bookId: 'personal', ids: ['design.vcf'] });
    expect(requestSync).toHaveBeenCalledWith('app-edit', ['contacts']);
  });

  it('shows a directory group with the members the server lists, read only and not openable', async () => {
    mockParams = { book: 'directory', id: 'staff', directory: '1' };
    showCard({ c_cn: 'Staff', c_givenname: '', c_sn: '', org: '', title: '' });
    mockMembers = {
      data: [{ id: 'uid1', name: 'Sam Rivera', email: 'sam@example.com', sourceId: '' }],
      isLoading: false,
      isError: false,
      error: null,
      refetch: jest.fn(),
    };
    await render(<ContactScreen />);
    expect(screen.getByTestId('group-name').props.children).toBe('Staff');
    expect(screen.getByText('1 member')).toBeTruthy();
    expect(screen.getByLabelText('Sam Rivera. sam@example.com')).toBeTruthy();
    expect(screen.queryByTestId('member-uid1')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit group' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
  });
});
