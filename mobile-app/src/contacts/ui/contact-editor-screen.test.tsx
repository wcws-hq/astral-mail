import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { router } from 'expo-router';
import { Platform } from 'react-native';
import { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { requestSync } from '@/sync/runner';
import { ApiError } from '@/core/errors';
import { useToastStore } from '@/ui';
import { DuplicateCardError, type Entry } from '../api';
import type { Book } from '../books';
import { ContactEditorScreen } from './contact-editor-screen';
import { must } from '@/mail/test-support';
import { sampleBooks, sampleCard, sampleList } from './fixtures';

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual<{ default: object }>('react-native-safe-area-context/jest/mock').default,
);
jest.mock('expo-router', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    router: { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) },
    useLocalSearchParams: () => mockParams,
    usePreventRemove: (prevent: boolean, callback: (event: unknown) => void) => {
      mockGuard.active = prevent;
      mockGuard.callback = callback;
      return mockGuard.disable;
    },
    Redirect: ({ href }: { href: unknown }) => (
      <View testID="redirect" accessibilityValue={{ text: JSON.stringify(href) }} />
    ),
  };
});
jest.mock('@react-native-community/datetimepicker', () => {
  const { Pressable } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    __esModule: true,
    default: (props: { value: Date; timeZoneName: string; onValueChange: (event: object, date: Date) => void }) => (
      <Pressable
        testID="birthday-picker"
        accessibilityValue={{ text: `${props.value.toISOString()} ${props.timeZoneName}` }}
        onPress={() => {
          props.onValueChange({}, new Date('1990-05-17T00:00:00.000Z'));
        }}
      />
    ),
    DateTimePickerAndroid: { open: jest.fn() },
  };
});
jest.mock('@/sync/runner', () => ({ requestSync: jest.fn(() => Promise.resolve()) }));

let mockParams: Record<string, string> = {};
const mockGuard = { active: false, callback: undefined as undefined | ((event: unknown) => void), disable: jest.fn() };
const mockBooks = { data: sampleBooks() as Book[] | undefined, isLoading: false };
let mockEntry: {
  data: Entry | undefined;
  isError: boolean;
  error: unknown;
  refetch: jest.Mock;
} = { data: undefined, isError: false, error: null, refetch: jest.fn() };
interface SaveVariables {
  bookId: string;
  form: Record<string, unknown>;
  ignoreDuplicate: boolean;
}
const mockSave = {
  mutateAsync: jest.fn((_variables: SaveVariables) => Promise.resolve({ pid: 'personal', id: 'new.vcf' })),
  isPending: false,
};
jest.mock('@/contacts/queries', () => ({
  useBooks: () => mockBooks,
  useCard: () => mockEntry,
  useSaveCard: () => mockSave,
}));

function saved(): SaveVariables {
  return must(mockSave.mutateAsync.mock.calls.at(-1)?.[0], 'a save');
}

function saveButton() {
  return screen.getByTestId('editor-save');
}

async function type(label: string, text: string): Promise<void> {
  await fireEvent.changeText(screen.getByLabelText(label), text);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = { book: 'personal' };
  mockBooks.data = sampleBooks();
  mockBooks.isLoading = false;
  mockGuard.active = false;
  mockGuard.callback = undefined;
  mockSave.mutateAsync.mockResolvedValue({ pid: 'personal', id: 'new.vcf' });
  mockEntry = { data: undefined, isError: false, error: null, refetch: jest.fn() };
  useToastStore.setState({ current: null });
});

