import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { router } from 'expo-router';
import type { ReactElement } from 'react';
import { StyleSheet, type TextStyle } from 'react-native';
import { requestSync } from '@/sync/runner';
import { darkPalette } from '@/theme/tokens';
import type { Book } from '../books';
import { DEFAULT_SORT, type CardSummary } from '../cards';
import { useContactsBook } from './book-store';
import { ContactsScreen } from './contacts-screen';
import { book, sampleBooks, sampleSummaries } from './fixtures';

function flat(testID: string): TextStyle {
  const style: TextStyle = StyleSheet.flatten(screen.getByTestId(testID).props.style);
  return style;
}

const mockScrollToIndex = jest.fn();
jest.mock('@shopify/flash-list', () => {
  const { RefreshControl, ScrollView } = jest.requireActual<typeof import('react-native')>('react-native');
  const { Fragment, forwardRef, useImperativeHandle } = jest.requireActual<typeof import('react')>('react');
  return {
    FlashList: forwardRef(function FlashList(
      {
        data,
        renderItem,
        ListEmptyComponent,
        ListFooterComponent,
        onRefresh,
        testID,
      }: {
        data: unknown[];
        renderItem: (info: { item: unknown; index: number }) => ReactElement;
        ListEmptyComponent: ReactElement;
        ListFooterComponent: ReactElement;
        onRefresh: () => void;
        testID: string;
      },
      ref,
    ) {
      useImperativeHandle(ref, () => ({ scrollToIndex: mockScrollToIndex }));
      return (
        <ScrollView testID={testID} refreshControl={<RefreshControl refreshing={false} onRefresh={onRefresh} />}>
          {data.length === 0
            ? ListEmptyComponent
            : data.map((item, index) => <Fragment key={index}>{renderItem({ item, index })}</Fragment>)}
          {data.length > 0 ? ListFooterComponent : null}
        </ScrollView>
      );
    }),
  };
});
jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual<{ default: object }>('react-native-safe-area-context/jest/mock').default,
);
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) },
  useLocalSearchParams: () => mockParams,
}));
jest.mock('@/sync/runner', () => ({ requestSync: jest.fn(() => Promise.resolve()) }));

let mockParams: { book?: string } = {};
const mockBooks = {
  data: sampleBooks() as Book[] | undefined,
  isLoading: false,
  isError: false,
  error: null as unknown,
  refetch: jest.fn(() => Promise.resolve()),
};
interface ListState {
  cards: CardSummary[];
  total: number;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
}
let mockState: ListState = { cards: [], total: 0, isLoading: false, isError: false, error: null };
const mockRefetch = jest.fn(() => Promise.resolve());
const mockUseCardList = jest.fn((chosen: Book | undefined, _search: string, _sort: unknown) => ({
  ...mockState,
  ...(chosen ? {} : { cards: [], total: 0 }),
  isRefetching: false,
  refetch: mockRefetch,
}));
const mockMutations = {
  create: { mutateAsync: jest.fn(() => Promise.resolve('new-book')), isPending: false },
  rename: { mutateAsync: jest.fn(() => Promise.resolve()), isPending: false },
  remove: { mutateAsync: jest.fn(() => Promise.resolve()), isPending: false },
};
jest.mock('@/contacts/queries', () => ({
  useBooks: () => mockBooks,
  useCardList: (...args: [Book | undefined, string, unknown]) => mockUseCardList(...args),
  useCreateBook: () => mockMutations.create,
  useSaveBook: () => mockMutations.rename,
  useDeleteBook: () => mockMutations.remove,
}));

function ready(cards = sampleSummaries()): void {
  mockState = { cards, total: cards.length, isLoading: false, isError: false, error: null };
}

