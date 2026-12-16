import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { flattenTree } from '../folders';
import { NO_FILTERS } from '../message-list';
import { useAllFoldersList } from './all-folders-list';
import { sampleRoots } from './fixtures';

const mockView = jest.fn<Promise<unknown>, unknown[]>();
const mockHeaders = jest.fn<Promise<unknown>, unknown[]>();
jest.mock('../api', () => ({
  viewFolder: (...args: unknown[]) => mockView(...args),
  loadHeaders: (...args: unknown[]) => mockHeaders(...args),
}));

const FIELDS = [
  'uid',
  'subject',
  'from',
  'to',
  'isRead',
  'isFlagged',
  'hasAttachment',
  'isAnswered',
  'isForwarded',
  'Priority',
  'RelativeDate',
  'Size',
  'Flags',
];
const header = (uid: number, subject: string) => [
  uid,
  subject,
  [{ name: 'Ada', email: 'ada@example.com' }],
  [],
  1,
  0,
  0,
  0,
  0,
  { level: 3, name: '' },
  '14:32',
  '1 KB',
  [],
];

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

describe('useAllFoldersList', () => {
  it('searches every folder it is given and lists the matches folder by folder', async () => {
    mockView.mockImplementation((ref) => {
      const path = (ref as { path: string }).path;
      return Promise.resolve(
        path === 'INBOX'
          ? { uids: [3], headers: [FIELDS, header(3, 'Invoice in inbox')] }
          : path === 'Sent'
            ? { uids: [8], headers: [FIELDS, header(8, 'Invoice sent')] }
            : { uids: [], headers: [] },
      );
    });
    const folders = flattenTree(sampleRoots(), true).filter((node) => ['INBOX', 'Sent', 'Archive'].includes(node.path));
    const { result } = await renderHook(
      () => useAllFoldersList(folders, { ...NO_FILTERS, text: 'invoice', scope: 'subject' }),
      { wrapper },
    );
    await waitFor(() => {
      expect(result.current.rows).toHaveLength(2);
    });
    expect(result.current.rows.map((entry) => [entry.folderId, entry.message?.subject])).toEqual([
      ['0/folderINBOX', 'Invoice in inbox'],
      ['0/folderSent', 'Invoice sent'],
    ]);
    expect(result.current.total).toBe(2);
    expect(result.current.threaded).toBe(false);
    expect(mockView).toHaveBeenCalledTimes(3);
    expect(mockView.mock.calls[0]?.[1]).toMatchObject({
      filters: [{ searchBy: 'subject', searchInput: 'invoice' }],
      sortingAttributes: { dry: 1 },
    });
  });

  it('asks for nothing while it has no folders', async () => {
    mockView.mockClear();
    const { result } = await renderHook(() => useAllFoldersList(null, { ...NO_FILTERS, text: 'invoice' }), { wrapper });
    expect(result.current.rows).toEqual([]);
    expect(result.current.isLoading).toBe(false);
    expect(mockView).not.toHaveBeenCalled();
  });
});
