/**
 * Pure folder-tree logic. Mailbox payload shape (listMailboxes in UI/MailerUI/UIxMailAccountActions.m and
 * SOGoMailAccount.m _insertFolder): {path, type, name, children[], flags[], subscribed, sievePath}.
 */
import { mailboxId } from './paths';

/** A folder in the tree. Icon names are plain strings (mapped to glyphs by the UI). */
export interface FolderNode {
  accountId: string;
  id: string;
  path: string;
  name: string;
  type: string;
  flags: string[];
  subscribed: boolean;
  unseen?: number;
  parent: FolderNode | null;
  children: FolderNode[];
  expanded?: boolean;
}

interface RawMailbox {
  path?: unknown;
  name?: unknown;
  type?: unknown;
  flags?: unknown;
  subscribed?: unknown;
  children?: unknown;
}

export interface Quota {
  maxQuota?: number | string;
  usedSpace?: number | string;
  maxMessages?: number | string;
  messagesCount?: number | string;
}

const TYPE_LABELS: Record<string, string> = {
  inbox: 'Inbox',
  draft: 'Drafts',
  sent: 'Sent',
  junk: 'Spam',
  trash: 'Trash',
  templates: 'Templates',
};
const TYPE_ICONS: Record<string, string> = {
  inbox: 'inbox',
  draft: 'pen-line',
  sent: 'send',
  junk: 'shield-alert',
  trash: 'trash',
  templates: 'file-text',
  shared: 'users',
  otherUsers: 'users',
  dropbox: 'upload',
  additional: 'folder',
};
/** Order of the special folders at the top of an account, as in the design's sidebar. */
const SPECIAL_ORDER = ['inbox', 'sent', 'draft', 'junk', 'trash', 'templates'];
/** Keys of an account's specialMailboxes (SOGoUser.m) mapped to mailbox types. */
const SPECIAL_KEYS: Record<string, string> = {
  Drafts: 'draft',
  Sent: 'sent',
  Trash: 'trash',
  Junk: 'junk',
  Templates: 'templates',
};
/** Names of a top-level folder taken for the junk folder when the account names none and the server typed none. */
const JUNK_NAMES = new Set(['junk', 'spam']);
const ARCHIVE_NAMES = new Set(['archive', 'archives']);
const REFRESH_SECONDS: Record<string, number> = { once_per_hour: 3600, every_minute: 60 };
const MINUTE = 60;

function toNode(accountId: string | number, raw: RawMailbox, parent: FolderNode | null): FolderNode {
  const flags = Array.isArray(raw.flags) ? (raw.flags as string[]) : [];
  const rawPath = String(raw.path);
  const node: FolderNode = {
    accountId: String(accountId),
    id: mailboxId(accountId, rawPath),
    path: rawPath,
    name: String(raw.name ?? raw.path),
    type: typeof raw.type === 'string' && raw.type !== '' ? raw.type : 'folder',
    flags,
    subscribed: Boolean(raw.subscribed),
    parent,
    children: [],
  };
  node.children = (Array.isArray(raw.children) ? (raw.children as RawMailbox[]) : []).map((child) =>
    toNode(accountId, child, node),
  );
  return node;
}

/** Builds folder nodes from a listMailboxes payload. */
export function buildFolderTree(
  accountId: string | number,
  payload: { mailboxes?: unknown } | null | undefined,
): FolderNode[] {
  const mailboxes = Array.isArray(payload?.mailboxes) ? (payload.mailboxes as RawMailbox[]) : [];
  return mailboxes.map((raw) => toNode(accountId, raw, null));
}

/**
 * Marks folders that match the account's configured special mailbox names (Drafts, Sent, Trash, Junk, Templates)
 * when the server did not already type them. The server normally does this; this covers plain "folder" entries.
 */
export function applySpecialMailboxes(
  roots: FolderNode[],
  specialMailboxes: Record<string, unknown> = {},
): FolderNode[] {
  const wanted = new Map<string, string>();
  for (const [key, type] of Object.entries(SPECIAL_KEYS)) {
    const path = specialMailboxes[key];
    if (typeof path === 'string' && path !== '') wanted.set(path, type);
  }
  for (const node of flattenTree(roots, true)) {
    const type = wanted.get(node.path);
    if (node.type === 'folder' && type) node.type = type;
  }
  if (!flattenTree(roots, true).some((node) => node.type === 'junk')) {
    const named = roots.find((node) => node.type === 'folder' && JUNK_NAMES.has(node.name.toLowerCase()));
    if (named) named.type = 'junk';
  }
  return roots;
}