describe('a new contact', () => {
  it('opens quietly: no complaints, and Save waits for something to save', async () => {
    await render(<ContactEditorScreen />);
    expect(screen.getByText('New contact')).toBeTruthy();
    expect(saveButton().props.accessibilityState.disabled).toBe(true);
    expect(screen.queryByText(/Add a name/)).toBeNull();
    expect(mockGuard.active).toBe(false);
  });

  it('enables Save once there is a name, and sends the form to the chosen book', async () => {
    await render(<ContactEditorScreen />);
    await type('First name', 'Ann');
    await type('Last name', 'Lee');
    await type('Organization', 'Acme');
    expect(saveButton().props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(saveButton());
    expect(saved().bookId).toBe('personal');
    expect(saved().ignoreDuplicate).toBe(false);
    expect(saved().form).toMatchObject({
      id: '',
      pid: 'personal',
      givenName: 'Ann',
      surname: 'Lee',
      fullName: 'Ann Lee',
      org: 'Acme',
    });
  });

  it('then thanks, asks the sync to follow and shows the new contact', async () => {
    await render(<ContactEditorScreen />);
    await type('First name', 'Ann');
    await fireEvent.press(saveButton());
    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledWith({
        pathname: '/contact',
        params: { book: 'personal', id: 'new.vcf' },
      });
    });
    expect(useToastStore.getState().current?.message).toBe('Contact added');
    expect(requestSync).toHaveBeenCalledWith('app-edit', ['contacts']);
    expect(mockGuard.disable).toHaveBeenCalled();
  });

  it('fills in the name and address of an Add to contacts link', async () => {
    mockParams = { name: 'Ada Lovelace', email: 'ada@engines.test' };
    await render(<ContactEditorScreen />);
    expect(screen.getByLabelText('First name').props.value).toBe('Ada');
    expect(screen.getByLabelText('Last name').props.value).toBe('Lovelace');
    expect(screen.getByLabelText('Email 1').props.value).toBe('ada@engines.test');
    expect(screen.getByRole('button', { name: 'Email type: Home' })).toBeTruthy();
    expect(saveButton().props.accessibilityState.disabled).toBe(false);
    expect(mockGuard.active).toBe(false);
  });

  it('shows what is wrong under the field and keeps Save off', async () => {
    await render(<ContactEditorScreen />);
    await type('First name', 'Ann');
    await fireEvent.press(screen.getByTestId('emails-add'));
    await type('Email 1', 'nope');
    expect(screen.getByTestId('emails-error-0').props.children).toBe('Enter a valid email address.');
    expect(saveButton().props.accessibilityState.disabled).toBe(true);
    await type('Email 1', 'ann@acme.test');
    expect(screen.queryByTestId('emails-error-0')).toBeNull();
    expect(saveButton().props.accessibilityState.disabled).toBe(false);
  });

  it('says a missing name under the first name once the form was touched', async () => {
    await render(<ContactEditorScreen />);
    await type('Job title', 'Chief');
    expect(screen.getByText('Add a name, an organization or an email address.')).toBeTruthy();
    expect(saveButton().props.accessibilityState.disabled).toBe(true);
  });
});

describe('repeatable rows', () => {
  it('adds a phone with a type, edits it, changes the type in a sheet and sends it', async () => {
    await render(<ContactEditorScreen />);
    await type('First name', 'Ann');
    await fireEvent.press(screen.getByTestId('phones-add'));
    expect(screen.getByRole('button', { name: 'Phone type: Mobile' })).toBeTruthy();
    await type('Phone 1', '555 0100');
    await fireEvent.press(screen.getByTestId('phones-type-0'));
    await fireEvent.press(screen.getByTestId('option-work'));
    expect(screen.getByRole('button', { name: 'Phone type: Work' })).toBeTruthy();
    await fireEvent.press(saveButton());
    expect(saved().form.phones).toEqual([{ type: 'work', value: '555 0100' }]);
  });

  it('offers the types of its kind', async () => {
    await render(<ContactEditorScreen />);
    await fireEvent.press(screen.getByTestId('phones-add'));
    await fireEvent.press(screen.getByTestId('phones-type-0'));
    for (const type of ['work', 'home', 'cell', 'fax', 'pager'])
      expect(screen.getByTestId(`option-${type}`)).toBeTruthy();
  });

  it('removes a row', async () => {
    await render(<ContactEditorScreen />);
    await type('First name', 'Ann');
    await fireEvent.press(screen.getByTestId('urls-add'));
    await type('Web address 1', 'ann.example');
    await fireEvent.press(screen.getByRole('button', { name: 'Remove web address 1' }));
    expect(screen.queryByLabelText('Web address 1')).toBeNull();
    await fireEvent.press(saveButton());
    expect(saved().form.urls).toEqual([]);
  });

  it('adds an address with its lines', async () => {
    await render(<ContactEditorScreen />);
    await type('First name', 'Ann');
    await fireEvent.press(screen.getByTestId('address-add'));
    await type('Street', '1 Main St');
    await type('City', 'Springfield');
    await type('Postal code', '12345');
    await type('Country', 'US');
    await fireEvent.press(screen.getByTestId('address-type-0'));
    await fireEvent.press(screen.getByTestId('option-home'));
    await fireEvent.press(saveButton());
    expect(saved().form.addresses).toEqual([
      expect.objectContaining({
        type: 'home',
        street: '1 Main St',
        locality: 'Springfield',
        postalcode: '12345',
        country: 'US',
      }),
    ]);
  });
});

