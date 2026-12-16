/**
 * Pure model of the folder drawer: which rows it lists and in which order. It follows the Modern layout of the web
 * sidebar (web/js/views/mail/sidebar.js and sidebar-pins.js): Inbox, Sent and Trash come first (they are the pinned
 * folders there), then Starred, Drafts, Scheduled, Reminders, Archive, Spam and Templates, then the user's own folders
 * as a tree. A folder's subfolders are listed right under it while it is open.
 */
import type { IconName } from '@/ui/icon';
import { ICON_NODES } from '@/ui/icon-data';
import {
  FILTER_MIN_FOLDERS,
  ancestorsOf,
  displayName,
  filterFolders,
  findArchive,
  flattenTree,
  iconFor,
  isSelectable,
  type FolderNode,
} from '../folders';

export type DrawerTarget =
  { kind: 'mailbox'; id: string } | { kind: 'starred' } | { kind: 'scheduled' } | { kind: 'reminders' };

export interface DrawerEntry {
  key: string;
  label: string;
  icon: IconName;
  depth: number;
  target: DrawerTarget;
  /** Unread messages, only when the server has told and there are some. */
  count: number | null;
  /** The folder behind the row, absent for Starred, Scheduled and Reminders. */
  folder: FolderNode | null;
  expandable: boolean;
  expanded: boolean;
}

export interface DrawerModel {
  /** The system rows: pinned folders and the special ones. Empty while a folder filter is typed. */
  system: DrawerEntry[];
  /** The tree of the user's folders (or, while filtering, every folder that matches and the ones above it). */
  folders: DrawerEntry[];
  /** True when there are enough folders to offer the filter box. */
  showFilter: boolean;
  /** How many folders match the filter text, null when no filter is applied. */
  matches: number | null;
}

export interface DrawerOptions {
  /** Whether the server keeps scheduled sends (the Scheduled row is only offered then). */
  scheduled: boolean;
  expanded: ReadonlySet<string>;
  filter: string;
}

/** Inbox, Sent and Trash: the folders the web sidebar pins, in that order, when the account has them. */
const PINNED_TYPES = ['inbox', 'sent', 'trash'];
/** Special folders that follow the pinned ones, after Starred, Scheduled and Reminders. */
const SPECIAL_TYPES = ['draft', 'junk', 'templates'];

const isIconName = (name: string): name is IconName => Object.hasOwn(ICON_NODES, name);
const iconOf = (node: FolderNode): IconName => {
  const name = iconFor(node);
  return isIconName(name) ? name : 'folder';
};

/** Pinned folders of an account: its top-level Inbox, Sent and Trash, in that order. */
export function pinnedFolders(roots: readonly FolderNode[]): FolderNode[] {
  return PINNED_TYPES.flatMap((type) => roots.filter((node) => node.type === type).slice(0, 1));
}

const countOf = (node: FolderNode): number | null =>
  node.unseen !== undefined && node.unseen > 0 ? node.unseen : null;

function folderEntry(node: FolderNode, depth: number, options: DrawerOptions, filtering: boolean): DrawerEntry {
  const expandable = !filtering && node.children.length > 0;
  return {
    key: node.id,
    label: displayName(node),
    icon: iconOf(node),
    depth,
    target: { kind: 'mailbox', id: node.id },
    count: countOf(node),
    folder: node,
    expandable,
    expanded: expandable && options.expanded.has(node.id),
  };
}

/** The folder and, while it is open, everything below it. */
function branch(node: FolderNode, depth: number, options: DrawerOptions): DrawerEntry[] {
  const entry = folderEntry(node, depth, options, false);
  if (!entry.expanded) return [entry];
  return [entry, ...node.children.flatMap((child) => branch(child, depth + 1, options))];
}

const fixed = (key: string, label: string, icon: IconName, target: DrawerTarget): DrawerEntry => ({
  key,
  label,
  icon,
  depth: 0,
  target,
  count: null,
  folder: null,
  expandable: false,
  expanded: false,
});

/** The rows of the drawer for one account's folder roots. */
export function buildDrawer(roots: FolderNode[], options: DrawerOptions): DrawerModel {
  const total = flattenTree(roots, true).length;
  const showFilter = total > FILTER_MIN_FOLDERS;
  const found = showFilter ? filterFolders(roots, options.filter) : null;

  if (found) {
    const folders = flattenTree(roots, true)
      .filter((node) => found.shown.has(node.id))
      .map((node) => folderEntry(node, ancestorsOf(node).length, options, true));
    return { system: [], folders, showFilter, matches: found.matches.size };
  }

  const pinned = pinnedFolders(roots);
  const archive = findArchive(roots);
  const topArchive = archive && roots.includes(archive) ? archive : null;
  const special = SPECIAL_TYPES.flatMap((type) => roots.filter((node) => node.type === type));
  const used = new Set([...pinned, ...special, ...(topArchive ? [topArchive] : [])].map((node) => node.id));

  const system: DrawerEntry[] = [
    ...pinned.flatMap((node) => branch(node, 0, options)),
    fixed('starred', 'Starred', 'star', { kind: 'starred' }),
    ...special.filter((node) => node.type === 'draft').flatMap((node) => branch(node, 0, options)),
    ...(options.scheduled ? [fixed('scheduled', 'Scheduled', 'clock', { kind: 'scheduled' })] : []),
    fixed('reminders', 'Reminders', 'bell', { kind: 'reminders' }),
    ...(topArchive ? branch(topArchive, 0, options) : []),
    ...special.filter((node) => node.type !== 'draft').flatMap((node) => branch(node, 0, options)),
  ];
  const folders = roots.filter((node) => !used.has(node.id)).flatMap((node) => branch(node, 0, options));
  return { system, folders, showFilter, matches: null };
}

/** True when the row is the screen the mail list shows now: `current` is the `folder` parameter of the mail screen. */
export function isActiveEntry(entry: DrawerEntry, current: string): boolean {
  if (entry.target.kind === 'starred') return current === 'starred';
  return entry.target.kind === 'mailbox' && entry.target.id === current;
}

/** What a screen reader says for a row. */
export function entryAccessibilityLabel(entry: DrawerEntry): string {
  return entry.count === null ? entry.label : `${entry.label}, ${entry.count} unread`;
}

/** Folders of a drawer entry list that can be opened as a list. A container the server marks unselectable only opens or closes. */
export const isOpenable = (entry: DrawerEntry): boolean => entry.folder === null || isSelectable(entry.folder);
