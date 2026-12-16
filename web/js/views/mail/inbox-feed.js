/**
 * Cheap inbox checks for the app-wide new-mail alerts (core/alerts.js). While the mail list shows the inbox it does
 * its own refreshing and feeds the same detector, so this only runs on other pages and while the tab is in the background.
 */
import { changesBody, viewBody } from './query.js';
import { findByType } from './folders.js';
import { parseHeaderRows, parseUidList } from './messages.js';
import { PRIMARY_ACCOUNT } from './route.js';
import { folderChanges, loadHeaders, viewFolder } from './service.js';
import { ensureLoaded, setUnseen, trees } from './store.js';

/** Newest first, and `dry` so SOGo does not save this sort order as the user's own. */
const ORDER = { sort: 'arrival', asc: false };

/** The inbox of the primary account, once folders are loaded. */
export const inboxNode = () => findByType(trees().get(PRIMARY_ACCOUNT) ?? [], 'inbox');

/** Unread count of the primary inbox, 0 when unknown. */
export const inboxUnseen = () => inboxNode()?.unseen ?? 0;

/**
 * @returns {{
 *   snapshot: () => Promise<{uids: number[], messages: Map<number, object>} | null>,
 *   loadMessages: (uids: number[]) => Promise<object[]>,
 * }} snapshot() resolves to null when nothing changed since the last check
 */
export function createInboxFeed() {
  let syncToken = '';

  return {
    async snapshot() {
      await ensureLoaded();
      const inbox = inboxNode();
      if (!inbox) return null;
      if (syncToken !== '') {
        // getChangesAction: only a sync token comes back when nothing changed (UIxMailListActions.m)
        const probe = await folderChanges(inbox, changesBody(syncToken, ORDER));
        if (!probe?.changed?.length && !probe?.deleted?.length) {
          if (probe?.syncToken) syncToken = String(probe.syncToken);
          return null;
        }
      }
      const data = await viewFolder(inbox, viewBody(ORDER, { dry: true }));
      syncToken = String(data?.syncToken ?? '');
      if (data?.unseenCount !== undefined) setUnseen(inbox.accountId, inbox.path, Number(data.unseenCount));
      const uids = parseUidList(data?.uids, Boolean(data?.threaded)).map((entry) => entry.uid);
      return { uids, messages: new Map(parseHeaderRows(data?.headers).map((message) => [message.uid, message])) };
    },
    async loadMessages(uids) {
      const inbox = inboxNode();
      return inbox ? parseHeaderRows(await loadHeaders(inbox, uids)) : [];
    },
  };
}
