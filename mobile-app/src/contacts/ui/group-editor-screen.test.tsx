import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { router } from 'expo-router';
import { requestSync } from '@/sync/runner';
import { useToastStore } from '@/ui';
import { must } from '@/mail/test-support';
import type { Entry } from '../api';
import type { Book } from '../books';
import type { CardSummary } from '../cards';
import type { ListForm } from '../lists';
import { sampleBooks, sampleCard, sampleList, summary } from './fixtures';
import { GroupEditorScreen } from './group-editor-screen';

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
jest.mock('@/sync/runner', () => ({ requestSync: jest.fn(() => Promise.resolve()) }));

let mockParams: Record<string, string> = {};
const mockGuard = { active: false, callback: undefined as undefined | ((event: unknown) => void), disable: jest.fn() };
const mockBooks = { data: sampleBooks() as Book[] | undefined, isLoading: false };
let mockEntry: { data: Entry | undefined; isError: boolean; error: unknown; refetch: jest.Mock } = {
  data: undefined,
  isError: false,
  error: null,
  refetch: jest.fn(),
};
interface SaveVariables {
  bookId: string;
  form: ListForm;
}
const mockSave = {
  mutateAsync: jest.fn((_variables: SaveVariables) => Promise.resolve({ pid: 'personal', id: 'team.vcf' })),
  isPending: false,
};
let mockResults: CardSummary[] = [];
const mockSearch = jest.fn((term: string) => ({ data: term.trim().length >= 2 ? mockResults : undefined }));
jest.mock('@/contacts/queries', () => ({
  useBooks: () => mockBooks,
  useCard: () => mockEntry,
  useSaveList: () => mockSave,
  useContactSearch: (term: string) => mockSearch(term),
}));

function saved(): SaveVariables {
  return must(mockSave.mutateAsync.mock.calls.at(-1)?.[0], 'a save');
}

const saveButton = () => screen.getByTestId('editor-save');

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = { book: 'personal' };
  mockBooks.data = sampleBooks();
  mockBooks.isLoading = false;
  mockGuard.active = false;
  mockResults = [];
  mockSave.mutateAsync.mockResolvedValue({ pid: 'personal', id: 'team.vcf' });
  mockEntry = { data: undefined, isError: false, error: null, refetch: jest.fn() };
  useToastStore.setState({ current: null });
});

