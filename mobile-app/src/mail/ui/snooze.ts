/**
 * Snoozing messages. Port of web/js/views/mail/snooze.js: the reminder is registered on the server first, then the
 * messages are moved to the Snoozed folder (created on first use), so a message is never hidden without a reminder to
 * bring it back. When the move fails, the reminder is withdrawn again. The server brings the message back at the time
 * when it has background access to the mailbox (server/mailbox-jobs.ts); the server needs scheduled send for that.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { getApi } from '@/core/runtime';
import { removeFromLists, type MessageItem } from '../actions';
import { moveMessages, viewFolder, viewSource, type MailboxRef } from '../api';
import { buildFolderTree, flattenTree, type FolderNode } from '../folders';
import { mailKeys } from '../keys';
import type { ListRow } from '../message-list';
import { parseUidList } from '../messages';
import { destinationFolder, mailboxSegments } from '../paths';
import { viewBody } from '../query';
import type { Background } from '../reminders-model';
import { SNOOZED_FOLDER, isSnoozable, matchSnoozed, snoozeRequest, uidsAbove } from '../snooze-model';
import { readSourceHeaders, type SourceHeaders } from '../source-headers';

const MAIL = 'Mail';
const REMINDERS = '/api/reminders';
const SEARCH_RESULTS = 8;
const PRIMARY = '0';

interface Job {
  id: string;
}

/** What the server says about doing reminders without the app open: {ready, reason}, null when it did not say. */
export function useReminderBackground() {
  return useQuery({
    queryKey: [...mailKeys.all, 'reminders-background'],
    queryFn: async (): Promise<Background | null> => {
      const payload = await getApi().request<{ background?: Background | null } | null>(REMINDERS);
      return payload?.background ?? null;
    },
    staleTime: 60_000,
  });
}

/** The rows that can be snoozed: main mailbox only, not Drafts and not the Snoozed folder itself. */
export function snoozableRows(rows: readonly ListRow[], byId: ReadonlyMap<string, FolderNode>): ListRow[] {
  return rows.filter((row) => {
    const folder = byId.get(row.folderId);
    return folder !== undefined && isSnoozable(folder);
  });
}

const snoozedNode = (roots: FolderNode[]): FolderNode | undefined =>
  flattenTree(roots, true).find((node) => node.path.toLowerCase() === SNOOZED_FOLDER.toLowerCase());

/** The Snoozed folder of the main mailbox, created through SOGo the first time. */
async function ensureSnoozedFolder(roots: FolderNode[]): Promise<{ node: FolderNode; created: boolean }> {
  const found = snoozedNode(roots);
  if (found) return { node: found, created: false };
  await getApi().sogo.post([MAIL, ...mailboxSegments(PRIMARY, ''), 'createFolder'], { name: SNOOZED_FOLDER });
  const node = buildFolderTree(PRIMARY, {
    mailboxes: [{ path: SNOOZED_FOLDER, name: SNOOZED_FOLDER, type: 'folder', flags: [], subscribed: true }],
  })[0];
  if (!node) throw new Error('The Snoozed folder could not be created.');
  return { node, created: true };
}

const refOf = (folder: FolderNode): MailboxRef => ({ accountId: folder.accountId, path: folder.path });

/** Message uids of a folder, newest first, without fetching any message. */
async function listUids(folder: FolderNode): Promise<number[]> {
  const plain = viewBody({ sort: 'arrival', asc: false }, { dry: true });
  // Only the uids are wanted here: noHeaders keeps SOGo from sending the first headers along.
  const body = { ...plain, sortingAttributes: { ...plain.sortingAttributes, noHeaders: 1 } };
  const data = await viewFolder(refOf(folder), body);
  return parseUidList(data?.uids, Boolean(data?.threaded)).map((entry) => entry.uid);
}

/** Message-ID, subject and the like from the message source; null when it cannot be read. */
const readHeaders = async (ref: MailboxRef, uid: number): Promise<SourceHeaders | null> => {
  try {
    return readSourceHeaders(await viewSource(ref, uid));
  } catch {
    return null;
  }
};

