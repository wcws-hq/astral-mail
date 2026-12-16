/**
 * Things you do to messages: read, star, archive, delete, move, report spam. Each one updates the lists on screen at
 * once and then asks SOGo; when SOGo refuses, the lists are loaded again so the screen tells the truth.
 */
import { useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import { describeError } from '@/core/errors';
import { toastError } from '@/ui';
import { copyMessages, deleteMessages, markJunk, moveMessages, setFlag, type MailboxRef } from './api';
import { findArchive, junkFolder, type FolderNode } from './folders';
import { mailKeys } from './keys';
import type { MessageSummary } from './messages';
import { rowKey, type Page, type PageParam } from './message-list';
import { destinationFolder, mailboxId } from './paths';
import { FLAG_FLAGGED, FLAG_SEEN } from './query';

/** A message the action applies to. */
export interface MessageItem {
  ref: MailboxRef;
  uid: number;
}

type ListData = InfiniteData<Page, PageParam | null>;

const folderOf = (item: MessageItem): string => mailboxId(item.ref.accountId, item.ref.path);

/** The list row key of a message: the same text `rowKey` gives for the row that shows it. */
export const messageKey = (item: MessageItem): string => rowKey(folderOf(item), item.uid);

/** Items grouped by folder: SOGo's calls take one folder at a time. */
export function groupByFolder(items: readonly MessageItem[]): { ref: MailboxRef; uids: number[] }[] {
  const groups = new Map<string, { ref: MailboxRef; uids: number[] }>();
  for (const item of items) {
    const key = folderOf(item);
    const group = groups.get(key) ?? { ref: item.ref, uids: [] };
    group.uids.push(item.uid);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function updateLists(client: QueryClient, update: (data: ListData) => ListData): void {
  for (const [key, data] of client.getQueriesData<ListData>({ queryKey: mailKeys.lists() })) {
    if (data) client.setQueryData<ListData>(key, update(data));
  }
}

/** Takes the messages out of every cached list. */
export function removeFromLists(client: QueryClient, items: readonly MessageItem[]): void {
  const gone = new Set(items.map((item) => rowKey(folderOf(item), item.uid)));
  updateLists(client, (data) => ({
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      entries: page.entries ? page.entries.filter((entry) => !gone.has(rowKey(entry.folderId, entry.uid))) : null,
      messages: Object.fromEntries(Object.entries(page.messages).filter(([key]) => !gone.has(key))),
    })),
  }));
}

/** Changes fields of the messages in every cached list. */
export function patchInLists(client: QueryClient, items: readonly MessageItem[], patch: Partial<MessageSummary>): void {
  const keys = new Set(items.map((item) => rowKey(folderOf(item), item.uid)));
  updateLists(client, (data) => ({
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      messages: Object.fromEntries(
        Object.entries(page.messages).map(([key, message]) => [
          key,
          keys.has(key) ? { ...message, ...patch } : message,
        ]),
      ),
    })),
  }));
}

export interface MessageActions {
  setRead: (items: readonly MessageItem[], read: boolean) => Promise<void>;
  setStarred: (items: readonly MessageItem[], starred: boolean) => Promise<void>;
  /** Moves to the Archive folder. Returns false (with a message) when the mailbox has none. */
  archive: (items: readonly MessageItem[], roots: FolderNode[]) => Promise<boolean>;
  /** Moves to the trash; in the trash itself the messages are deleted for good. False when SOGo refused. */
  trash: (items: readonly MessageItem[], options?: { permanent?: boolean }) => Promise<boolean>;
  /** False when there is no Spam folder or SOGo refused. */
  junk: (items: readonly MessageItem[], junk: boolean, roots: FolderNode[]) => Promise<boolean>;
  /** False when SOGo refused. */
  moveTo: (items: readonly MessageItem[], destination: FolderNode) => Promise<boolean>;
  copyTo: (items: readonly MessageItem[], destination: FolderNode) => Promise<void>;
}

export function useMessageActions(): MessageActions {
  const client = useQueryClient();

  const run = useCallback(
    async (work: () => Promise<unknown>, optimistic: () => void): Promise<boolean> => {
      const before = client.getQueriesData<ListData>({ queryKey: mailKeys.lists() });
      optimistic();
      try {
        await work();
        return true;
      } catch (error) {
        toastError(describeError(error));
        // Put the lists back as they were, then show what the server really has.
        for (const [key, data] of before) if (data) client.setQueryData<ListData>(key, data);
        void client.invalidateQueries({ queryKey: mailKeys.lists() });
        return false;
      } finally {
        void client.invalidateQueries({ queryKey: mailKeys.unseen() });
      }
    },
    [client],
  );

  return useMemo<MessageActions>(
    () => ({
      setRead: (items, read) =>
        run(
          () =>
            Promise.all(
              groupByFolder(items).map(({ ref, uids }) => setFlag(ref, uids, FLAG_SEEN, read ? 'add' : 'remove')),
            ),
          () => {
            patchInLists(client, items, { read });
          },
        ).then(() => undefined),
      setStarred: (items, starred) =>
        run(
          () =>
            Promise.all(
              groupByFolder(items).map(({ ref, uids }) => setFlag(ref, uids, FLAG_FLAGGED, starred ? 'add' : 'remove')),
            ),
          () => {
            patchInLists(client, items, { flagged: starred });
          },
        ).then(() => undefined),
      archive: async (items, roots) => {
        const archive = findArchive(roots);
        if (!archive) {
          toastError('There is no Archive folder. Create one in the folder list first.');
          return false;
        }
        return run(
          () =>
            Promise.all(
              groupByFolder(items).map(({ ref, uids }) =>
                moveMessages(ref, uids, destinationFolder(archive.accountId, archive.path)),
              ),
            ),
          () => {
            removeFromLists(client, items);
          },
        );
      },
      trash: (items, options = {}) =>
        run(
          () =>
            Promise.all(
              groupByFolder(items).map(({ ref, uids }) => deleteMessages(ref, uids, options.permanent === true)),
            ),
          () => {
            removeFromLists(client, items);
          },
        ),
      junk: async (items, junk, roots) => {
        if (junk && !junkFolder(roots)) {
          toastError('There is no Spam folder on this mailbox.');
          return false;
        }
        return run(
          () => Promise.all(groupByFolder(items).map(({ ref, uids }) => markJunk(ref, uids, junk))),
          () => {
            removeFromLists(client, items);
          },
        );
      },
      moveTo: (items, destination) =>
        run(
          () =>
            Promise.all(
              groupByFolder(items).map(({ ref, uids }) =>
                moveMessages(ref, uids, destinationFolder(destination.accountId, destination.path)),
              ),
            ),
          () => {
            removeFromLists(client, items);
          },
        ),
      copyTo: (items, destination) =>
        run(
          () =>
            Promise.all(
              groupByFolder(items).map(({ ref, uids }) =>
                copyMessages(ref, uids, destinationFolder(destination.accountId, destination.path)),
              ),
            ),
          () => undefined,
        ).then(() => undefined),
    }),
    [client, run],
  );
}
