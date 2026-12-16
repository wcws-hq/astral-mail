import { must } from '../test-support';
import {
  INTERRUPTED_EDITING,
  INTERRUPTED_SENDING,
  canDelete,
  canEdit,
  canSendNow,
  describeItem,
  enqueue,
  itemLabel,
  markEditing,
  markFailed,
  markRetry,
  markSending,
  markWaiting,
  newOutboxId,
  nextToSend,
  normalizeItems,
  outboxSummary,
  recipientsLine,
  recover,
  removeItem,
  type OutboxItem,
  type OutboxPayload,
} from './outbox-model';

const payload: OutboxPayload = {
  from: 'Me <me@x.com>',
  to: ['Ana <ana@x.com>', 'ben@x.com'],
  cc: [],
  bcc: [],
  subject: 'Plan',
  priority: 3,
  receipt: false,
  isHTML: false,
  text: 'Hello',
  sign: false,
  encrypt: false,
};

const item = (id: string, createdAt: number, extra: Partial<OutboxItem> = {}): OutboxItem => ({
  id,
  createdAt,
  state: 'waiting',
  attempts: 0,
  payload,
  attachments: [],
  ...extra,
});

describe('outbox state machine', () => {
  it('starts waiting', () => {
    const items = enqueue([], { payload }, 5, 'o1');
    expect(items).toEqual([{ id: 'o1', createdAt: 5, state: 'waiting', attempts: 0, payload, attachments: [] }]);
  });

  it('keeps the draft reference and the files of an item that has them', () => {
    const draft = { accountId: '0', mailboxPath: 'Drafts', draftId: 'd1' };
    const [first] = enqueue([], { payload, draft, attachments: [{ filename: 'a.pdf', size: 3 }] }, 5, 'o1');
    expect(first).toMatchObject({ draft, attachments: [{ filename: 'a.pdf', size: 3 }] });
  });

  it('goes waiting, sending, then leaves when it is sent', () => {
    let items = enqueue([], { payload }, 1, 'o1');
    items = markSending(items, 'o1');
    expect(items[0]).toMatchObject({ state: 'sending', attempts: 1 });
    expect(removeItem(items, 'o1')).toEqual([]);
  });

  it('waits again, uncounted, when the connection drops while sending', () => {
    let items = markSending(enqueue([], { payload }, 1, 'o1'), 'o1');
    items = markWaiting(items, 'o1');
    expect(items[0]).toMatchObject({ state: 'waiting', attempts: 1 });
    expect(items[0]?.error).toBeUndefined();
  });

  it('keeps the reason of a failure and can go again', () => {
    let items = markSending(enqueue([], { payload }, 1, 'o1'), 'o1');
    items = markFailed(items, 'o1', 'No such recipient.');
    expect(items[0]).toMatchObject({ state: 'failed', error: 'No such recipient.' });
    expect(canSendNow(must(items[0]))).toBe(true);
    items = markRetry(items, 'o1');
    expect(items[0]).toMatchObject({ state: 'waiting' });
    expect(items[0]?.error).toBeUndefined();
    expect(markSending(markFailed(markSending(items, 'o1'), 'o1', 'x'), 'o1')[0]).toMatchObject({
      state: 'sending',
      attempts: 3,
    });
  });

  it('only fails or waits an item that is sending', () => {
    const items = enqueue([], { payload }, 1, 'o1');
    expect(markFailed(items, 'o1', 'x')).toEqual(items);
    expect(markWaiting(items, 'o1')).toEqual(items);
    expect(markRetry(items, 'o1')).toEqual(items);
  });

  it('cannot take an item for editing while it is on its way', () => {
    const sending = markSending(enqueue([], { payload }, 1, 'o1'), 'o1');
    expect(markEditing(sending, 'o1')[0]?.state).toBe('sending');
    const editing = markEditing(enqueue([], { payload }, 1, 'o1'), 'o1');
    expect(editing[0]?.state).toBe('editing');
    expect(canEdit(must(editing[0]))).toBe(false);
    expect(canSendNow(must(editing[0]))).toBe(false);
    expect(canDelete(must(editing[0]))).toBe(true);
    expect(canDelete(must(sending[0]))).toBe(false);
  });

  it('sends the oldest waiting item, one at a time', () => {
    const items = [item('b', 20), item('a', 10), item('c', 30, { state: 'failed' })];
    expect(nextToSend(items)?.id).toBe('a');
    expect(nextToSend([item('a', 10, { state: 'sending' }), item('b', 20)])).toBeUndefined();
    expect(nextToSend([item('c', 30, { state: 'failed' }), item('d', 5, { state: 'editing' })])).toBeUndefined();
    expect(nextToSend([])).toBeUndefined();
  });

  it('never sends again on its own what was sending or being edited when the app closed', () => {
    const items = recover([
      item('a', 1, { state: 'sending' }),
      item('b', 2, { state: 'editing' }),
      item('c', 3),
      item('d', 4, { state: 'failed', error: 'x' }),
    ]);
    expect(items.map((entry) => entry.state)).toEqual(['failed', 'failed', 'waiting', 'failed']);
    expect(items[0]?.error).toBe(INTERRUPTED_SENDING);
    expect(items[1]?.error).toBe(INTERRUPTED_EDITING);
    expect(nextToSend(items)?.id).toBe('c');
  });
});

