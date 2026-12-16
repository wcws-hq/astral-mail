import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { DEFAULT_PREFERENCES, usePreferences } from '@/settings/preferences';
import { flattenTree, orderRoots } from '../folders';
import type { MessageList } from '../message-list';
import { row, sampleRoots } from './fixtures';
import { clearRecent, loadRecent, saveRecent } from './recent-searches';
import { SEARCH_DELAY_MS, SearchScreen } from './search-screen';

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual<{ default: object }>('react-native-safe-area-context/jest/mock').default,
);
jest.mock('@shopify/flash-list', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  const { Fragment } = jest.requireActual<typeof import('react')>('react');
  return {
    FlashList: ({
      data,
      renderItem,
      ListEmptyComponent,
    }: {
      data: unknown[];
      renderItem: (info: { item: unknown; index: number }) => ReactElement;
      ListEmptyComponent: ReactElement;
    }) => (
      <View>
        {data.length === 0
          ? ListEmptyComponent
          : data.map((item, index) => <Fragment key={index}>{renderItem({ item, index })}</Fragment>)}
      </View>
    ),
  };
});
jest.mock('./swipe-row', () => jest.requireActual<object>('./swipe-row-fake'));

const mockPush = jest.fn<unknown, unknown[]>();
let mockParams: { folder?: string } = {};
jest.mock('expo-router', () => ({
  router: {
    push: (...args: unknown[]) => {
      mockPush(...args);
    },
    setParams: jest.fn(),
    back: jest.fn(),
  },
  useLocalSearchParams: () => mockParams,
}));

const roots = orderRoots(sampleRoots());
const mockFolders = {
  trees: new Map([['0', roots]]),
  byId: new Map(flattenTree(roots, true).map((node) => [node.id, node])),
  roots,
  accounts: [],
  quota: null,
  isLoading: false,
  isError: false,
  isFetching: false,
  refetch: jest.fn(),
};
jest.mock('@/mail/queries', () => ({
  useFolders: () => mockFolders,
  useLabels: () => [],
  useSogoPreferences: () => ({ data: { defaults: {}, settings: {} } }),
}));

const mockSingle = jest.fn<MessageList, [unknown, unknown, unknown]>();
jest.mock('@/mail/message-list', () => ({
  ...jest.requireActual<object>('@/mail/message-list'),
  useMessageList: (target: unknown, filters: unknown, options: unknown) => mockSingle(target, filters, options),
}));
const mockAll = jest.fn<MessageList, [unknown, unknown]>();
jest.mock('./all-folders-list', () => ({
  useAllFoldersList: (folders: unknown, filters: unknown) => mockAll(folders, filters),
}));
jest.mock('@/mail/actions', () => ({
  ...jest.requireActual<object>('@/mail/actions'),
  useMessageActions: () => ({
    setRead: jest.fn(),
    setStarred: jest.fn(),
    archive: jest.fn(),
    trash: jest.fn(),
    junk: jest.fn(),
    moveTo: jest.fn(),
    copyTo: jest.fn(),
  }),
}));

function listOf(patch: Partial<MessageList> = {}): MessageList {
  return {
    rows: [],
    total: 0,
    unseenCount: null,
    threaded: false,
    isLoading: false,
    isError: false,
    error: null,
    isRefreshing: false,
    hasMore: false,
    loadMore: jest.fn(),
    refresh: jest.fn(() => Promise.resolve()),
    ...patch,
  };
}

const renderScreen = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })}>
      <SearchScreen />
    </QueryClientProvider>,
  );

const lastFilters = () => mockSingle.mock.calls.at(-1)?.[1] as { text: string; scope: string };
const lastTarget = () => mockSingle.mock.calls.at(-1)?.[0] as { kind: string } | null;