async function layoutList(height = 600): Promise<void> {
  await fireEvent(screen.getByTestId('contacts-body'), 'layout', {
    nativeEvent: { layout: { x: 0, y: 0, width: 360, height } },
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = {};
  mockBooks.data = sampleBooks();
  mockBooks.isLoading = false;
  mockBooks.isError = false;
  useContactsBook.setState({ bookId: undefined });
  ready();
});

describe('the list', () => {
  it('shows sections with their letters, rows with one line of detail, and the count in words', async () => {
    await render(<ContactsScreen />);
    expect(screen.getByText('Contacts')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Address book: Personal Address Book' })).toBeTruthy();
    for (const letter of ['A', 'B', 'C', 'D', 'Z']) expect(screen.getAllByText(letter).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Ada Lovelace. Analytical Engines' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Alan Turing. alan@bletchley.test' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Bea Arthur. +1 555 0102' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Design team. Group' })).toBeTruthy();
    expect(screen.getByText('Group')).toBeTruthy();
    expect(screen.getByTestId('contacts-count').props.children).toBe('6 contacts');
  });

  it('opens a contact', async () => {
    await render(<ContactsScreen />);
    await fireEvent.press(screen.getByTestId('contact-ada-lovelace.vcf'));
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/contact',
      params: { book: 'personal', id: 'ada-lovelace.vcf' },
    });
  });

  it('asks for the personal book by default and the first search with the sort the list uses', async () => {
    await render(<ContactsScreen />);
    const [chosen, search, sort] = mockUseCardList.mock.calls[0] ?? [];
    expect(chosen?.id).toBe('personal');
    expect(search).toBe('');
    expect(sort).toEqual(DEFAULT_SORT);
  });

  it('refreshes on a pull and asks the sync to follow', async () => {
    await render(<ContactsScreen />);
    await act(() => {
      screen.getByTestId('contact-list').props.refreshControl.props.onRefresh();
    });
    expect(mockRefetch).toHaveBeenCalled();
    expect(requestSync).toHaveBeenCalledWith('pull-to-refresh', ['contacts']);
  });
});

describe('the A-Z rail', () => {
  it('shows every letter that is needed and dims the ones without contacts', async () => {
    await render(<ContactsScreen />);
    expect(screen.queryByTestId('index-rail')).toBeNull();
    await layoutList();
    expect(screen.getByTestId('index-rail')).toBeTruthy();
    expect(flat('rail-letter-A').opacity).toBeUndefined();
    expect(flat('rail-letter-E').opacity).toBe(0.35);
    expect(screen.getByTestId('rail-letter-Z')).toBeTruthy();
    expect(screen.queryByTestId('rail-letter-#')).toBeNull();
  });

  it('jumps to the section under the finger, shows the letter while it is down and marks it active', async () => {
    await render(<ContactsScreen />);
    await layoutList();
    const rail = screen.getByTestId('index-rail');
    // 600 points give letters 18 points tall: 20 points down is the second letter, B.
    await fireEvent(rail, 'responderGrant', { nativeEvent: { locationY: 20 } });
    expect(mockScrollToIndex).toHaveBeenLastCalledWith({ index: 3, animated: false });
    expect(screen.getByTestId('rail-bubble', { includeHiddenElements: true })).toBeTruthy();
    // The fifth letter, E, has no contacts: the finger there lands on the next section, Z.
    await fireEvent(rail, 'responderMove', { nativeEvent: { locationY: 18 * 4 + 2 } });
    expect(mockScrollToIndex).toHaveBeenLastCalledWith({ index: 9, animated: false });
    await fireEvent(rail, 'responderRelease', { nativeEvent: { locationY: 0 } });
    expect(screen.queryByTestId('rail-bubble', { includeHiddenElements: true })).toBeNull();
    expect(flat('rail-letter-Z').color).toBe(darkPalette.accent);
    expect(flat('rail-letter-A').color).toBe(darkPalette.muted);
  });

  it('does not jump again while the finger stays on the same letter', async () => {
    await render(<ContactsScreen />);
    await layoutList();
    const rail = screen.getByTestId('index-rail');
    await fireEvent(rail, 'responderGrant', { nativeEvent: { locationY: 20 } });
    await fireEvent(rail, 'responderMove', { nativeEvent: { locationY: 25 } });
    expect(mockScrollToIndex).toHaveBeenCalledTimes(1);
  });

  it('is one adjustable control for a screen reader, with a Jump to action per letter that has contacts', async () => {
    await render(<ContactsScreen />);
    await layoutList();
    const rail = screen.getByLabelText('Alphabet index');
    expect(rail.props.accessibilityRole).toBe('adjustable');
    const actions: { name: string; label?: string }[] = rail.props.accessibilityActions;
    expect(actions.filter((action) => action.label).map((action) => action.label)).toEqual([
      'Jump to A',
      'Jump to B',
      'Jump to C',
      'Jump to D',
      'Jump to Z',
    ]);
    await fireEvent(rail, 'accessibilityAction', { nativeEvent: { actionName: 'jump-C' } });
    expect(mockScrollToIndex).toHaveBeenLastCalledWith({ index: 5, animated: false });
    await fireEvent(rail, 'accessibilityAction', { nativeEvent: { actionName: 'increment' } });
    expect(mockScrollToIndex).toHaveBeenLastCalledWith({ index: 7, animated: false });
  });

  it('hides when the screen is too short for readable letters', async () => {
    await render(<ContactsScreen />);
    await layoutList(200);
    expect(screen.queryByTestId('index-rail')).toBeNull();
  });
});