describe('birthday', () => {
  it('picks a civil date in UTC in a sheet on iOS', async () => {
    await render(<ContactEditorScreen />);
    await type('First name', 'Ann');
    await fireEvent.press(screen.getByTestId('birthday-field'));
    const picker = screen.getByTestId('birthday-picker');
    expect(picker.props.accessibilityValue.text).toMatch(/T00:00:00\.000Z UTC$/);
    await fireEvent.press(picker);
    await fireEvent.press(screen.getByTestId('birthday-done'));
    expect(screen.getByRole('button', { name: 'Birthday May 17, 1990' })).toBeTruthy();
    await fireEvent.press(saveButton());
    expect(saved().form.birthday).toBe('1990-05-17');
  });

  it('can be cleared', async () => {
    mockParams = { book: 'personal', id: 'ada.vcf' };
    mockEntry = { data: { kind: 'card', card: sampleCard() }, isError: false, error: null, refetch: jest.fn() };
    await render(<ContactEditorScreen />);
    expect(screen.getByRole('button', { name: 'Birthday December 10, 1815' })).toBeTruthy();
    await fireEvent.press(screen.getByTestId('birthday-clear'));
    expect(screen.getByRole('button', { name: 'Add birthday' })).toBeTruthy();
    await fireEvent.press(saveButton());
    expect(saved().form.birthday).toBe('');
  });

  describe('on Android', () => {
    const original = Platform.OS;
    beforeEach(() => {
      Platform.OS = 'android';
    });
    afterEach(() => {
      Platform.OS = original;
    });

    it('uses the system dialog, told to work in UTC', async () => {
      await render(<ContactEditorScreen />);
      await type('First name', 'Ann');
      await fireEvent.press(screen.getByTestId('birthday-field'));
      expect(screen.queryByTestId('birthday-sheet')).toBeNull();
      const options = jest.mocked(DateTimePickerAndroid.open).mock.calls[0]?.[0];
      expect(options?.timeZoneName).toBe('UTC');
      expect(options?.mode).toBe('date');
      await act(() => {
        options?.onValueChange?.({ nativeEvent: { timestamp: 0, utcOffset: 0 } }, new Date('2001-02-03T00:00:00.000Z'));
      });
      expect(screen.getByRole('button', { name: 'Birthday February 3, 2001' })).toBeTruthy();
    });
  });
});

describe('notes and categories', () => {
  beforeEach(() => {
    mockParams = { book: 'personal', id: 'ada.vcf' };
    mockEntry = { data: { kind: 'card', card: sampleCard() }, isError: false, error: null, refetch: jest.fn() };
  });

  it('edits the notes', async () => {
    await render(<ContactEditorScreen />);
    expect(screen.getByLabelText('Notes').props.value).toBe('First programmer.');
    await type('Notes', 'First programmer.\nLoved the loom.');
    await fireEvent.press(saveButton());
    expect(saved().form.notes).toEqual(['First programmer.\nLoved the loom.']);
  });

  it('removes a category, suggests the ones the server knows and adds a new one', async () => {
    await render(<ContactEditorScreen />);
    expect(screen.getByTestId('category-Friends')).toBeTruthy();
    expect(screen.queryByTestId('suggest-Friends')).toBeNull();
    await fireEvent.press(screen.getByTestId('suggest-Clients'));
    await type('New category', 'Family');
    await fireEvent.press(screen.getByTestId('category-add'));
    await fireEvent.press(screen.getByTestId('category-Friends'));
    await fireEvent.press(saveButton());
    expect(saved().form.categories).toEqual(['Clients', 'Family']);
  });

  it('does not add a category twice', async () => {
    await render(<ContactEditorScreen />);
    await type('New category', 'friends');
    await fireEvent.press(screen.getByTestId('category-add'));
    expect(screen.queryByTestId('category-friends')).toBeNull();
    expect(screen.getByLabelText('New category').props.value).toBe('');
    expect(saveButton().props.accessibilityState.disabled).toBe(true);
  });
});

