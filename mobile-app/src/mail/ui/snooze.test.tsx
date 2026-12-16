import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { buildFolderTree } from '../folders';
import { row, sampleRoots } from './fixtures';
import { snoozableRows, useSnooze } from './snooze';

const mockRequest = jest.fn<Promise<unknown>, [string, { method?: string; json?: unknown }?]>();
const mockPost = jest.fn<Promise<unknown>, unknown[]>();
jest.mock('@/core/runtime', () => ({ getApi: () => ({ request: mockRequest, sogo: { post: mockPost } }) }));

const mockMove = jest.fn<Promise<unknown>, unknown[]>();
const mockView = jest.fn<Promise<unknown>, unknown[]>();
const mockSource = jest.fn<Promise<unknown>, unknown[]>();
jest.mock('../api', () => ({
  moveMessages: (...args: unknown[]) => mockMove(...args),
  viewFolder: (...args: unknown[]) => mockView(...args),
  viewSource: (...args: unknown[]) => mockSource(...args),
}));

const SOURCE = 'From: Ada <ada@example.com>\r\nSubject: Subject 1\r\nMessage-ID: <abc@example.com>\r\n\r\nbody';
const AT = Date.now() + 3_600_000 * 20;

const withSnoozed = () =>
  buildFolderTree('0', {
    mailboxes: [
      { path: 'INBOX', type: 'inbox', name: 'INBOX', flags: [], subscribed: true, children: [] },
      { path: 'Snoozed', type: 'folder', name: 'Snoozed', flags: [], subscribed: true, children: [] },
    ],
  });

async function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = await renderHook(() => useSnooze(), { wrapper });
  return result.current;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSource.mockResolvedValue(SOURCE);
  mockMove.mockResolvedValue({});
  mockPost.mockResolvedValue({});
  mockView.mockResolvedValueOnce({ uids: [7] }).mockResolvedValue({ uids: [9, 7] });
  mockRequest.mockImplementation((_path, options) => Promise.resolve(options?.method === 'POST' ? { id: 'job1' } : {}));
});

describe('snooze', () => {
  it('registers the reminder before it moves the message, and tells the server where it landed', async () => {
    const snooze = await setup();
    await snooze([row(1)], AT, withSnoozed());

    const calls = mockRequest.mock.calls.map(([path, options]) => `${options?.method ?? 'GET'} ${path}`);
    expect(calls[0]).toBe('POST /api/reminders');
    expect(mockMove).toHaveBeenCalledWith({ accountId: '0', path: 'INBOX' }, [1], '/0/folderSnoozed');
    expect(mockMove.mock.invocationCallOrder[0]).toBeGreaterThan(mockRequest.mock.invocationCallOrder[0] ?? 0);
    const body = mockRequest.mock.calls[0]?.[1];
    expect(body?.json).toMatchObject({
      kind: 'snooze',
      folder: 'INBOX',
      messageId: '<abc@example.com>',
      snoozed: { path: 'Snoozed' },
    });
    expect(calls).toContain('PATCH /api/reminders/job1');
    expect(mockRequest).toHaveBeenCalledWith('/api/reminders/job1', {
      method: 'PATCH',
      json: { action: 'locate', uid: 9 },
    });
  });

  it('withdraws the reminder when the move fails, so nothing is left to bring back', async () => {
    mockMove.mockRejectedValue(new Error('no'));
    const snooze = await setup();
    await expect(snooze([row(1)], AT, withSnoozed())).rejects.toThrow('no');
    expect(mockRequest).toHaveBeenCalledWith('/api/reminders/job1', { method: 'DELETE' });
  });

  it('moves nothing when the reminder cannot be registered', async () => {
    mockRequest.mockRejectedValue(new Error('refused'));
    const snooze = await setup();
    await expect(snooze([row(1)], AT, withSnoozed())).rejects.toThrow('refused');
    expect(mockMove).not.toHaveBeenCalled();
  });

  it('creates the Snoozed folder the first time', async () => {
    const snooze = await setup();
    await snooze([row(1)], AT, sampleRoots());
    expect(mockPost).toHaveBeenCalledWith(['Mail', '0', 'createFolder'], { name: 'Snoozed' });
    expect(mockMove).toHaveBeenCalledWith({ accountId: '0', path: 'INBOX' }, [1], '/0/folderSnoozed');
  });
});

describe('snoozableRows', () => {
  it('leaves out drafts and the Snoozed folder', () => {
    const roots = sampleRoots();
    const byId = new Map([...roots, ...withSnoozed()].map((node) => [node.id, node] as const));
    const inbox = row(1);
    const draft = { ...row(2), folderId: '0/folderDrafts' };
    const snoozed = { ...row(3), folderId: '0/folderSnoozed' };
    expect(snoozableRows([inbox, draft, snoozed], byId).map((entry) => entry.entry.uid)).toEqual([1]);
  });
});
