/**
 * Folders the sidebar leaves out. SOGo lists only subscribed folders when SOGoMailShowSubscribedFoldersOnly is set, and
 * Outlook or a mail migration can leave folders unsubscribed. The full list is a second request, so it is made only when the
 * Settings folders card opens or Manage folders opens, never at sign-in; the count it finds is remembered for the session so
 * the sidebar can point at Settings.
 */
import { buildFolderTree, flattenTree, isSelectable } from './folders.js';
import { listFolders, setSubscribed } from './service.js';
import { reloadAccount, trees } from './store.js';

const counts = new Map();
const listeners = new Set();

/**
 * Folders the full list has that the sidebar list lacks: SOGo leaves unsubscribed folders out, and the preference that says so
 * is not always reported to the browser, so the two lists are compared instead of trusting it.
 */
export function findHiddenFolders(shownRoots, allRoots) {
  // A folder the server lists only as the way to a subscribed one below it (a label, not selectable) is not shown as a folder.
  const shown = new Set(flattenTree(shownRoots, true).filter(isSelectable).map((node) => node.path));
  return flattenTree(allRoots, true).filter((node) => isSelectable(node) && !shown.has(node.path) && !node.subscribed);
}

/** Calls `listener` when a remembered count changes. Returns an unsubscribe function. */
export function subscribeHidden(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** What the last check found for an account (0 before any check). */
export const hiddenCount = (accountId) => counts.get(String(accountId)) ?? 0;

export function rememberHiddenCount(accountId, count) {
  if (counts.get(String(accountId)) === count) return;
  counts.set(String(accountId), count);
  for (const listener of listeners) listener();
}

/** Asks for the full folder list of an account, remembers how many folders the sidebar leaves out and returns them. */
export async function checkHiddenFolders(accountId) {
  const everything = buildFolderTree(accountId, await listFolders(accountId, true));
  const hidden = findHiddenFolders(trees().get(String(accountId)) ?? [], everything);
  rememberHiddenCount(accountId, hidden.length);
  return hidden;
}

/** Subscribes every folder in `nodes` and reloads the account. Returns the nodes that were changed. */
export async function showHiddenFolders(accountId, nodes) {
  const changed = [];
  for (const node of nodes) {
    try {
      await setSubscribed(node, true);
      changed.push(node);
    } catch {
      // The caller compares the lists to say how many could not be changed.
    }
  }
  await reloadAccount(accountId);
  return changed;
}
