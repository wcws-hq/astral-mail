/**
 * The offline outbox. Messages that could not be sent for lack of a connection are kept in the device's key-value store
 * (KV_KEYS.outbox, wiped on sign-out) and sent one at a time, oldest first, when the server can be reached again. The
 * rules of the states are in outbox-model.ts; this file stores, sends and announces.
 */
import { useEffect } from 'react';
import { AccessibilityInfo } from 'react-native';
import { create } from 'zustand';
import { useSession } from '@/auth/session-store';
import { isOffline, useConnectivity } from '@/core/connectivity';
import { SessionEndedError, isOfflineError } from '@/core/errors';
import { KV_KEYS, kv } from '@/core/kv';
import { queryClient } from '@/core/query';
import { toast, toastError } from '@/ui';
import { startNewDraft, type DraftRef } from '../api';
import { mailKeys } from '../keys';
import {
  enqueue,
  markEditing,
  markFailed,
  markRetry,
  markSending,
  markWaiting,
  newOutboxId,
  nextToSend,
  normalizeItems,
  recover,
  removeItem,
  type OutboxInput,
  type OutboxItem,
} from './outbox-model';
import { describeSendError, saveAndSend } from './send';

interface OutboxStore {
  items: OutboxItem[];
  /** Adds a message and tries to send it when the server can be reached. Returns its id. */
  add: (input: OutboxInput) => string;
  /** Send now: a failed item goes back in line and everything waiting is tried. */
  sendNow: (id: string) => void;
  remove: (id: string) => void;
  /** The composer takes an item. False when it is on its way and cannot be edited. */
  beginEdit: (id: string) => boolean;
}

const load = (): OutboxItem[] => recover(normalizeItems(kv.getJson<unknown>(KV_KEYS.outbox, [])));

function save(items: OutboxItem[]): void {
  if (items.length === 0) kv.remove(KV_KEYS.outbox);
  else kv.setJson(KV_KEYS.outbox, items);
}

export const useOutbox = create<OutboxStore>((set, get) => {
  const commit = (items: OutboxItem[]): void => {
    save(items);
    set({ items });
  };
  return {
    items: load(),
    add: (input) => {
      const id = newOutboxId();
      commit(enqueue(get().items, input, Date.now(), id));
      void processOutbox();
      return id;
    },
    sendNow: (id) => {
      commit(markRetry(get().items, id));
      if (isOffline()) {
        toast('You are offline. The message will be sent when you are back online.');
        return;
      }
      void processOutbox();
    },
    remove: (id) => {
      commit(removeItem(get().items, id));
    },
    beginEdit: (id) => {
      const before = get().items.find((item) => item.id === id);
      if (!before) return false;
      commit(markEditing(get().items, id));
      return get().items.find((item) => item.id === id)?.state === 'editing';
    },
  };
});

/** How many messages are in the outbox, for a badge or banner on other screens. Also starts the retries. */
export function useOutboxCount(): number {
  useEffect(() => {
    startOutbox();
  }, []);
  return useOutbox((state) => state.items.length);
}

function announce(message: string): void {
  AccessibilityInfo.announceForAccessibility(message);
}

/** Creates (or reuses) the draft, saves the message into it and sends it. */
async function deliver(item: OutboxItem): Promise<void> {
  if (item.draft) {
    try {
      await saveAndSend(item.draft, item.payload);
      return;
    } catch (error) {
      // The draft may be gone from the server: only a lost connection or session is final; anything else starts a new draft.
      if (isOfflineError(error) || error instanceof SessionEndedError) throw error;
    }
  }
  const draft: DraftRef | null = await startNewDraft('0');
  if (!draft) throw new Error('The server did not start a draft.');
  await saveAndSend(draft, item.payload);
}

/** `again` is set by a call that arrives while a run is in progress. */
const run: { current: Promise<void> | null; again: boolean } = { current: null, again: false };

/**
 * Sends the waiting messages one by one while the server can be reached. A call made while the outbox is already being worked
 * through joins that run and makes it look once more, so a message added or a connection that returned in the meantime is
 * not missed.
 */
export function processOutbox(): Promise<void> {
  if (run.current) {
    run.again = true;
    return run.current;
  }
  run.current = work().finally(() => {
    run.current = null;
  });
  return run.current;
}

const wasAsked = (): boolean => run.again;

async function work(): Promise<void> {
  do {
    run.again = false;
    await pass();
  } while (wasAsked());
}

async function pass(): Promise<void> {
  const store = useOutbox;
  const apply = (change: (items: OutboxItem[]) => OutboxItem[]): void => {
    const items = change(store.getState().items);
    save(items);
    store.setState({ items });
  };
  while (!isOffline() && useSession.getState().status === 'signed-in') {
    const item = nextToSend(store.getState().items);
    if (!item) break;
    apply((items) => markSending(items, item.id));
    announce('Sending a message from the outbox.');
    try {
      await deliver(item);
    } catch (error) {
      if (isOfflineError(error) || error instanceof SessionEndedError) {
        apply((items) => markWaiting(items, item.id));
        break;
      }
      const reason = describeSendError(error);
      apply((items) => markFailed(items, item.id, reason));
      toastError(`A message in the outbox could not be sent. ${reason}`);
      continue;
    }
    apply((items) => removeItem(items, item.id));
    toast('Message sent');
    void queryClient.invalidateQueries({ queryKey: mailKeys.lists() });
  }
}

let started = false;

/**
 * Starts the automatic retries: when the connection returns, and when a person signs in. Safe to call more than once. When the
 * session ends the in-memory list is dropped (the stored copy is wiped by sign-out).
 */
export function startOutbox(): void {
  if (started) return;
  started = true;
  useConnectivity.subscribe((state, previous) => {
    if (previous.offline && !state.offline) void processOutbox();
  });
  useSession.subscribe((state, previous) => {
    if (state.status === previous.status) return;
    if (state.status === 'signed-in') {
      useOutbox.setState({ items: load() });
      void processOutbox();
    } else {
      useOutbox.setState({ items: [] });
    }
  });
  void processOutbox();
}