describe('searching', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('searches after typing stops, hides the rail and counts matches', async () => {
    await render(<ContactsScreen />);
    await layoutList();
    expect(screen.getByTestId('index-rail')).toBeTruthy();
    ready(sampleSummaries().slice(0, 2));
    await fireEvent.changeText(screen.getByTestId('contact-search'), 'ada');
    expect(mockUseCardList.mock.calls.some((call) => call[1] === 'ada')).toBe(false);
    await act(() => {
      jest.advanceTimersByTime(300);
    });
    expect(mockUseCardList.mock.calls.at(-1)?.[1]).toBe('ada');
    expect(screen.queryByTestId('index-rail')).toBeNull();
    expect(screen.getByTestId('contacts-count').props.children).toBe('2 matches');
  });

  it('says when nothing matches', async () => {
    ready([]);
    await render(<ContactsScreen />);
    await fireEvent.changeText(screen.getByTestId('contact-search'), 'zzz');
    await act(() => {
      jest.advanceTimersByTime(300);
    });
    expect(screen.getByText('No contacts found')).toBeTruthy();
    expect(screen.getByText('Nothing in Personal Address Book matches "zzz".')).toBeTruthy();
  });

  it('asks for more letters instead of searching for one', async () => {
    ready([]);
    await render(<ContactsScreen />);
    await fireEvent.changeText(screen.getByTestId('contact-search'), 'a');
    await act(() => {
      jest.advanceTimersByTime(300);
    });
    expect(screen.getByText('Keep typing')).toBeTruthy();
  });
});

describe('states', () => {
  it('shows skeleton rows while loading', async () => {
    mockState = { cards: [], total: 0, isLoading: true, isError: false, error: null };
    await render(<ContactsScreen />);
    expect(screen.getByLabelText('Loading contacts')).toBeTruthy();
  });

  it('shows skeleton rows while the address books load', async () => {
    mockBooks.data = undefined;
    mockBooks.isLoading = true;
    await render(<ContactsScreen />);
    expect(screen.getByLabelText('Loading contacts')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Address book: Address book' })).toBeTruthy();
  });

  it('offers Try again after an error', async () => {
    mockState = { cards: [], total: 0, isLoading: false, isError: true, error: new Error('x') };
    await render(<ContactsScreen />);
    expect(screen.getByText('Could not load contacts')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(mockRefetch).toHaveBeenCalled();
  });

  it('offers to add the first contact to an empty book', async () => {
    ready([]);
    await render(<ContactsScreen />);
    expect(screen.getByText('No contacts yet')).toBeTruthy();
    expect(screen.queryByTestId('contacts-count')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Add contact' }));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/contact-edit', params: { book: 'personal' } });
  });

  it('does not offer to add to a read-only book', async () => {
    ready([]);
    mockParams = { book: 'partners' };
    await render(<ContactsScreen />);
    expect(screen.getByText('Partners has no contacts.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add contact' })).toBeNull();
  });

  it('says a directory needs a search', async () => {
    ready([]);
    mockParams = { book: 'directory' };
    await render(<ContactsScreen />);
    expect(screen.getByText('Search to see contacts')).toBeTruthy();
    expect(screen.getByText(/Company directory is too big to list/)).toBeTruthy();
  });

  it('says so when there is no address book at all', async () => {
    mockBooks.data = [];
    await render(<ContactsScreen />);
    expect(screen.getByText('No address books')).toBeTruthy();
  });
});