describe('the address book of a new contact', () => {
  it('lets the person pick where to save', async () => {
    await render(<ContactEditorScreen />);
    await type('First name', 'Ann');
    expect(screen.getByRole('button', { name: 'Address book: Personal Address Book' })).toBeTruthy();
    await fireEvent.press(screen.getByTestId('editor-book'));
    expect(screen.queryByTestId('option-partners')).toBeNull();
    expect(screen.queryByTestId('option-directory')).toBeNull();
    await fireEvent.press(screen.getByTestId('option-clients'));
    expect(screen.getByRole('button', { name: 'Address book: Clients' })).toBeTruthy();
    await fireEvent.press(saveButton());
    expect(saved().bookId).toBe('clients');
    expect(saved().form).toMatchObject({ pid: 'clients' });
  });

  it('starts in the book that was on screen when it can take contacts', async () => {
    mockParams = { book: 'team' };
    await render(<ContactEditorScreen />);
    expect(screen.getByRole('button', { name: 'Address book: Team' })).toBeTruthy();
  });

  it('falls back to a book that can take contacts when the one on screen is read-only', async () => {
    mockParams = { book: 'partners' };
    await render(<ContactEditorScreen />);
    expect(screen.getByRole('button', { name: 'Address book: Personal Address Book' })).toBeTruthy();
  });

  it('says so when no book can take a new contact', async () => {
    mockBooks.data = sampleBooks().filter((entry) => entry.id === 'partners' || entry.id === 'directory');
    await render(<ContactEditorScreen />);
    expect(screen.getByTestId('editor-no-book')).toBeTruthy();
  });
});

describe('a similar contact', () => {
  function duplicate(): DuplicateCardError {
    return new DuplicateCardError(
      new ApiError(409, 'conflict', 'duplicate', undefined, {
        id: 'ann.vcf',
        c_cn: 'Ann Lee',
        c_mail: 'ann@acme.test',
      }),
      'personal',
    );
  }

  it('names it and saves anyway when asked', async () => {
    mockSave.mutateAsync.mockRejectedValueOnce(duplicate());
    await render(<ContactEditorScreen />);
    await type('First name', 'Ann');
    await fireEvent.press(saveButton());
    const dialog = await screen.findByTestId('duplicate-dialog');
    expect(within(dialog).getByText('Ann Lee (ann@acme.test) looks like the same person.')).toBeTruthy();
    expect(router.replace).not.toHaveBeenCalled();
    await fireEvent.press(within(dialog).getByRole('button', { name: 'Save anyway' }));
    await waitFor(() => {
      expect(mockSave.mutateAsync).toHaveBeenCalledTimes(2);
    });
    expect(saved().ignoreDuplicate).toBe(true);
    await waitFor(() => {
      expect(router.replace).toHaveBeenCalled();
    });
  });

  it('can be cancelled, which keeps the form', async () => {
    mockSave.mutateAsync.mockRejectedValueOnce(duplicate());
    await render(<ContactEditorScreen />);
    await type('First name', 'Ann');
    await fireEvent.press(saveButton());
    const dialog = await screen.findByTestId('duplicate-dialog');
    await fireEvent.press(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(mockSave.mutateAsync).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('First name').props.value).toBe('Ann');
  });

  it('shows other failures as a message', async () => {
    mockSave.mutateAsync.mockRejectedValueOnce(new ApiError(500, 'server', 'The server had a problem.'));
    await render(<ContactEditorScreen />);
    await type('First name', 'Ann');
    await fireEvent.press(saveButton());
    await waitFor(() => {
      expect(useToastStore.getState().current?.message).toBe('The server had a problem.');
    });
    expect(screen.queryByTestId('duplicate-dialog')).toBeNull();
  });
});