/** Where messages landed in the Snoozed folder, one uid (or undefined) per row, best effort. */
async function locate(
  folder: FolderNode,
  known: { messageId: string; subject: string }[],
  baseline: number,
): Promise<(number | undefined)[]> {
  try {
    const candidates = uidsAbove((await listUids(folder)).slice(0, known.length + SEARCH_RESULTS), baseline);
    if (known.length === 1 && candidates.length === 1) return [candidates[0]];
    const read = (
      await Promise.all(
        candidates.map(async (uid) => {
          const headers = await readHeaders(refOf(folder), uid);
          return headers ? { uid, ...headers } : null;
        }),
      )
    ).filter((entry) => entry !== null);
    return known.map((item) => matchSnoozed(read, item)?.uid);
  } catch {
    return known.map(() => undefined);
  }
}

export type SnoozeFn = (rows: readonly ListRow[], at: number, roots: FolderNode[]) => Promise<void>;

/**
 * Snoozes messages until `at` (epoch ms). Rejects with the reason when none could be snoozed. The messages that were
 * moved leave the lists at once.
 */
export function useSnooze(): SnoozeFn {
  const client = useQueryClient();
  return useCallback(
    async (rows, at, roots) => {
      if (rows.length === 0) return;
      const { node: target, created } = await ensureSnoozedFolder(roots);
      if (created) void client.invalidateQueries({ queryKey: [...mailKeys.all, 'folders'] });
      const details = await Promise.all(rows.map((row) => readHeaders(row.ref, row.entry.uid)));
      const baseline = Math.max(0, ...(await listUids(target).catch(() => [0])));

      const jobs: Job[] = [];
      const withdraw = (list: Job[]) =>
        Promise.all(
          list.map((job) =>
            getApi()
              .request(`${REMINDERS}/${encodeURIComponent(job.id)}`, { method: 'DELETE' })
              .catch(() => undefined),
          ),
        );
      try {
        for (const [index, row] of rows.entries()) {
          const headers = details[index] ?? null;
          const message = row.message;
          jobs.push(
            await getApi().request<Job>(REMINDERS, {
              method: 'POST',
              json: snoozeRequest({
                subject: message?.subject ?? headers?.subject ?? '',
                from: message?.from[0]?.email ?? headers?.from[0] ?? '',
                folder: row.ref.path,
                snoozedPath: target.path,
                at,
                ...(headers?.messageId ? { messageId: headers.messageId } : {}),
              }),
            }),
          );
        }
      } catch (error) {
        await withdraw(jobs);
        throw error;
      }

      const moved: number[] = [];
      let failure: Error | null = null;
      const groups = new Map<string, number[]>();
      rows.forEach((row, index) => {
        groups.set(row.folderId, [...(groups.get(row.folderId) ?? []), index]);
      });
      for (const indexes of groups.values()) {
        const first = rows[indexes[0] ?? 0];
        if (!first) continue;
        try {
          await moveMessages(
            first.ref,
            indexes.map((index) => rows[index]?.entry.uid ?? 0),
            destinationFolder(target.accountId, target.path),
          );
          moved.push(...indexes);
        } catch (error) {
          failure ??= error instanceof Error ? error : new Error('The messages could not be moved.');
          await withdraw(indexes.flatMap((index) => jobs[index] ?? []));
        }
      }
      const items: MessageItem[] = moved.flatMap((index) => {
        const row = rows[index];
        return row ? [{ ref: row.ref, uid: row.entry.uid }] : [];
      });
      removeFromLists(client, items);
      void client.invalidateQueries({ queryKey: mailKeys.unseen() });
      if (moved.length === 0 && failure !== null) throw failure;

      // Best effort: the uid only speeds up the way back; the Message-ID (or the subject) finds the message without it.
      const uids = await locate(
        target,
        moved.map((index) => ({
          messageId: details[index]?.messageId ?? '',
          subject: rows[index]?.message?.subject ?? details[index]?.subject ?? '',
        })),
        baseline,
      );
      await Promise.all(
        moved.map((index, position) => {
          const job = jobs[index];
          const uid = uids[position];
          return job && uid
            ? getApi()
                .request(`${REMINDERS}/${encodeURIComponent(job.id)}`, {
                  method: 'PATCH',
                  json: { action: 'locate', uid },
                })
                .catch(() => undefined)
            : Promise.resolve(undefined);
        }),
      );
      if (failure !== null) throw failure;
    },
    [client],
  );
}
