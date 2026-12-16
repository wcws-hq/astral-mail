/**
 * The outbox: messages that could not be sent because the device was offline. Pure state machine, no storage and no network.
 *
 *   waiting  -> sending   (it is next in line and the device is online, or the person pressed Send now)
 *   sending  -> sent      (the item leaves the outbox)
 *   sending  -> waiting   (the connection dropped again: nothing is lost, it tries again later)
 *   sending  -> failed    (the server refused it: the reason is kept for the person)
 *   failed   -> sending   (Send now)
 *   waiting | failed -> editing -> removed (the composer took it over; it leaves once saved or sent)
 *
 * An item that was "sending" or "editing" when the app was closed becomes "failed" with a plain note: nobody can tell
 * whether the server got it, so it is never sent again on its own.
 */
import type { DraftRef } from '../api';
import { formatAddress, parseAddress } from '../messages';

export type OutboxState = 'waiting' | 'sending' | 'failed' | 'editing';

/** The fields the composer sends to SOGo (compose-model savePayload). */
export interface OutboxPayload {
  from: string;
  replyTo?: string | undefined;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  priority: number;
  receipt: boolean;
  isHTML: boolean;
  text: string;
  sign: false;
  encrypt: false;
}

export interface OutboxItem {
  id: string;
  createdAt: number;
  state: OutboxState;
  /** How many times a send was started. */
  attempts: number;
  /** Why it failed, or why it is waiting. */
  error?: string;
  payload: OutboxPayload;
  /** The server draft that already holds this message, when there is one (a held send that lost its connection). */
  draft?: DraftRef;
  /** The files on that draft, for the editor. Empty without a draft: attachments cannot be queued offline. */
  attachments: { filename: string; size: number }[];
}

export interface OutboxInput {
  payload: OutboxPayload;
  draft?: DraftRef | undefined;
  attachments?: { filename: string; size: number }[];
}

export const INTERRUPTED_SENDING =
  'The app closed while this message was being sent. Check your Sent folder before sending it again.';
export const INTERRUPTED_EDITING = 'Editing was interrupted. Send it again or edit it.';

const STATES: readonly OutboxState[] = ['waiting', 'sending', 'failed', 'editing'];

export function newOutboxId(now: number = Date.now(), random: () => number = Math.random): string {
  return `o${now.toString(36)}${Math.floor(random() * 36 ** 6)
    .toString(36)
    .padStart(6, '0')}`;
}

const change = (items: OutboxItem[], id: string, patch: (item: OutboxItem) => OutboxItem): OutboxItem[] =>
  items.map((item) => (item.id === id ? patch(item) : item));

export function enqueue(items: OutboxItem[], input: OutboxInput, now: number, id: string): OutboxItem[] {
  const item: OutboxItem = {
    id,
    createdAt: now,
    state: 'waiting',
    attempts: 0,
    payload: input.payload,
    attachments: input.attachments ?? [],
    ...(input.draft ? { draft: input.draft } : {}),
  };
  return [...items, item];
}

/** Waiting or failed items start sending. Anything else is left alone. */
export function markSending(items: OutboxItem[], id: string): OutboxItem[] {
  return change(items, id, (item) =>
    item.state === 'waiting' || item.state === 'failed'
      ? { ...item, error: undefined, state: 'sending', attempts: item.attempts + 1 }
      : item,
  );
}

/** The connection dropped (or the session ended) while sending: the item waits again, nothing is counted against it. */
export function markWaiting(items: OutboxItem[], id: string): OutboxItem[] {
  return change(items, id, (item) =>
    item.state === 'sending' ? { ...item, error: undefined, state: 'waiting' } : item,
  );
}

export function markFailed(items: OutboxItem[], id: string, error: string): OutboxItem[] {
  return change(items, id, (item) => (item.state === 'sending' ? { ...item, state: 'failed', error } : item));
}

/** A failed item goes back in line (Send now while offline). */
export function markRetry(items: OutboxItem[], id: string): OutboxItem[] {
  return change(items, id, (item) =>
    item.state === 'failed' ? { ...item, error: undefined, state: 'waiting' } : item,
  );
}

/** The composer took the item. Only an item that is not on its way can be edited. */
export function markEditing(items: OutboxItem[], id: string): OutboxItem[] {
  return change(items, id, (item) =>
    item.state === 'waiting' || item.state === 'failed' ? { ...item, error: undefined, state: 'editing' } : item,
  );
}

export const removeItem = (items: OutboxItem[], id: string): OutboxItem[] => items.filter((item) => item.id !== id);

/** The item to send next: the oldest waiting one, and none while another is on its way. */
export function nextToSend(items: OutboxItem[]): OutboxItem | undefined {
  if (items.some((item) => item.state === 'sending')) return undefined;
  return items.filter((item) => item.state === 'waiting').sort((a, b) => a.createdAt - b.createdAt)[0];
}

