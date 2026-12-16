/**
 * The opened message: SOGo's rendered view and the list header (flags, labels, importance), saved on the device so an
 * opened message can be read offline. Opening marks the message read the way the web app does, after the delay of
 * SOGoMailAutoMarkAsReadDelay: 0 means SOGo already marked it while serving the view, a number of seconds means ask
 * for it after that long, a negative value means never.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useSession } from '@/auth/session-store';
import { ApiError } from '@/core/errors';
import { loadHeaders, markRead, viewMessage, type MailboxRef } from '../api';
import { describeAttachments, type AttachmentEntry } from '../attachment-model';
import { patchInLists } from '../actions';
import { PERSIST, mailKeys } from '../keys';
import { folderIdOf } from '../message-list';
import { parseHeaderRows, type MessageSummary } from '../messages';
import { collectParts, headerAddresses, type CollectedParts, type HeaderAddresses } from '../parts';
import { useSogoPreferences } from '../queries';

export interface MessageData {
  view: Record<string, unknown>;
  /** The list header of the message, or null when SOGo did not give one. */
  header: MessageSummary | null;
}

export interface OpenedMessage {
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => Promise<unknown>;
  view: Record<string, unknown> | null;
  header: MessageSummary | null;
  parts: CollectedParts | null;
  entries: AttachmentEntry[];
  addresses: HeaderAddresses;
  /** Changes fields of the header in the saved copy of the message (a star, a read mark). */
  patchHeader: (patch: Partial<MessageSummary>) => void;
}

const NO_ENTRIES: AttachmentEntry[] = [];
const NO_ADDRESSES: HeaderAddresses = { from: [], to: [], cc: [], bcc: [], replyTo: [] };

export function useMessage(ref: MailboxRef | null, uid: number): OpenedMessage {
  const client = useQueryClient();
  const folderId = ref ? folderIdOf(ref) : '';
  const ownUid = useSession((state) => state.session?.username ?? '');
  const preferences = useSogoPreferences();
  const defaults = preferences.data?.defaults;

  const query = useQuery({
    queryKey: mailKeys.message(folderId, uid),
    enabled: ref !== null,
    queryFn: async (): Promise<MessageData> => {
      if (!ref) throw new Error('No folder');
      const [view, rows] = await Promise.all([viewMessage(ref, uid), loadHeaders(ref, [uid]).catch(() => null)]);
      if (!view)
        throw new ApiError(404, 'not_found', 'This message could not be found. It may have been moved or deleted.');
      return { view, header: parseHeaderRows(rows)[0] ?? null };
    },
    meta: PERSIST,
    staleTime: 60_000,
  });

  const view = query.data?.view ?? null;
  const header = query.data?.header ?? null;
  const attachmentsFirst = Number(defaults?.SOGoMailDisplayAttachmentAbove) === 1;

  const parts = useMemo(() => (view ? collectParts(view.parts, { attachmentsFirst }) : null), [view, attachmentsFirst]);
  const entries = useMemo(() => (parts ? describeAttachments(parts.attachments, ownUid) : NO_ENTRIES), [parts, ownUid]);
  const addresses = useMemo(() => (view ? headerAddresses(view) : NO_ADDRESSES), [view]);

  const patchHeader = useCallback(
    (patch: Partial<MessageSummary>) => {
      client.setQueryData<MessageData>(mailKeys.message(folderId, uid), (data) =>
        data?.header ? { ...data, header: { ...data.header, ...patch } } : data,
      );
    },
    [client, folderId, uid],
  );

  const readDelay = defaults === undefined ? undefined : Number(defaults.SOGoMailAutoMarkAsReadDelay);
  const alreadyRead = view ? Boolean(view.isRead) : undefined;
  const headerRead = header?.read;
  const marked = useRef(false);

  useEffect(() => {
    if (!ref || alreadyRead === undefined || marked.current) return undefined;
    const done = (changedCount: boolean): void => {
      marked.current = true;
      patchInLists(client, [{ ref, uid }], { read: true });
      patchHeader({ read: true });
      if (changedCount) void client.invalidateQueries({ queryKey: mailKeys.unseen() });
    };
    if (alreadyRead) {
      // SOGo had it read already; the list row, saved earlier, may not know yet.
      done(headerRead === false);
      return undefined;
    }
    // With a delay of 0 SOGo marks the message read while it serves the view.
    if (readDelay === 0) {
      done(true);
      return undefined;
    }
    if (readDelay === undefined || !(readDelay > 0)) return undefined;
    const timer = setTimeout(() => {
      markRead(ref, uid).then(
        () => {
          done(true);
        },
        () => undefined,
      );
    }, readDelay * 1000);
    return () => {
      clearTimeout(timer);
    };
  }, [client, ref, uid, alreadyRead, headerRead, readDelay, patchHeader]);

  return {
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error,
    refetch: query.refetch,
    view,
    header,
    parts,
    entries,
    addresses,
    patchHeader,
  };
}