describe('editing a contact', () => {
  beforeEach(() => {
    mockParams = { book: 'personal', id: 'ada.vcf' };
    mockEntry = { data: { kind: 'card', card: sampleCard() }, isError: false, error: null, refetch: jest.fn() };
  });

  it('shows what is saved and keeps Save off until something changes', async () => {
    await render(<ContactEditorScreen />);
    expect(screen.getByText('Edit contact')).toBeTruthy();
    expect(screen.getByLabelText('First name').props.value).toBe('Ada');
    expect(screen.getByLabelText('Organization').props.value).toBe('Analytical Engines');
    expect(screen.getByLabelText('Phone 1').props.value).toBe('+1 555 0100');
    expect(screen.queryByTestId('editor-book')).toBeNull();
    expect(saveButton().props.accessibilityState.disabled).toBe(true);
    await type('Job title', 'Countess');
    expect(saveButton().props.accessibilityState.disabled).toBe(false);
  });

  it('saves into the same card and goes back', async () => {
    await render(<ContactEditorScreen />);
    await type('Last name', 'King');
    await fireEvent.press(saveButton());
    expect(saved().bookId).toBe('personal');
    expect(saved().form).toMatchObject({ id: 'ada.vcf', pid: 'personal', surname: 'King', fullName: 'Ada King' });
    await waitFor(() => {
      expect(router.back).toHaveBeenCalled();
    });
    expect(router.replace).not.toHaveBeenCalled();
    expect(useToastStore.getState().current?.message).toBe('Contact saved');
    expect(requestSync).toHaveBeenCalledWith('app-edit', ['contacts']);
  });

  it('shows the loading state and an error with Try again', async () => {
    mockEntry = { data: undefined, isError: false, error: null, refetch: jest.fn() };
    await render(<ContactEditorScreen />);
    expect(screen.getByLabelText('Loading contact')).toBeTruthy();
    await screen.unmount();
    mockEntry = { data: undefined, isError: true, error: new Error('x'), refetch: jest.fn() };
    await render(<ContactEditorScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(mockEntry.refetch).toHaveBeenCalled();
  });

  it('hands a group over to the group editor', async () => {
    mockEntry = { data: { kind: 'list', list: sampleList() }, isError: false, error: null, refetch: jest.fn() };
    await render(<ContactEditorScreen />);
    const redirect = screen.getByTestId('redirect');
    expect(JSON.parse(redirect.props.accessibilityValue.text)).toEqual({
      pathname: '/contact-group-edit',
      params: { book: 'personal', id: 'ada.vcf' },
    });
  });
});

describe('unsaved changes', () => {
  it('lets Cancel through when nothing changed', async () => {
    await render(<ContactEditorScreen />);
    expect(mockGuard.active).toBe(false);
    await fireEvent.press(screen.getByTestId('editor-cancel'));
    expect(router.back).toHaveBeenCalled();
  });

  it('holds the way out of a changed form and asks', async () => {
    await render(<ContactEditorScreen />);
    await type('First name', 'Ann');
    expect(mockGuard.active).toBe(true);
    const repeat = jest.fn();
    await act(() => {
      mockGuard.callback?.({ data: { action: {} }, repeat });
    });
    const dialog = screen.getByTestId('discard-dialog');
    expect(within(dialog).getByText('Discard changes?')).toBeTruthy();
    await fireEvent.press(within(dialog).getByRole('button', { name: 'Keep editing' }));
    expect(repeat).not.toHaveBeenCalled();
    expect(screen.getByLabelText('First name').props.value).toBe('Ann');
  });

  it('leaves for good when the person discards', async () => {
    await render(<ContactEditorScreen />);
    await type('First name', 'Ann');
    const repeat = jest.fn();
    await act(() => {
      mockGuard.callback?.({ data: { action: {} }, repeat });
    });
    await fireEvent.press(within(screen.getByTestId('discard-dialog')).getByRole('button', { name: 'Discard' }));
    expect(mockGuard.disable).toHaveBeenCalled();
    expect(repeat).toHaveBeenCalled();
  });

  it('counts a changed address book of a new contact, but not a blank row', async () => {
    await render(<ContactEditorScreen />);
    await fireEvent.press(screen.getByTestId('phones-add'));
    expect(mockGuard.active).toBe(false);
    await fireEvent.press(screen.getByTestId('editor-book'));
    await fireEvent.press(screen.getByTestId('option-clients'));
    expect(mockGuard.active).toBe(true);
  });
});
