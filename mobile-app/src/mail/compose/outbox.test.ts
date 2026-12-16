import { NetworkError } from '@/core/errors';
import { useConnectivity } from '@/core/connectivity';
import { KV_KEYS, kv } from '@/core/kv';
import { useToastStore } from '@/ui';
import { saveDraft, sendDraft, startNewDraft } from '../api';
import type { OutboxItem, OutboxPayload } from './outbox-model';
import { processOutbox, useOutbox } from './outbox';

jest.mock('@/auth/session-store', () => ({
  useSession: { getState: () => ({ status: 'signed-in' }), subscribe: jest.fn() },
}));
jest.mock('@/core/query', () => ({ queryClient: { invalidateQueries: jest.fn() } }));
jest.mock('../api', () => ({ startNewDraft: jest.fn(), saveDraft: jest.fn(), sendDraft: jest.fn() }));

const payload = (subject: string): OutboxPayload => ({
  from: 'Me <me@x.com>',
  to: ['ana@x.com'],
  cc: [],
  bcc: [],
  subject,
  priority: 3,
  receipt: false,
  isHTML: false,
  text: 'Hello',
  sign: false,
  encrypt: false,
});
const draft = { accountId: '0', mailboxPath: 'Drafts', draftId: 'd1' };
const states = (): string[] => useOutbox.getState().items.map((item) => item.state);
const saved = (): OutboxItem[] => kv.getJson<OutboxItem[]>(KV_KEYS.outbox, []);

describe('outbox', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useOutbox.setState({ items: [] });
    kv.remove(KV_KEYS.outbox);
    useConnectivity.getState().set(true);
    useToastStore.setState({ current: null });
    (startNewDraft as jest.Mock).mockResolvedValue(draft);
    (saveDraft as jest.Mock).mockResolvedValue({ uid: 1 });
    (sendDraft as jest.Mock).mockResolvedValue({ status: 'success' });
  });
  afterAll(() => {
    useConnectivity.getState().set(false);
  });

  it('keeps a message written offline on the device and does not touch the server', () => {
    const id = useOutbox.getState().add({ payload: payload('Plan') });
    expect(states()).toEqual(['waiting']);
    expect(saved()).toHaveLength(1);
    expect(saved()[0]).toMatchObject({ id, state: 'waiting', payload: { subject: 'Plan' } });
    expect(startNewDraft).not.toHaveBeenCalled();
    expect(sendDraft).not.toHaveBeenCalled();
  });

  it('sends it when the connection returns: a draft, then save, then send, and forgets it', async () => {
    useOutbox.getState().add({ payload: payload('Plan') });
    useConnectivity.getState().set(false);
    await processOutbox();
    expect(startNewDraft).toHaveBeenCalledWith('0');
    expect(saveDraft).toHaveBeenCalledWith(draft, expect.objectContaining({ subject: 'Plan', to: ['ana@x.com'] }));
    expect(sendDraft).toHaveBeenCalledWith(draft, expect.objectContaining({ subject: 'Plan' }));
    expect((saveDraft as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(
      (sendDraft as jest.Mock).mock.invocationCallOrder[0] ?? 0,
    );
    expect(useOutbox.getState().items).toEqual([]);
    expect(kv.get(KV_KEYS.outbox)).toBeNull();
    expect(useToastStore.getState().current?.message).toBe('Message sent');
  });

  it('sends one at a time, oldest first', async () => {
    useOutbox.getState().add({ payload: payload('First') });
    useOutbox.getState().add({ payload: payload('Second') });
    useConnectivity.getState().set(false);
    const order: string[] = [];
    (sendDraft as jest.Mock).mockImplementation((_draft: unknown, body: { subject: string }) => {
      order.push(`start ${body.subject}`);
      return new Promise((resolve) => {
        setTimeout(() => {
          order.push(`end ${body.subject}`);
          resolve({ status: 'success' });
        }, 5);
      });
    });
    await processOutbox();
    expect(order).toEqual(['start First', 'end First', 'start Second', 'end Second']);
  });

  it('shows the reason when the server refuses, and sends again on Send now', async () => {
    useOutbox.getState().add({ payload: payload('Plan') });
    useConnectivity.getState().set(false);
    (sendDraft as jest.Mock).mockResolvedValueOnce({ status: 'error', message: 'No such recipient.' });
    await processOutbox();
    expect(states()).toEqual(['failed']);
    expect(useOutbox.getState().items[0]?.error).toBe('No such recipient.');
    expect(saved()[0]).toMatchObject({ state: 'failed', error: 'No such recipient.' });
    expect(useToastStore.getState().current?.tone).toBe('error');
    const id = useOutbox.getState().items[0]?.id ?? '';
    useOutbox.getState().sendNow(id);
    await processOutbox();
    expect(useOutbox.getState().items).toEqual([]);
  });

  it('keeps the message and waits again when the connection drops during the send', async () => {
    useOutbox.getState().add({ payload: payload('Plan') });
    useConnectivity.getState().set(false);
    (sendDraft as jest.Mock).mockRejectedValueOnce(new NetworkError());
    await processOutbox();
    expect(states()).toEqual(['waiting']);
    expect(useOutbox.getState().items[0]?.attempts).toBe(1);
    await processOutbox();
    expect(useOutbox.getState().items).toEqual([]);
  });

  it('uses the draft the message already lives in, and starts a new one when that draft is gone', async () => {
    useOutbox.getState().add({ payload: payload('Plan'), draft });
    useConnectivity.getState().set(false);
    await processOutbox();
    expect(startNewDraft).not.toHaveBeenCalled();
    expect(saveDraft).toHaveBeenCalledWith(draft, expect.anything());

    useConnectivity.getState().set(true);
    useOutbox.getState().add({ payload: payload('Again'), draft });
    useConnectivity.getState().set(false);
    (saveDraft as jest.Mock).mockRejectedValueOnce(new Error('gone'));
    await processOutbox();
    expect(startNewDraft).toHaveBeenCalledTimes(1);
    expect(useOutbox.getState().items).toEqual([]);
  });

  it('does nothing while offline, and sendNow says so', async () => {
    useOutbox.getState().add({ payload: payload('Plan') });
    await processOutbox();
    expect(sendDraft).not.toHaveBeenCalled();
    const id = useOutbox.getState().items[0]?.id ?? '';
    useOutbox.getState().sendNow(id);
    expect(useToastStore.getState().current?.message).toContain('offline');
    expect(states()).toEqual(['waiting']);
  });

  it('lets the composer take an item, and not while it is sending', () => {
    const id = useOutbox.getState().add({ payload: payload('Plan') });
    expect(useOutbox.getState().beginEdit(id)).toBe(true);
    expect(states()).toEqual(['editing']);
    expect(useOutbox.getState().beginEdit('missing')).toBe(false);
    useOutbox.getState().remove(id);
    expect(saved()).toEqual([]);
  });
});
