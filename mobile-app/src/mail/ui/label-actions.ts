/** Applying a label to messages: SOGo labels are IMAP keywords, set with addOrRemoveLabel and the label's id as the flag. */
import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { describeError } from '@/core/errors';
import { toastError } from '@/ui';
import { groupByFolder, patchInLists, type MessageItem } from '../actions';
import { setFlag } from '../api';
import { mailKeys } from '../keys';
import type { ListRow } from '../message-list';
import { withLabel } from './selection-model';

/** Adds or removes the label on every row. The lists change at once; when SOGo refuses they are loaded again. */
export function useApplyLabel(): (
  rows: readonly ListRow[],
  labelId: string,
  operation: 'add' | 'remove',
) => Promise<void> {
  const client = useQueryClient();
  return useCallback(
    async (rows, labelId, operation) => {
      for (const row of rows) {
        if (!row.message) continue;
        const item: MessageItem = { ref: row.ref, uid: row.entry.uid };
        patchInLists(client, [item], { labels: withLabel(row.message.labels, labelId, operation) });
      }
      const items: MessageItem[] = rows.map((row) => ({ ref: row.ref, uid: row.entry.uid }));
      try {
        await Promise.all(groupByFolder(items).map(({ ref, uids }) => setFlag(ref, uids, labelId, operation)));
      } catch (error) {
        toastError(describeError(error));
        void client.invalidateQueries({ queryKey: mailKeys.lists() });
      }
    },
    [client],
  );
}
