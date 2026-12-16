import { QueryClient, QueryClientProvider, type InfiniteData } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { loadHeaders, markRead, viewMessage } from '../api';
import { PERSIST, mailKeys } from '../keys';
import type { Page, PageParam } from '../message-list';
import type { MessageSummary } from '../messages';
import { useSogoPreferences } from '../queries';
import { useMessage } from './use-message';

jest.mock('@/auth/session-store', () => ({
  useSession: (select: (state: { session: { username: string } }) => unknown) =>
    select({ session: { username: 'demo@example.test' } }),
}));
jest.mock('../api', () => ({ viewMessage: jest.fn(), loadHeaders: jest.fn(), markRead: jest.fn() }));
jest.mock('../queries', () => ({ useSogoPreferences: jest.fn() }));

const MAILBOX = { accountId: '0', path: 'INBOX' };
const FOLDER = '0/folderINBOX';
const KEY = `${FOLDER}:12`;
const PART = 'https://mail.example.com/SOGo/so/demo%40example.test/Mail/0/folderINBOX/12';

const summary = (read: boolean): MessageSummary => ({
  uid: 12,
  subject: 'Quarterly plan',
  from: [],
  to: [],
  read,
  flagged: false,
  hasAttachment: true,
  answered: false,
  forwarded: false,
  priority: { level: 3, name: 'Normal' },
  date: '',
  size: '',
  labels: [],
});

const view = (isRead: number) => ({
  subject: 'Quarterly plan',
  isRead,
  from: [{ name: 'Dana Reyes', email: 'dana@example.test' }],
  to: [{ name: 'Demo', email: 'demo@example.test' }],
  parts: {
    type: 'UIxMailPartMixedViewer',
    content: [
      { type: 'UIxMailPartHTMLViewer', content: '<p>Hello</p>' },
      {
        type: 'UIxMailPartLinkViewer',
        contentType: 'application/pdf',
        filename: 'plan.pdf',
        extension: 'pdf',
        size: '240 KB',
        viewURL: `${PART}/2/plan.pdf`,
        downloadURL: `${PART}/2/plan.pdf?filename=plan.pdf`,
      },
    ],
  },
});

async function setup(defaults: Record<string, unknown>, read: boolean) {
  jest
    .mocked(useSogoPreferences)
    .mockReturnValue({ data: { defaults, settings: {} } } as ReturnType<typeof useSogoPreferences>);
  jest.mocked(viewMessage).mockResolvedValue(view(read ? 1 : 0));
  jest.mocked(loadHeaders).mockResolvedValue([
    ['uid', 'isread', 'subject'],
    [12, read ? 1 : 0, 'Quarterly plan'],
  ]);
  jest.mocked(markRead).mockResolvedValue(null);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  client.setQueryData<InfiniteData<Page, PageParam | null>>(mailKeys.list(FOLDER, 'scope'), {
    pages: [{ entries: [], messages: { [KEY]: summary(false) }, threaded: false, unseenCount: null, offset: 0 }],
    pageParams: [null],
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const rendered = await renderHook(() => useMessage(MAILBOX, 12), { wrapper });
  return { client, ...rendered };
}

const listRead = (client: QueryClient): boolean | undefined =>
  client.getQueryData<InfiniteData<Page, PageParam | null>>(mailKeys.list(FOLDER, 'scope'))?.pages[0]?.messages[KEY]
    ?.read;

beforeEach(() => {
  jest.clearAllMocks();
});

describe('useMessage', () => {
  it('opens the message with its parts, attachments and header', async () => {
    const { result } = await setup({}, false);
    await waitFor(() => {
      expect(result.current.view).not.toBeNull();
    });
    expect(result.current.parts?.bodies).toEqual([{ kind: 'html', html: '<p>Hello</p>' }]);
    expect(result.current.entries.map((entry) => entry.label)).toEqual(['plan.pdf']);
    expect(result.current.addresses.from[0]?.email).toBe('dana@example.test');
    expect(result.current.header?.read).toBe(false);
    expect(viewMessage).toHaveBeenCalledWith(MAILBOX, 12);
  });

  it('keeps the message for offline reading', async () => {
    const { client } = await setup({}, false);
    await waitFor(() => {
      expect(client.getQueryData(mailKeys.message(FOLDER, 12))).toBeDefined();
    });
    expect(client.getQueryCache().find({ queryKey: mailKeys.message(FOLDER, 12) })?.meta).toEqual(PERSIST);
  });

  it('does not open anything without a folder', async () => {
    const client = new QueryClient();
    const { result } = await renderHook(() => useMessage(null, 12), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    expect(result.current.view).toBeNull();
    expect(viewMessage).not.toHaveBeenCalled();
  });

  it('shows a message SOGo answers nothing for as an error', async () => {
    jest.mocked(viewMessage).mockResolvedValue(null);
    jest
      .mocked(useSogoPreferences)
      .mockReturnValue({ data: { defaults: {}, settings: {} } } as ReturnType<typeof useSogoPreferences>);
    jest.mocked(loadHeaders).mockResolvedValue(null);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { result } = await renderHook(() => useMessage(MAILBOX, 12), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    await waitFor(() => {
      expect(result.current.isError).toBe(true);
    });
    expect(result.current.view).toBeNull();
  });
});

describe('marking the message read', () => {
  it('trusts SOGo with a delay of 0: it marked the message while serving it, so only the lists change', async () => {
    const { client } = await setup({ SOGoMailAutoMarkAsReadDelay: 0 }, false);
    await waitFor(() => {
      expect(listRead(client)).toBe(true);
    });
    expect(markRead).not.toHaveBeenCalled();
  });

  it('asks SOGo after the delay and then changes the lists', async () => {
    jest.useFakeTimers();
    try {
      const { client, result } = await setup({ SOGoMailAutoMarkAsReadDelay: 3 }, false);
      await waitFor(() => {
        expect(result.current.view).not.toBeNull();
      });
      expect(markRead).not.toHaveBeenCalled();
      expect(listRead(client)).toBe(false);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(3100);
      });
      expect(markRead).toHaveBeenCalledWith(MAILBOX, 12);
      await waitFor(() => {
        expect(listRead(client)).toBe(true);
      });
      expect(result.current.header?.read).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not mark the message when the preference says never', async () => {
    jest.useFakeTimers();
    try {
      const { client, result } = await setup({ SOGoMailAutoMarkAsReadDelay: -1 }, false);
      await waitFor(() => {
        expect(result.current.view).not.toBeNull();
      });
      await act(async () => {
        await jest.advanceTimersByTimeAsync(60_000);
      });
      expect(markRead).not.toHaveBeenCalled();
      expect(listRead(client)).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('puts a message that was already read right in the lists', async () => {
    const { client } = await setup({ SOGoMailAutoMarkAsReadDelay: 5 }, true);
    await waitFor(() => {
      expect(listRead(client)).toBe(true);
    });
    expect(markRead).not.toHaveBeenCalled();
  });

  it('changes the saved header without asking the server', async () => {
    const { result } = await setup({}, false);
    await waitFor(() => {
      expect(result.current.header).not.toBeNull();
    });
    await act(async () => {
      result.current.patchHeader({ flagged: true });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(result.current.header?.flagged).toBe(true);
    });
  });
});