/** Visits every node. With `all` false, children of collapsed nodes (node.expanded !== true) are skipped. */
export function flattenTree(roots: FolderNode[], all = false): FolderNode[] {
  const out: FolderNode[] = [];
  const visit = (nodes: FolderNode[]): void => {
    for (const node of nodes) {
      out.push(node);
      if (node.children.length > 0 && (all || node.expanded === true)) visit(node.children);
    }
  };
  visit(roots);
  return out;
}

export function findByPath(roots: FolderNode[], path: string): FolderNode | undefined {
  return flattenTree(roots, true).find((node) => node.path === path);
}

export function findByType(roots: FolderNode[], type: string): FolderNode | undefined {
  return flattenTree(roots, true).find((node) => node.type === type);
}

/**
 * The folder behind every Spam action (the sidebar entry, Report spam, Not spam, move to junk, Empty): SOGo's junk folder,
 * which is the folder typed junk by the server or by the account's special mailbox names (see applySpecialMailboxes).
 */
export function junkFolder(roots: FolderNode[]): FolderNode | undefined {
  return findByType(roots, 'junk');
}

/**
 * The folder the Archive action files mail into: a top-level folder named Archive or Archives, else one directly under the
 * inbox. A folder with that name under any other parent is an ordinary folder (it belongs to that parent).
 */
export function findArchive(roots: FolderNode[]): FolderNode | undefined {
  const named = (node: FolderNode): boolean => node.type === 'folder' && ARCHIVE_NAMES.has(node.name.toLowerCase());
  return roots.find(named) ?? roots.find((node) => node.type === 'inbox')?.children.find(named);
}

/** The folders above `node`, outermost first. */
export function ancestorsOf(node: FolderNode): FolderNode[] {
  const out: FolderNode[] = [];
  for (let parent = node.parent; parent; parent = parent.parent) out.unshift(parent);
  return out;
}

/** "Inbox / Clients / Acme": the names of a folder and everything above it, for tooltips and lists where names repeat. */
export function folderTrail(node: FolderNode): string {
  return [...ancestorsOf(node), node].map(displayName).join(' / ');
}

/** Expands every folder above the one at `path` (and that folder too with `includeSelf`). Returns true when something was collapsed before. */
export function expandAncestors(roots: FolderNode[], path: string, includeSelf = false): boolean {
  const node = findByPath(roots, path);
  let changed = false;
  for (const folder of node ? [...ancestorsOf(node), ...(includeSelf ? [node] : [])] : []) {
    if (folder.expanded !== true) {
      folder.expanded = true;
      changed = true;
    }
  }
  return changed;
}

/** Expands or collapses every folder that has subfolders. Returns true when anything changed. */
export function setAllExpanded(roots: FolderNode[], expanded: boolean): boolean {
  let changed = false;
  for (const node of flattenTree(roots, true)) {
    if (node.children.length > 0 && (node.expanded === true) !== expanded) {
      node.expanded = expanded;
      changed = true;
    }
  }
  return changed;
}

/** Folders with more than this many show a filter box (sidebar, Manage folders and the folder pickers). */
export const FILTER_MIN_FOLDERS = 20;

/** Where `query` occurs in `text` ignoring case, as [start, end), or null. */
export function matchRange(text: unknown, query: unknown): [number, number] | null {
  const needle = String(query).trim().toLowerCase();
  if (needle === '') return null;
  const start = String(text).toLowerCase().indexOf(needle);
  return start === -1 ? null : [start, start + needle.length];
}

/**
 * Folders that match a filter and the ones that must stay visible so they can be reached: `matches` are the folders whose
 * name contains the text (the label shown, or the server's name for it), `shown` adds every folder above a match. Null when the text is empty.
 */
export function filterFolders(
  roots: FolderNode[],
  query: unknown,
): { matches: Set<string>; shown: Set<string> } | null {
  if (String(query).trim() === '') return null;
  const matches = new Set<string>();
  const shown = new Set<string>();
  for (const node of flattenTree(roots, true)) {
    if (matchRange(displayName(node), query) === null && matchRange(node.name, query) === null) continue;
    matches.add(node.id);
    shown.add(node.id);
    for (const ancestor of ancestorsOf(node)) shown.add(ancestor.id);
  }
  return { matches, shown };
}

export function isSelectable(node: FolderNode): boolean {
  return !node.flags.includes('noselect');
}

export function acceptsChildren(node: FolderNode): boolean {
  return !node.flags.includes('noinferiors') && node.type !== 'shared' && node.type !== 'otherUsers';
}

/** Special folders and the server-managed roots cannot be renamed, moved or deleted (Mailbox.isEditable). */
export function isEditable(node: FolderNode): boolean {
  return node.type === 'folder';
}

export function displayName(node: FolderNode): string {
  return TYPE_LABELS[node.type] ?? node.name;
}

export function iconFor(node: FolderNode): string {
  return TYPE_ICONS[node.type] ?? 'folder';
}