describe('normalizeItems', () => {
  it('reads what was saved', () => {
    const saved = JSON.parse(JSON.stringify([item('a', 1, { error: 'x', attempts: 2 })])) as unknown;
    expect(normalizeItems(saved)).toEqual([item('a', 1, { error: 'x', attempts: 2 })]);
  });

  it('drops malformed and repeated entries and fills small gaps', () => {
    const list = normalizeItems([
      item('a', 1),
      item('a', 2),
      { id: 'b', createdAt: 1, state: 'weird', payload },
      { id: 'c', createdAt: 1, state: 'waiting', payload: { ...payload, to: 'ana@x.com' } },
      { id: 'd', createdAt: 1, state: 'waiting', payload: { ...payload, text: 5 } },
      { id: 'e', createdAt: 'now', state: 'waiting', payload },
      null,
      7,
      {
        id: 'f',
        createdAt: 1,
        state: 'failed',
        payload: { from: 'a', to: [], cc: [], bcc: [], subject: '', text: '' },
      },
    ]);
    expect(list.map((entry) => entry.id)).toEqual(['a', 'f']);
    expect(list[1]?.payload).toMatchObject({ priority: 3, receipt: false, isHTML: false, sign: false, encrypt: false });
    expect(normalizeItems('nope')).toEqual([]);
  });
});

describe('words', () => {
  it('describes each state', () => {
    expect(describeItem(item('a', 1), true)).toEqual({
      label: 'Waiting',
      detail: 'It will be sent when you are back online.',
      tone: 'neutral',
    });
    expect(describeItem(item('a', 1), false).detail).toBe('It is next in line.');
    expect(describeItem(item('a', 1, { state: 'sending' }), false)).toMatchObject({ label: 'Sending', tone: 'accent' });
    expect(describeItem(item('a', 1, { state: 'failed', error: 'Mailbox full.' }), false)).toEqual({
      label: 'Failed',
      detail: 'Mailbox full.',
      tone: 'danger',
    });
    expect(describeItem(item('a', 1, { state: 'failed' }), false).detail).toBe('The message could not be sent.');
    expect(describeItem(item('a', 1, { state: 'editing' }), false).label).toBe('Being edited');
  });

  it('lists recipients by name', () => {
    expect(recipientsLine(payload)).toBe('Ana, ben@x.com');
    expect(recipientsLine({ ...payload, cc: ['c@x.com'], bcc: ['d@x.com'] })).toBe('Ana, ben@x.com and 2 more');
    expect(recipientsLine({ to: [], cc: [], bcc: [] })).toBe('No recipients');
  });

  it('gives a screen reader one sentence per item', () => {
    expect(itemLabel(item('a', 1, { state: 'failed', error: 'Mailbox full.' }), false)).toBe(
      'Plan, to Ana, ben@x.com. Failed. Mailbox full.',
    );
    expect(itemLabel(item('a', 1, { payload: { ...payload, subject: ' ' } }), true)).toContain('No subject');
  });

  it('summarizes the outbox', () => {
    expect(outboxSummary([])).toBe('');
    expect(outboxSummary([item('a', 1)])).toBe('1 message in the outbox');
    expect(outboxSummary([item('a', 1), item('b', 2)])).toBe('2 messages in the outbox');
  });

  it('makes distinct ids', () => {
    expect(newOutboxId(1, () => 0.1)).not.toBe(newOutboxId(1, () => 0.2));
    expect(newOutboxId().startsWith('o')).toBe(true);
  });
});