describe('a new group', () => {
  it('opens empty, quiet, and with Save off', async () => {
    await render(<GroupEditorScreen />);
    expect(screen.getByText('New group')).toBeTruthy();
    expect(screen.getByText('0 members')).toBeTruthy();
    expect(saveButton().props.accessibilityState.disabled).toBe(true);
    expect(screen.queryByText('Give the list a name.')).toBeNull();
    expect(mockGuard.active).toBe(false);
  });

  it('asks for a name once the form was touched', async () => {
    await render(<GroupEditorScreen />);
    await fireEvent.changeText(screen.getByLabelText('Description'), 'Soon');
    expect(screen.getByText('Give the list a name.')).toBeTruthy();
    expect(saveButton().props.accessibilityState.disabled).toBe(true);
  });

  it('adds a typed address, a named address and says why a bad one was refused', async () => {
    await render(<GroupEditorScreen />);
    const field = screen.getByLabelText('Add people');
    await fireEvent.changeText(field, 'sam@example.com');
    await fireEvent.press(screen.getByTestId('group-add-button'));
    expect(screen.getByLabelText('Remove sam@example.com')).toBeTruthy();
    expect(screen.getByText('1 member')).toBeTruthy();
    expect(screen.getByLabelText('Add people').props.value).toBe('');

    await fireEvent.changeText(field, 'Pat Doe <pat@example.com>');
    await fireEvent(field, 'submitEditing');
    expect(screen.getByLabelText('Remove Pat Doe')).toBeTruthy();
    expect(screen.getByText('pat@example.com')).toBeTruthy();

    await fireEvent.changeText(field, 'not an address');
    await fireEvent.press(screen.getByTestId('group-add-button'));
    expect(screen.getByText('Enter an email address, like name@example.com.')).toBeTruthy();
    expect(screen.getByLabelText('Add people').props.value).toBe('not an address');

    await fireEvent.changeText(field, 'SAM@example.com');
    await fireEvent.press(screen.getByTestId('group-add-button'));
    expect(screen.getByText('SAM@example.com is already in this group.')).toBeTruthy();
    expect(screen.getByText('2 members')).toBeTruthy();
  });

  it('removes a member', async () => {
    await render(<GroupEditorScreen />);
    await fireEvent.changeText(screen.getByLabelText('Add people'), 'sam@example.com');
    await fireEvent.press(screen.getByTestId('group-add-button'));
    await fireEvent.press(screen.getByRole('button', { name: 'Remove sam@example.com' }));
    expect(screen.getByText('0 members')).toBeTruthy();
  });

  describe('suggestions', () => {
    beforeEach(() => {
      jest.useFakeTimers();
      mockResults = [
        summary('Ada Lovelace', { c_mail: 'ada@engines.test' }),
        summary('Design team', { c_component: 'vlist', c_mail: 'team@x.test' }),
        summary('No Address'),
      ];
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    it('searches after typing stops and offers people, not groups or people without an address', async () => {
      await render(<GroupEditorScreen />);
      await fireEvent.changeText(screen.getByLabelText('Add people'), 'ad');
      expect(mockSearch).not.toHaveBeenCalledWith('ad');
      await act(() => {
        jest.advanceTimersByTime(300);
      });
      expect(mockSearch).toHaveBeenLastCalledWith('ad');
      expect(screen.getByTestId('suggestion-ada@engines.test')).toBeTruthy();
      expect(screen.queryByText('Design team')).toBeNull();
      expect(screen.queryByText('No Address')).toBeNull();
    });

    it('adds the person who is tapped, and leaves them out of the next suggestions', async () => {
      await render(<GroupEditorScreen />);
      await fireEvent.changeText(screen.getByLabelText('Add people'), 'ad');
      await act(() => {
        jest.advanceTimersByTime(300);
      });
      await fireEvent.press(screen.getByTestId('suggestion-ada@engines.test'));
      expect(screen.getByText('1 member')).toBeTruthy();
      expect(screen.getByLabelText('Add people').props.value).toBe('');
      await fireEvent.changeText(screen.getByLabelText('Add people'), 'ada');
      await act(() => {
        jest.advanceTimersByTime(300);
      });
      expect(screen.queryByTestId('suggestion-ada@engines.test')).toBeNull();
    });
  });

  it('saves the group with its members into the book and shows it', async () => {
    await render(<GroupEditorScreen />);
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Book club');
    await fireEvent.changeText(screen.getByLabelText('Description'), 'Thursdays');
    await fireEvent.changeText(screen.getByLabelText('Add people'), 'sam@example.com');
    await fireEvent.press(screen.getByTestId('group-add-button'));
    expect(saveButton().props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(saveButton());
    expect(saved().bookId).toBe('personal');
    expect(saved().form).toMatchObject({
      id: '',
      pid: 'personal',
      name: 'Book club',
      description: 'Thursdays',
      members: [{ id: '', name: 'sam@example.com', email: 'sam@example.com' }],
    });
    await waitFor(() => {
      expect(router.replace).toHaveBeenCalledWith({
        pathname: '/contact',
        params: { book: 'personal', id: 'team.vcf' },
      });
    });
    expect(useToastStore.getState().current?.message).toBe('Group added');
    expect(requestSync).toHaveBeenCalledWith('app-edit', ['contacts']);
    expect(mockGuard.disable).toHaveBeenCalled();
  });

  it('says so when it cannot be saved', async () => {
    mockSave.mutateAsync.mockRejectedValueOnce(new Error('boom'));
    await render(<GroupEditorScreen />);
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Book club');
    await fireEvent.press(saveButton());
    await waitFor(() => {
      expect(useToastStore.getState().current?.tone).toBe('error');
    });
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('goes to a writable book when the one on screen is read-only', async () => {
    mockParams = { book: 'partners' };
    await render(<GroupEditorScreen />);
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Book club');
    await fireEvent.press(saveButton());
    expect(saved().bookId).toBe('personal');
  });

  it('says so when no book can take a group', async () => {
    mockBooks.data = sampleBooks().filter((entry) => entry.id === 'directory');
    await render(<GroupEditorScreen />);
    expect(screen.getByTestId('group-no-book')).toBeTruthy();
  });
});

describe('editing a group', () => {
  beforeEach(() => {
    mockParams = { book: 'personal', id: 'design.vcf' };
    mockEntry = { data: { kind: 'list', list: sampleList() }, isError: false, error: null, refetch: jest.fn() };
  });

  it('shows what is saved and keeps Save off until something changes', async () => {
    await render(<GroupEditorScreen />);
    expect(screen.getByText('Edit group')).toBeTruthy();
    expect(screen.getByLabelText('Name').props.value).toBe('Design team');
    expect(screen.getByLabelText('Description').props.value).toBe('People on the design side.');
    expect(screen.getByText('2 members')).toBeTruthy();
    expect(saveButton().props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(screen.getByRole('button', { name: 'Remove Guest' }));
    expect(saveButton().props.accessibilityState.disabled).toBe(false);
  });

  it('saves into the same list and goes back', async () => {
    await render(<GroupEditorScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Remove Guest' }));
    await fireEvent.press(saveButton());
    expect(saved().form).toMatchObject({ id: 'design.vcf', pid: 'personal' });
    expect(saved().form.members.map((member) => member.name)).toEqual(['Ada Lovelace']);
    await waitFor(() => {
      expect(router.back).toHaveBeenCalled();
    });
    expect(router.replace).not.toHaveBeenCalled();
    expect(useToastStore.getState().current?.message).toBe('Group saved');
  });

  it('asks before throwing changes away', async () => {
    await render(<GroupEditorScreen />);
    expect(mockGuard.active).toBe(false);
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Design');
    expect(mockGuard.active).toBe(true);
    const repeat = jest.fn();
    await act(() => {
      mockGuard.callback?.({ data: { action: {} }, repeat });
    });
    const dialog = screen.getByTestId('discard-dialog');
    await fireEvent.press(within(dialog).getByRole('button', { name: 'Discard' }));
    expect(repeat).toHaveBeenCalled();
    expect(mockGuard.disable).toHaveBeenCalled();
  });

  it('hands a contact over to the contact editor', async () => {
    mockEntry = { data: { kind: 'card', card: sampleCard() }, isError: false, error: null, refetch: jest.fn() };
    await render(<GroupEditorScreen />);
    expect(JSON.parse(screen.getByTestId('redirect').props.accessibilityValue.text)).toEqual({
      pathname: '/contact-edit',
      params: { book: 'personal', id: 'design.vcf' },
    });
  });

  it('shows the loading state and an error with Try again', async () => {
    mockEntry = { data: undefined, isError: false, error: null, refetch: jest.fn() };
    await render(<GroupEditorScreen />);
    expect(screen.getByLabelText('Loading group')).toBeTruthy();
    await screen.unmount();
    mockEntry = { data: undefined, isError: true, error: new Error('x'), refetch: jest.fn() };
    await render(<GroupEditorScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(mockEntry.refetch).toHaveBeenCalled();
  });
});