describe('address books', () => {
  async function openSheet(): Promise<void> {
    await fireEvent.press(screen.getByTestId('book-chip'));
  }

  it('lists own, shared and global books with a check on the current one', async () => {
    await render(<ContactsScreen />);
    await openSheet();
    expect(screen.getByText('My address books')).toBeTruthy();
    expect(screen.getByText('Shared with me')).toBeTruthy();
    expect(screen.getByText('Directories')).toBeTruthy();
    for (const id of ['personal', 'clients', 'team', 'partners', 'directory']) {
      expect(screen.getByTestId(`book-${id}`)).toBeTruthy();
    }
    expect(screen.getByTestId('book-personal').props.accessibilityState.selected).toBe(true);
    expect(screen.getByTestId('book-clients').props.accessibilityState.selected).toBe(false);
  });

  it('switches book and remembers the choice', async () => {
    await render(<ContactsScreen />);
    await openSheet();
    await fireEvent.press(screen.getByTestId('book-clients'));
    expect(useContactsBook.getState().bookId).toBe('clients');
    expect(mockUseCardList.mock.calls.at(-1)?.[0]?.id).toBe('clients');
    expect(screen.getByRole('button', { name: 'Address book: Clients' })).toBeTruthy();
  });

  it('opens the book named in the route', async () => {
    mockParams = { book: 'team' };
    await render(<ContactsScreen />);
    expect(mockUseCardList.mock.calls.at(-1)?.[0]?.id).toBe('team');
    expect(useContactsBook.getState().bookId).toBe('team');
  });

  it('creates an address book after checking its name, and switches to it', async () => {
    await render(<ContactsScreen />);
    await openSheet();
    await fireEvent.press(screen.getByTestId('book-new'));
    expect(screen.getByTestId('book-name-dialog')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Name'), 'clients');
    expect(screen.getByText('You already have an address book with that name.')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Reading group');
    await fireEvent.press(screen.getByRole('button', { name: 'Create' }));
    expect(mockMutations.create.mutateAsync).toHaveBeenCalledWith('Reading group');
    expect(useContactsBook.getState().bookId).toBe('new-book');
  });

  it('renames an own book', async () => {
    await render(<ContactsScreen />);
    await openSheet();
    await fireEvent.press(screen.getByTestId('manage-clients'));
    await fireEvent.press(screen.getByTestId('book-rename'));
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Customers');
    await fireEvent.press(screen.getByRole('button', { name: 'Rename' }));
    expect(mockMutations.rename.mutateAsync).toHaveBeenCalledWith({ id: 'clients', name: 'Customers' });
  });

  it('asks before deleting a book and selects another when it was the current one', async () => {
    mockParams = { book: 'clients' };
    await render(<ContactsScreen />);
    await openSheet();
    await fireEvent.press(screen.getByTestId('manage-clients'));
    await fireEvent.press(screen.getByTestId('book-delete'));
    expect(screen.getByText('Delete Clients?')).toBeTruthy();
    expect(mockMutations.remove.mutateAsync).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Delete address book' }));
    expect(mockMutations.remove.mutateAsync).toHaveBeenCalledWith(book('clients'));
    expect(useContactsBook.getState().bookId).toBeUndefined();
  });

  it('offers no management for the personal book or a directory', async () => {
    await render(<ContactsScreen />);
    await openSheet();
    expect(screen.queryByTestId('manage-personal')).toBeNull();
    expect(screen.queryByTestId('manage-directory')).toBeNull();
    expect(screen.getByTestId('manage-team')).toBeTruthy();
  });
});

describe('adding', () => {
  it('chooses between a contact and a group, in the current book', async () => {
    await render(<ContactsScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Add' }));
    await fireEvent.press(screen.getByTestId('add-group-row'));
    expect(router.push).toHaveBeenCalledWith({ pathname: '/contact-group-edit', params: { book: 'personal' } });
    await fireEvent.press(screen.getByRole('button', { name: 'Add' }));
    await fireEvent.press(screen.getByTestId('add-contact-row'));
    expect(router.push).toHaveBeenLastCalledWith({ pathname: '/contact-edit', params: { book: 'personal' } });
  });
});