/**
 * Orders top-level nodes: special folders first in the design's order, then the rest in server order.
 * Children keep server order (SOGo sorts them).
 */
export function orderRoots(roots: FolderNode[]): FolderNode[] {
  const rank = (node: FolderNode): number => {
    const index = SPECIAL_ORDER.indexOf(node.type);
    return index === -1 ? SPECIAL_ORDER.length : index;
  };
  return roots
    .map((node, index) => ({ node, index }))
    .sort((a, b) => rank(a.node) - rank(b.node) || a.index - b.index)
    .map((entry) => entry.node);
}

/** Folders that a message can be moved or copied to, excluding the source and unselectable entries. */
export function moveTargets(roots: FolderNode[], excludeId: string): FolderNode[] {
  return flattenTree(roots, true).filter(
    (node) => (isSelectable(node) || node.type === 'dropbox') && node.id !== excludeId,
  );
}

/** Parent choices for moving a folder: not itself, not one of its own descendants, and able to hold children. */
export function parentChoices(roots: FolderNode[], node: FolderNode): FolderNode[] {
  const banned = new Set(flattenTree([node], true).map((entry) => entry.id));
  return flattenTree(roots, true).filter(
    (entry) =>
      !banned.has(entry.id) &&
      acceptsChildren(entry) &&
      entry.type !== 'junk' &&
      entry.type !== 'sent' &&
      entry.type !== 'draft',
  );
}

/** Interval in milliseconds for SOGoRefreshViewCheck, or 0 when refreshing is manual. */
export function refreshIntervalMs(setting: string | null | undefined): number {
  if (!setting || setting === 'manually') return 0;
  const seconds = REFRESH_SECONDS[setting];
  if (Object.hasOwn(REFRESH_SECONDS, setting) && seconds !== undefined) return seconds * 1000;
  const minutes = Number.parseInt(String(setting).slice('every_'.length), 10);
  return Number.isFinite(minutes) && minutes > 0 ? minutes * MINUTE * 1000 : 0;
}

/** Most folders one unseenCount request asks about: each one is an IMAP STATUS command on the mail server. */
export const MAX_UNSEEN_IDS = 100;

/**
 * Mailbox ids to ask unseenCount for (Account.refreshUnseenCount), at most `limit`, in this order: each account's inbox,
 * the folders the sidebar shows right now (their branch is expanded), folders that already have a count, and with
 * SOGoMailFetchAllUnseenCountFolders set every other selectable folder.
 */
export function unseenTargets(
  trees: Iterable<[string | number, FolderNode[]]>,
  fetchAll: boolean,
  limit = MAX_UNSEEN_IDS,
): string[] {
  const inboxes: string[] = [];
  const shown: string[] = [];
  const known: string[] = [];
  const rest: string[] = [];
  for (const [accountId, roots] of trees) {
    const inbox = mailboxId(accountId, 'INBOX');
    inboxes.push(inbox);
    const visible = new Set(flattenTree(roots, false).map((node) => node.id));
    for (const node of flattenTree(roots, true).filter(isSelectable)) {
      if (node.id === inbox) continue;
      if (visible.has(node.id)) shown.push(node.id);
      else if (node.unseen !== undefined) known.push(node.id);
      else if (fetchAll) rest.push(node.id);
    }
  }
  return [...new Set([...inboxes, ...shown, ...known, ...rest])].slice(0, limit);
}

/** Mailbox ids of folders the sidebar shows right now that have no unread count yet, at most `limit`. */
export function uncountedTargets(trees: ReadonlyMap<unknown, FolderNode[]>, limit = MAX_UNSEEN_IDS): string[] {
  const ids: string[] = [];
  for (const roots of trees.values()) {
    for (const node of flattenTree(roots, false)) {
      if (isSelectable(node) && node.unseen === undefined) ids.push(node.id);
    }
  }
  return ids.slice(0, limit);
}

/** Percentage and description for the quota object returned with folder lists (Account.updateQuota). */
export function describeQuota(quota: Quota | null | undefined): { percent: number; label: string } | null {
  if (!quota || typeof quota !== 'object') return null;
  if (quota.maxQuota) {
    const percent = Math.min(100, Math.round((Number(quota.usedSpace) * 10000) / Number(quota.maxQuota)) / 100);
    const usedMb = Math.round((Number(quota.usedSpace) / 1024) * 10) / 10;
    const maxMb = Math.round((Number(quota.maxQuota) / 1024) * 10) / 10;
    return { percent, label: `${usedMb} MB of ${maxMb} MB used` };
  }
  if (quota.maxMessages) {
    const percent = Math.min(100, Math.round((Number(quota.messagesCount) * 10000) / Number(quota.maxMessages)) / 100);
    return { percent, label: `${Number(quota.messagesCount)} of ${Number(quota.maxMessages)} messages` };
  }
  return null;
}
