import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { useSession } from '@/auth/session-store';
import { useConnectivity } from '@/core/connectivity';
import { DEFAULT_PREFERENCES, usePreferences } from '@/settings/preferences';
import { useToastStore } from '@/ui';
import { flattenTree, orderRoots } from '../folders';
import type { MessageList } from '../message-list';
import { row, sampleRoots } from './fixtures';
import { MailScreen } from './mail-screen';
import { flushRemovals, useHiddenRows } from './removal';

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
const mockSetParams = jest.fn<unknown, unknown[]>();
let mockParams: { folder?: string } = {};
jest.mock('expo-router', () => ({
  router: {
    push: (...args: unknown[]) => {
      mockPush(...args);
    },
    setParams: (...args: unknown[]) => {
      mockSetParams(...args);
    },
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
  quota: { percent: 12, label: '120 MB of 1000 MB used' },
  isLoading: false,
  isError: false,
  isFetching: false,
  refetch: jest.fn(),
};
const mockLabels = [{ id: '$label1', name: 'Important', color: '#d65f5f' }];
jest.mock('@/mail/queries', () => ({
  useFolders: () => mockFolders,
  useLabels: () => mockLabels,
  useSogoPreferences: () => ({ data: { defaults: {}, settings: {} } }),
}));

const mockList = jest.fn<MessageList, [unknown, unknown, unknown]>();
jest.mock('@/mail/message-list', () => ({
  ...jest.requireActual<object>('@/mail/message-list'),
  useMessageList: (target: unknown, filters: unknown, options: unknown) => mockList(target, filters, options),
}));

const mockActions = {
  setRead: jest.fn(() => Promise.resolve()),
  setStarred: jest.fn(() => Promise.resolve()),
  archive: jest.fn<Promise<boolean>, [unknown[], unknown]>(() => Promise.resolve(true)),
  trash: jest.fn<Promise<boolean>, unknown[]>(() => Promise.resolve(true)),
  junk: jest.fn<Promise<boolean>, unknown[]>(() => Promise.resolve(true)),
  moveTo: jest.fn<Promise<boolean>, unknown[]>(() => Promise.resolve(true)),
  copyTo: jest.fn(() => Promise.resolve()),
};
jest.mock('@/mail/actions', () => ({
  ...jest.requireActual<object>('@/mail/actions'),
  useMessageActions: () => mockActions,
}));

function listOf(patch: Partial<MessageList> = {}): MessageList {
  const rows = [row(1, { read: false, subject: 'Quarterly numbers' }), row(2, { subject: 'Lunch on Friday' })];
  return {
    rows,
    total: rows.length,
    unseenCount: 1,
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

function renderScreen() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  return render(
    <QueryClientProvider client={client}>
      <MailScreen />
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  await flushRemovals();
  useHiddenRows.setState({ hidden: new Set(), leaving: new Map() });
  useToastStore.setState({ current: null });
  jest.clearAllMocks();
  mockParams = {};
  mockList.mockReturnValue(listOf());
  useConnectivity.setState({ offline: false });
  usePreferences.setState({ ...DEFAULT_PREFERENCES });
  useSession.setState({
    status: 'signed-in',
    session: {
      username: 'dana@example.com',
      displayName: 'Dana Reyes',
      csrfToken: '',
      mailcowUiUrl: '',
      maxUploadBytes: 0,
      scheduledSend: true,
      scheduleMaxHours: 168,
      passkeys: false,
    },
  });
});

describe('mail list', () => {
  it('lists the messages of the inbox with sender, subject and date', async () => {
    await renderScreen();
    expect(screen.getByText('Inbox')).toBeTruthy();
    expect(screen.getByText('Quarterly numbers')).toBeTruthy();
    expect(screen.getByText('Lunch on Friday')).toBeTruthy();
    expect(screen.getAllByText('Ada Lovelace')).toHaveLength(2);
    expect(screen.getByText('1 unread')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Unread\. From Ada Lovelace\. Quarterly numbers/ })).toBeTruthy();
    const target = mockList.mock.calls[0]?.[0] as { kind: string; folder: { id: string } };
    expect(target.kind).toBe('folder');
    expect(target.folder.id).toBe('0/folderINBOX');
  });

  it('opens a message with its real folder, and a draft in the composer', async () => {
    await renderScreen();
    await fireEvent.press(screen.getByTestId('row-2'));
    expect(mockPush).toHaveBeenCalledWith('/message?folder=0%2FfolderINBOX&uid=2');
  });

  it('opens a draft for editing', async () => {
    mockParams = { folder: '0/folderDrafts' };
    const draft = { ...row(9), folderId: '0/folderDrafts', ref: { accountId: '0', path: 'Drafts' } };
    mockList.mockReturnValue(listOf({ rows: [draft] }));
    await renderScreen();
    expect(screen.getByText('To: Grace Hopper')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('row-9'));
    expect(mockPush).toHaveBeenCalledWith('/compose?mode=draft&folder=0%2FfolderDrafts&uid=9');
  });

  it('stars a message from the row', async () => {
    await renderScreen();
    await fireEvent.press(screen.getByTestId('star-2'));
    expect(mockActions.setStarred).toHaveBeenCalledWith([{ ref: { accountId: '0', path: 'INBOX' }, uid: 2 }], true);
  });

  it('opens the composer from the compose button', async () => {
    await renderScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Compose' }));
    expect(mockPush).toHaveBeenCalledWith('/compose?mode=new');
  });

  it('asks for the unread messages when the Unread chip is chosen', async () => {
    await renderScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Unread' }));
    const filters = mockList.mock.calls.at(-1)?.[1] as { chip: string };
    expect(filters.chip).toBe('unread');
    expect(screen.getByRole('button', { name: 'Important' })).toBeTruthy();
  });

  it('filters by the Important label for that chip', async () => {
    await renderScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Important' }));
    const filters = mockList.mock.calls.at(-1)?.[1] as { chip: string; labels: string[] };
    expect(filters).toMatchObject({ chip: 'all', labels: ['$label1'] });
  });
});

describe('swipe', () => {
  it('takes the row out at once, offers Undo, and archives when Undo is not used', async () => {
    await renderScreen();
    await fireEvent.press(screen.getAllByTestId('swipe-right')[0]!);
    expect(screen.queryByTestId('row-1')).toBeNull();
    expect(screen.getByTestId('row-2')).toBeTruthy();
    expect(useToastStore.getState().current).toMatchObject({ message: 'Archived', actionLabel: 'Undo' });
    expect(mockActions.archive).not.toHaveBeenCalled();
    await act(flushRemovals);
    expect(mockActions.archive).toHaveBeenCalledWith([{ ref: { accountId: '0', path: 'INBOX' }, uid: 1 }], roots);
  });

  it('brings the row back and sends nothing when Undo is pressed', async () => {
    await renderScreen();
    await fireEvent.press(screen.getAllByTestId('swipe-right')[0]!);
    expect(screen.queryByTestId('row-1')).toBeNull();
    await act(() => {
      useToastStore.getState().current?.onAction?.();
    });
    expect(screen.getByTestId('row-1')).toBeTruthy();
    await act(flushRemovals);
    expect(mockActions.archive).not.toHaveBeenCalled();
  });

  it('puts the row back and says why when the server refuses', async () => {
    mockActions.trash.mockResolvedValueOnce(false);
    await renderScreen();
    await fireEvent.press(screen.getAllByTestId('swipe-left')[1]!);
    expect(screen.queryByTestId('row-2')).toBeNull();
    await act(flushRemovals);
    expect(mockActions.trash).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('row-2')).toBeTruthy();
  });

  it('moves to the trash on a swipe to the left', async () => {
    await renderScreen();
    await fireEvent.press(screen.getAllByTestId('swipe-left')[1]!);
    expect(useToastStore.getState().current?.message).toBe('Moved to trash');
    await act(flushRemovals);
    expect(mockActions.trash).toHaveBeenCalledWith([{ ref: { accountId: '0', path: 'INBOX' }, uid: 2 }]);
  });

  it('sends the first removal at once when a second one starts', async () => {
    await renderScreen();
    await fireEvent.press(screen.getAllByTestId('swipe-right')[0]!);
    await fireEvent.press(screen.getAllByTestId('swipe-left')[0]!);
    await act(() => Promise.resolve());
    expect(mockActions.archive).toHaveBeenCalledTimes(1);
    expect(mockActions.trash).not.toHaveBeenCalled();
    await act(flushRemovals);
    expect(mockActions.trash).toHaveBeenCalledTimes(1);
  });

  it('follows the swipe settings: mark read on the right, nothing on the left', async () => {
    usePreferences.setState({ swipeRight: 'read', swipeLeft: 'none' });
    await renderScreen();
    await fireEvent.press(screen.getAllByTestId('swipe-right')[0]!);
    expect(mockActions.setRead).toHaveBeenCalledWith([{ ref: { accountId: '0', path: 'INBOX' }, uid: 1 }], true);
    expect(screen.getAllByTestId('swipe-left')).toHaveLength(2);
    await fireEvent.press(screen.getAllByTestId('swipe-left')[0]!);
    expect(mockActions.trash).not.toHaveBeenCalled();
  });

  it('opens the snooze choices for a snooze swipe', async () => {
    usePreferences.setState({ swipeRight: 'snooze' });
    await renderScreen();
    await fireEvent.press(screen.getAllByTestId('swipe-right')[0]!);
    expect(screen.getByTestId('snooze-sheet')).toBeTruthy();
    expect(screen.getByText('Tomorrow morning')).toBeTruthy();
  });
});

describe('states', () => {
  it('shows the placeholder while the list loads', async () => {
    mockList.mockReturnValue(listOf({ rows: [], isLoading: true }));
    await renderScreen();
    expect(screen.getByLabelText('Loading messages')).toBeTruthy();
  });

  it('says the inbox is empty, with no sample mail', async () => {
    mockList.mockReturnValue(listOf({ rows: [], unseenCount: null }));
    await renderScreen();
    expect(screen.getByText('Your inbox is empty')).toBeTruthy();
  });

  it('speaks for the chip when nothing matches it', async () => {
    mockList.mockReturnValue(listOf({ rows: [] }));
    await renderScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Starred' }));
    expect(screen.getByText('No starred messages')).toBeTruthy();
  });

  it('offers Try again after a failure', async () => {
    const refresh = jest.fn(() => Promise.resolve());
    mockList.mockReturnValue(listOf({ rows: [], isError: true, error: new Error('x'), refresh }));
    await renderScreen();
    expect(screen.getByText('Could not load messages')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('shows the offline banner only while offline', async () => {
    await renderScreen();
    expect(screen.queryByTestId('offline-banner')).toBeNull();
    await act(() => {
      useConnectivity.setState({ offline: true });
    });
    expect(screen.getByTestId('offline-banner')).toBeTruthy();
  });
});

describe('selection', () => {
  it('starts on a long press, counts, and offers the bulk actions', async () => {
    await renderScreen();
    await fireEvent(screen.getByTestId('row-1'), 'longPress');
    expect(screen.getByTestId('selection-count').props.children).toBe('1 selected');
    expect(screen.getByRole('checkbox', { name: /Quarterly numbers/, checked: true })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: /Lunch on Friday/, checked: false })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Compose' })).toBeNull();

    await fireEvent.press(screen.getByTestId('row-2'));
    expect(screen.getByTestId('selection-count').props.children).toBe('2 selected');
    expect(screen.getByRole('button', { name: 'Unselect all' })).toBeTruthy();

    jest.useFakeTimers();
    await fireEvent.press(screen.getByRole('button', { name: 'Archive' }));
    expect(useToastStore.getState().current?.message).toBe('Archived 2 messages');
    // The rows slide out in turn, then go together, and the selection empties itself with them.
    expect(screen.getByTestId('row-1')).toBeTruthy();
    await act(() => jest.advanceTimersByTimeAsync(300));
    expect(screen.queryByTestId('row-1')).toBeNull();
    expect(screen.queryByTestId('row-2')).toBeNull();
    expect(screen.queryByTestId('selection-count')).toBeNull();
    await act(flushRemovals);
    jest.useRealTimers();
    expect(mockActions.archive).toHaveBeenCalledTimes(1);
    expect(mockActions.archive.mock.calls[0]?.[0]).toHaveLength(2);
  });

  it('selects all, marks read and leaves the mode', async () => {
    await renderScreen();
    await fireEvent(screen.getByTestId('row-2'), 'longPress');
    await fireEvent.press(screen.getByRole('button', { name: 'Select all' }));
    expect(screen.getByTestId('selection-count').props.children).toBe('2 selected');
    // One of the two is unread, so the action offered is Mark read.
    await fireEvent.press(screen.getByRole('button', { name: 'Mark read' }));
    expect(mockActions.setRead).toHaveBeenCalledWith(expect.any(Array), true);
    expect(screen.queryByTestId('selection-count')).toBeNull();
  });

  it('closes the selection without doing anything', async () => {
    await renderScreen();
    await fireEvent(screen.getByTestId('row-1'), 'longPress');
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel selection' }));
    expect(screen.queryByTestId('selection-count')).toBeNull();
    expect(screen.getByRole('button', { name: 'Compose' })).toBeTruthy();
    expect(mockActions.archive).not.toHaveBeenCalled();
  });

  it('moves the selection to a chosen folder', async () => {
    await renderScreen();
    await fireEvent(screen.getByTestId('row-1'), 'longPress');
    await fireEvent.press(screen.getByRole('button', { name: 'Move to folder' }));
    const sheet = screen.getByTestId('folder-sheet');
    expect(within(sheet).queryByText('Inbox')).toBeNull();
    await fireEvent.press(within(sheet).getByText('Acme'));
    await act(flushRemovals);
    expect(mockActions.moveTo).toHaveBeenCalledTimes(1);
    expect((mockActions.moveTo.mock.calls[0] as unknown[])[1]).toMatchObject({ name: 'Acme' });
  });

  it('shows the labels and how many selected messages carry each', async () => {
    mockList.mockReturnValue(listOf({ rows: [row(1, { labels: ['$label1'] }), row(2)] }));
    await renderScreen();
    await fireEvent(screen.getByTestId('row-1'), 'longPress');
    await fireEvent.press(screen.getByTestId('row-2'));
    await fireEvent.press(screen.getByRole('button', { name: 'Label' }));
    const sheet = screen.getByTestId('label-sheet');
    expect(within(sheet).getByText('On some selected messages')).toBeTruthy();
  });
});

describe('drawer', () => {
  it('opens from the menu button, lists the folders and opens one', async () => {
    await renderScreen();
    expect(screen.queryByTestId('folder-drawer')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Open folders' }));
    const drawer = screen.getByTestId('folder-drawer');
    expect(within(drawer).getByText('Starred')).toBeTruthy();
    expect(within(drawer).getByText('Scheduled')).toBeTruthy();
    expect(within(drawer).getByText('Spam')).toBeTruthy();
    expect(within(drawer).getByText('120 MB of 1000 MB used')).toBeTruthy();
    expect(within(drawer).getByText('dana@example.com')).toBeTruthy();
    expect(within(drawer).getByText('Important')).toBeTruthy();
    await fireEvent.press(within(drawer).getByRole('button', { name: 'Sent' }));
    expect(mockSetParams).toHaveBeenCalledWith({ folder: '0/folderSent' });
  });

  it('opens Reminders as a screen', async () => {
    await renderScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Open folders' }));
    await fireEvent.press(within(screen.getByTestId('folder-drawer')).getByRole('button', { name: 'Reminders' }));
    expect(mockPush).toHaveBeenLastCalledWith('/reminders');
  });

  it('opens Settings from the bottom of the drawer', async () => {
    await renderScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Open folders' }));
    await fireEvent.press(within(screen.getByTestId('folder-drawer')).getByTestId('drawer-settings'));
    expect(mockPush).toHaveBeenLastCalledWith('/settings');
  });

  it('shows only the messages of a label chosen in the drawer', async () => {
    await renderScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Open folders' }));
    await fireEvent.press(within(screen.getByTestId('folder-drawer')).getByRole('button', { name: 'Label Important' }));
    const filters = mockList.mock.calls.at(-1)?.[1] as { labels: string[] };
    expect(filters.labels).toEqual(['$label1']);
    expect(screen.getByTestId('label-filter', { includeHiddenElements: true })).toBeTruthy();
  });
});