async function type(text: string) {
  await fireEvent.changeText(screen.getByTestId('search-input'), text);
}
async function settle() {
  await act(() => {
    jest.advanceTimersByTime(SEARCH_DELAY_MS);
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockParams = {};
  mockSingle.mockReturnValue(listOf());
  mockAll.mockReturnValue(listOf());
  usePreferences.setState({ ...DEFAULT_PREFERENCES });
  clearRecent();
});

afterEach(() => {
  jest.useRealTimers();
});

describe('search', () => {
  it('asks for nothing until the text is long enough and has settled', async () => {
    await renderScreen();
    expect(screen.getByText('Search your mail')).toBeTruthy();
    expect(lastTarget()).toBeNull();

    await type('invoice');
    expect(lastTarget()).toBeNull();
    await act(() => {
      jest.advanceTimersByTime(SEARCH_DELAY_MS - 50);
    });
    expect(lastTarget()).toBeNull();
    await act(() => {
      jest.advanceTimersByTime(50);
    });
    expect(lastTarget()).toMatchObject({ kind: 'folder' });
    expect(lastFilters()).toMatchObject({ text: 'invoice', scope: 'subject_or_from' });
  });

  it('does not search for a single letter', async () => {
    await renderScreen();
    await type('a');
    await settle();
    expect(lastTarget()).toBeNull();
  });

  it('starts with the scope the folder suggests: the recipient in Sent', async () => {
    mockParams = { folder: '0/folderSent' };
    await renderScreen();
    await type('hello');
    await settle();
    expect(lastFilters().scope).toBe('subject_or_to');
    expect(screen.getByRole('button', { name: 'In Sent' })).toBeTruthy();
  });

  it('changes what is matched with the scope chips', async () => {
    await renderScreen();
    await type('invoice');
    await settle();
    await fireEvent.press(screen.getByRole('button', { name: 'Sender' }));
    expect(lastFilters().scope).toBe('from');
  });

  it('searches Starred over the folders that hold real mail', async () => {
    mockParams = { folder: 'starred' };
    await renderScreen();
    await type('invoice');
    await settle();
    expect(lastTarget()).toMatchObject({ kind: 'starred' });
    expect(screen.getByRole('button', { name: 'Starred', selected: true })).toBeTruthy();
  });

  it('searches every selectable folder for All mail', async () => {
    mockParams = { folder: 'all' };
    await renderScreen();
    await type('invoice');
    await settle();
    const folders = mockAll.mock.calls.at(-1)?.[0] as { name: string }[];
    expect(folders.map((folder) => folder.name)).toContain('Acme');
    expect(folders.map((folder) => folder.name)).not.toContain('Shared');
    expect(lastTarget()).toBeNull();
  });

  it('shows results as message rows and opens one', async () => {
    mockSingle.mockReturnValue(listOf({ rows: [row(4, { subject: 'Invoice 4411' })], total: 1 }));
    await renderScreen();
    await type('invoice');
    await settle();
    expect(screen.getByText('Invoice 4411')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('row-4'));
    expect(mockPush).toHaveBeenCalledWith('/message?folder=0%2FfolderINBOX&uid=4');
  });

  it('says so when nothing matches', async () => {
    await renderScreen();
    await type('zzzz');
    await settle();
    expect(screen.getByText('No messages found')).toBeTruthy();
  });
});

describe('recent searches', () => {
  it('lists the last searches, searches one again, and clears them', async () => {
    saveRecent(['quarterly', 'acme']);
    await renderScreen();
    expect(screen.getByText('Recent searches')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: /^acme/ }));
    expect(screen.getByTestId('search-input').props.value).toBe('acme');
    await settle();
    expect(lastFilters().text).toBe('acme');

    await type('');
    await fireEvent.press(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.queryByText('Recent searches')).toBeNull();
    expect(loadRecent()).toEqual([]);
  });

  it('remembers a search that is submitted', async () => {
    await renderScreen();
    await type('budget');
    await fireEvent(screen.getByTestId('search-input'), 'submitEditing');
    expect(loadRecent()).toEqual(['budget']);
  });

  it('remembers a search that found messages', async () => {
    mockSingle.mockReturnValue(listOf({ rows: [row(1)], total: 1 }));
    await renderScreen();
    await type('invoice');
    await settle();
    expect(loadRecent()).toEqual(['invoice']);
  });
});
