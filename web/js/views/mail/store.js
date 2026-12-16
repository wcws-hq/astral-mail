/**
 * Shared mail state: accounts, folder trees, unread counts, quota and labels. The sidebar, list and composer all read
 * from here; changes are announced through subscribe().
 */
import { getPreferences } from '../../core/prefs.js';
import { applySpecialMailboxes, buildFolderTree, describeQuota, expandAncestors, findByPath, flattenTree, orderRoots, refreshIntervalMs, setAllExpanded, uncountedTargets, unseenTargets } from './folders.js';
import { parseLabels } from './messages.js';
import { listAccounts, listFolders, saveFoldersState, unseenCounts } from './service.js';

const listeners = new Set();
const state = {
  accounts: [],
  trees: new Map(),
  quota: null,
  loaded: null,
  timer: 0,
  expandedAccounts: new Set(),
};

function emit() {
  for (const listener of listeners) listener();
}

/** Calls `listener` after any change to folders, counts or quota. Returns an unsubscribe function. */
export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const accounts = () => state.accounts;
export const trees = () => state.trees;
export const quota = () => state.quota;

/** Labels from SOGoMailLabelsColors as [{id, name, color}]. */
export function labels() {
  return parseLabels(getPreferences().defaults.SOGoMailLabelsColors);
}

function savedExpansion() {
  const raw = getPreferences().settings?.Mail?.ExpandedFolders;
  if (Array.isArray(raw)) return new Set(raw.map(String));
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return new Set(parsed.map(String));
    } catch {
      return new Set(raw.split(',').filter(Boolean));
    }
  }
  return new Set();
}

function applyExpansion(accountId, roots, expansion, single) {
  if (expansion.has(`/${accountId}`) || single) state.expandedAccounts.add(accountId);
  else state.expandedAccounts.delete(accountId);
  for (const node of flattenTree(roots, true)) node.expanded = expansion.has(`/${node.id}`);
}

async function loadTree(account, expansion, single) {
  const payload = await listFolders(account.id);
  const roots = orderRoots(applySpecialMailboxes(buildFolderTree(account.id, payload), account.specialMailboxes));
  const previous = state.trees.get(String(account.id));
  if (previous) {
    const counts = new Map(flattenTree(previous, true).map((node) => [node.id, node.unseen]));
    for (const node of flattenTree(roots, true)) node.unseen = counts.get(node.id);
  }
  applyExpansion(account.id, roots, previous ? currentExpansion() : expansion, single);
  state.trees.set(String(account.id), roots);
  if (String(account.id) === '0' || state.quota === null) state.quota = describeQuota(payload?.quotas);
}

function currentExpansion() {
  const set = new Set();
  for (const id of state.expandedAccounts) set.add(`/${id}`);
  for (const roots of state.trees.values()) {
    for (const node of flattenTree(roots, true)) if (node.expanded) set.add(`/${node.id}`);
  }
  return set;
}

/** Loads accounts and their folder trees once; later calls reuse the result unless `force` is set. */
export function ensureLoaded(force = false) {
  if (state.loaded && !force) return state.loaded;
  state.loaded = (async () => {
    const list = await listAccounts();
    state.accounts = (Array.isArray(list) ? list : []).map((account, index) => ({ ...account, id: String(index) }));
    const expansion = savedExpansion();
    await Promise.all(state.accounts.map((account) => loadTree(account, expansion, state.accounts.length === 1)));
    emit();
    // A background refresh: the counts stay as they are when the server cannot be reached.
    void refreshUnseen().catch(() => undefined);
  })().catch((error) => {
    state.loaded = null;
    throw error;
  });
  return state.loaded;
}

/** Reloads the folder tree of one account (after creating, renaming, moving, deleting or subscribing folders). */
export async function reloadAccount(accountId) {
  const account = state.accounts.find((entry) => entry.id === String(accountId));
  if (!account) return;
  await loadTree(account, currentExpansion(), state.accounts.length === 1);
  emit();
  void refreshUnseen().catch(() => undefined);
}

export function folderNode(accountId, path) {
  return findByPath(state.trees.get(String(accountId)) ?? [], path);
}

export function accountById(accountId) {
  return state.accounts.find((account) => account.id === String(accountId));
}

/** Updates the unread count of a folder locally (after reading or flagging messages). */
export function adjustUnseen(accountId, path, delta) {
  const node = folderNode(accountId, path);
  if (node && node.unseen !== undefined) {
    node.unseen = Math.max(0, node.unseen + delta);
    emit();
  }
}

export function setUnseen(accountId, path, count) {
  const node = folderNode(accountId, path);
  if (node && Number.isFinite(count)) {
    node.unseen = count;
    emit();
  }
}

export function setQuota(raw) {
  const described = describeQuota(raw);
  if (described) {
    state.quota = described;
    emit();
  }
}

async function fetchCounts(ids) {
  const counts = await unseenCounts(ids);
  for (const roots of state.trees.values()) {
    for (const node of flattenTree(roots, true)) {
      if (counts && counts[node.id] !== undefined) node.unseen = Number(counts[node.id]);
    }
  }
  emit();
}

/** Asks SOGo for current unread counts (Account.refreshUnseenCount); the ids are chosen and bounded by unseenTargets. */
export async function refreshUnseen() {
  const fetchAll = Number(getPreferences().defaults.SOGoMailFetchAllUnseenCountFolders) === 1;
  const ids = unseenTargets(state.trees, fetchAll);
  if (ids.length > 0) await fetchCounts(ids);
}

/** Counts for folders that just became visible (a branch was opened): one request, only when some have none yet. */
function countNewlyShown() {
  const ids = uncountedTargets(state.trees);
  if (ids.length > 0) void fetchCounts(ids).catch(() => undefined);
}

function saveExpansion() {
  void saveFoldersState([...currentExpansion()]);
}

/** Toggles folder or account expansion and saves it to SOGo like its own UI does. */
export function toggleExpanded(kind, id) {
  if (kind === 'account') {
    if (state.expandedAccounts.has(id)) state.expandedAccounts.delete(id);
    else state.expandedAccounts.add(id);
  } else {
    for (const roots of state.trees.values()) {
      const node = flattenTree(roots, true).find((entry) => entry.id === id);
      if (node) node.expanded = !node.expanded;
    }
  }
  emit();
  saveExpansion();
  countNewlyShown();
}

/** Expands or collapses every folder of one account that has subfolders. */
export function setAllFoldersExpanded(accountId, expanded) {
  if (!setAllExpanded(state.trees.get(String(accountId)) ?? [], expanded)) return;
  emit();
  saveExpansion();
  countNewlyShown();
}

/**
 * Opens the branches above a folder so it is visible (deep links, links from other screens), and with `includeSelf` the
 * folder's own branch (so a new subfolder shows). Returns true when any was closed.
 */
export function revealFolder(accountId, path, includeSelf = false) {
  if (!expandAncestors(state.trees.get(String(accountId)) ?? [], path, includeSelf)) return false;
  emit();
  saveExpansion();
  countNewlyShown();
  return true;
}

export function isAccountExpanded(id) {
  return state.expandedAccounts.has(id);
}

/** Starts polling unread counts at the interval of SOGoRefreshViewCheck (nothing when it is "manually"). */
export function startPolling() {
  stopPolling();
  const interval = refreshIntervalMs(getPreferences().defaults.SOGoRefreshViewCheck);
  if (interval === 0) return;
  state.timer = window.setInterval(() => {
    if (!document.hidden) void refreshUnseen().catch(() => undefined);
  }, interval);
}

export function stopPolling() {
  window.clearInterval(state.timer);
  state.timer = 0;
}