/** What a saved list means after the app was closed: see the note at the top. */
export function recover(items: OutboxItem[]): OutboxItem[] {
  return items.map((item) => {
    if (item.state === 'sending') return { ...item, state: 'failed', error: INTERRUPTED_SENDING };
    if (item.state === 'editing') return { ...item, state: 'failed', error: INTERRUPTED_EDITING };
    return item;
  });
}

const strings = (value: unknown): string[] | null =>
  Array.isArray(value) && (value as unknown[]).every((entry) => typeof entry === 'string') ? (value as string[]) : null;

/** The saved JSON as usable items: anything malformed is dropped. */
export function normalizeItems(raw: unknown): OutboxItem[] {
  if (!Array.isArray(raw)) return [];
  const out: OutboxItem[] = [];
  const seen: Record<string, true> = {};
  for (const entry of raw as unknown[]) {
    if (typeof entry !== 'object' || entry === null) continue;
    const item = entry as Record<string, unknown>;
    const payload = item.payload as Record<string, unknown> | null | undefined;
    const to = strings(payload?.to);
    const cc = strings(payload?.cc);
    const bcc = strings(payload?.bcc);
    if (
      typeof item.id !== 'string' ||
      Object.hasOwn(seen, item.id) ||
      typeof item.createdAt !== 'number' ||
      !STATES.includes(item.state as OutboxState) ||
      !payload ||
      !to ||
      !cc ||
      !bcc ||
      typeof payload.from !== 'string' ||
      typeof payload.subject !== 'string' ||
      typeof payload.text !== 'string'
    )
      continue;
    seen[item.id] = true;
    out.push({
      id: item.id,
      createdAt: item.createdAt,
      state: item.state as OutboxState,
      attempts: typeof item.attempts === 'number' ? item.attempts : 0,
      ...(typeof item.error === 'string' ? { error: item.error } : {}),
      payload: {
        from: payload.from,
        replyTo: typeof payload.replyTo === 'string' ? payload.replyTo : undefined,
        to,
        cc,
        bcc,
        subject: payload.subject,
        priority: typeof payload.priority === 'number' ? payload.priority : 3,
        receipt: payload.receipt === true,
        isHTML: payload.isHTML === true,
        text: payload.text,
        sign: false,
        encrypt: false,
      },
      ...(item.draft && typeof item.draft === 'object' ? { draft: item.draft as DraftRef } : {}),
      attachments: Array.isArray(item.attachments)
        ? (item.attachments as { filename?: unknown; size?: unknown }[])
            .filter((file) => typeof file.filename === 'string')
            .map((file) => ({ filename: String(file.filename), size: Number(file.size) || 0 }))
        : [],
    });
  }
  return out;
}

export const canSendNow = (item: OutboxItem): boolean => item.state === 'waiting' || item.state === 'failed';
export const canEdit = (item: OutboxItem): boolean => item.state === 'waiting' || item.state === 'failed';
export const canDelete = (item: OutboxItem): boolean => item.state !== 'sending';

export interface ItemView {
  /** "Waiting", "Sending", "Failed" or "Being edited". */
  label: string;
  detail: string;
  tone: 'neutral' | 'accent' | 'danger';
}

/** What the outbox shows for an item. `offline` changes the words for a waiting item. */
export function describeItem(item: OutboxItem, offline: boolean): ItemView {
  switch (item.state) {
    case 'sending':
      return { label: 'Sending', detail: 'Sending now.', tone: 'accent' };
    case 'failed':
      return { label: 'Failed', detail: item.error ?? 'The message could not be sent.', tone: 'danger' };
    case 'editing':
      return { label: 'Being edited', detail: 'It is open in the composer.', tone: 'neutral' };
    case 'waiting':
      return {
        label: 'Waiting',
        detail: offline ? 'It will be sent when you are back online.' : 'It is next in line.',
        tone: 'neutral',
      };
  }
}

/** "Ana, Ben and 2 more" for the recipients line. */
export function recipientsLine(payload: Pick<OutboxPayload, 'to' | 'cc' | 'bcc'>, shown = 2): string {
  const all = [...payload.to, ...payload.cc, ...payload.bcc].map((entry) => {
    const address = parseAddress(entry);
    return address.name || address.email || formatAddress(address);
  });
  if (all.length === 0) return 'No recipients';
  if (all.length <= shown) return all.join(', ');
  return `${all.slice(0, shown).join(', ')} and ${all.length - shown} more`;
}

/** The line the screen reader hears for one item. */
export function itemLabel(item: OutboxItem, offline: boolean): string {
  const view = describeItem(item, offline);
  const subject = item.payload.subject.trim() === '' ? 'No subject' : item.payload.subject;
  return `${subject}, to ${recipientsLine(item.payload)}. ${view.label}. ${view.detail}`;
}

/** A sentence for the entry point: "2 messages in the outbox". Empty when there is none. */
export function outboxSummary(items: OutboxItem[]): string {
  if (items.length === 0) return '';
  return `${items.length} ${items.length === 1 ? 'message' : 'messages'} in the outbox`;
}
