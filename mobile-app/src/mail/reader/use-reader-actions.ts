/**
 * What the reader's buttons do to the open message. The list rows and the saved copy of the message change at once and go
 * back when SOGo refuses. Actions that take the message out of its folder (archive, delete, move, spam) close the reader.
 */
import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useCallback, useMemo } from 'react';
import { describeError } from '@/core/errors';
import { toast, toastError } from '@/ui';
import { patchInLists, useMessageActions, type MessageItem } from '../actions';
import { sendMdn, setFlag, type MailboxRef } from '../api';
import { findArchive, findByType, junkFolder, type FolderNode } from '../folders';
import { mailKeys } from '../keys';
import type { MessageSummary } from '../messages';
import { FLAG_FLAGGED, FLAG_SEEN } from '../query';
import { useRemoval } from '../ui/use-removal';

export interface ReaderActions {
  toggleStar: () => Promise<void>;
  toggleRead: () => Promise<void>;
  archive: () => void;
  /** In the Trash this deletes for good: the caller asks first. */
  trash: () => void;
  junk: () => void;
  moveTo: (destination: FolderNode) => void;
  sendReceipt: () => Promise<void>;
}

/** Leaves the reader: back to the list, or to the mail screen when the reader was opened directly. */
export function closeReader(): void {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

export function useReaderActions(input: {
  mailbox: MailboxRef;
  uid: number;
  folderType: string;
  /** The folder tree of the message's account. */
  roots: FolderNode[];
  header: MessageSummary | null;
  patchHeader: (patch: Partial<MessageSummary>) => void;
}): ReaderActions {
  const { mailbox, uid, folderType, roots, header, patchHeader } = input;
  const client = useQueryClient();
  const actions = useMessageActions();
  const remove = useRemoval();
  const item = useMemo<MessageItem>(() => ({ ref: mailbox, uid }), [mailbox, uid]);

  /** Changes a flag on the screen first, and puts it back with a message when SOGo does not take it. */
  const flag = useCallback(
    async (name: string, field: 'flagged' | 'read', next: boolean) => {
      const patch = (value: boolean): Partial<MessageSummary> =>
        field === 'flagged' ? { flagged: value } : { read: value };
      patchHeader(patch(next));
      patchInLists(client, [item], patch(next));
      try {
        await setFlag(mailbox, [uid], name, next ? 'add' : 'remove');
      } catch (error) {
        patchHeader(patch(!next));
        patchInLists(client, [item], patch(!next));
        toastError(describeError(error));
      } finally {
        void client.invalidateQueries({ queryKey: mailKeys.unseen() });
      }
    },
    [client, item, mailbox, uid, patchHeader],
  );

  const toggleStar = useCallback(() => flag(FLAG_FLAGGED, 'flagged', !(header?.flagged ?? false)), [flag, header]);
  const toggleRead = useCallback(() => flag(FLAG_SEEN, 'read', header?.read === false), [flag, header]);

  const archive = useCallback(() => {
    if (!findArchive(roots)) {
      toastError('There is no Archive folder. Create one in the folder list first.');
      return;
    }
    remove([item], 'Message archived', () => actions.archive([item], roots));
    closeReader();
  }, [actions, item, roots, remove]);

  const trash = useCallback(() => {
    remove([item], 'Message deleted', () => actions.trash([item], { permanent: folderType === 'trash' }));
    closeReader();
  }, [actions, item, folderType, remove]);

  const junk = useCallback(() => {
    const isJunk = folderType === 'junk';
    const destination = isJunk ? findByType(roots, 'inbox') : junkFolder(roots);
    if (!isJunk && !destination) {
      toastError('There is no Spam folder on this mailbox.');
      return;
    }
    remove([item], isJunk ? 'Moved to the inbox' : 'Marked as spam', async () => {
      // SOGo only sets the junk flag; the move to the Spam folder or back to the inbox is ours (web/js/views/mail/actions.js junkItems).
      if (!(await actions.junk([item], !isJunk, roots))) return false;
      return destination ? actions.moveTo([item], destination) : true;
    });
    closeReader();
  }, [actions, item, roots, folderType, remove]);

  const moveTo = useCallback(
    (destination: FolderNode) => {
      remove([item], 'Message moved', () => actions.moveTo([item], destination));
      closeReader();
    },
    [actions, item, remove],
  );

  const sendReceipt = useCallback(async () => {
    try {
      await sendMdn(mailbox, uid);
      toast('Read receipt sent');
    } catch (error) {
      toastError(describeError(error));
    }
  }, [mailbox, uid]);

  return { toggleStar, toggleRead, archive, trash, junk, moveTo, sendReceipt };
}
