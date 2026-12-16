/**
 * Pure rules of the mail home: the filter chips, which list a `folder` parameter points at, and the words of the empty
 * states. Web reference: web/js/views/mail/list.js (CHIPS, IMPORTANT_CHIP, importantLabel).
 */
import { findByType, flattenTree, displayName, type FolderNode } from '../folders';
import { NO_FILTERS, starredFolders, type ListFilters, type ListChip, type ListTarget } from '../message-list';
import type { Label } from '../messages';
import { mailboxId } from '../paths';

export type ChipId = ListChip | 'important';

export interface ChipDef {
  id: ChipId;
  label: string;
}

const CHIPS: ChipDef[] = [
  { id: 'all', label: 'All' },
  { id: 'unread', label: 'Unread' },
  { id: 'starred', label: 'Starred' },
  { id: 'attachments', label: 'Attachments' },
];

/** The label named Important (SOGo's first default label), when the user has one. */
export const importantLabel = (labels: readonly Label[]): Label | undefined =>
  labels.find((label) => label.name.trim().toLowerCase() === 'important');

/** All, Unread, Starred and Attachments; Important is added when a label named Important exists. */
export function listChips(labels: readonly Label[]): ChipDef[] {
  return importantLabel(labels) ? [...CHIPS, { id: 'important', label: 'Important' }] : CHIPS;
}

/** The list filters a chip stands for. Important filters by the label, which is not the star. */
export function filtersForChip(chip: ChipId, labels: readonly Label[]): ListFilters {
  if (chip === 'important') {
    const label = importantLabel(labels);
    return { ...NO_FILTERS, labels: label ? [label.id] : [] };
  }
  return { ...NO_FILTERS, chip };
}

/** A chip that no longer exists (the Important label was removed) falls back to All. */
export const usableChip = (chip: ChipId, labels: readonly Label[]): ChipId =>
  listChips(labels).some((entry) => entry.id === chip) ? chip : 'all';

export interface ResolvedList {
  target: ListTarget | null;
  /** The folder shown, null for Starred and while the folders are not known yet. */
  folder: FolderNode | null;
  /** The mailbox id, or 'starred'. */
  id: string;
  title: string;
  /** The folder type, '' for Starred. */
  type: string;
}

const first = (value: string | string[] | undefined): string =>
  Array.isArray(value) ? (value[0] ?? '') : (value ?? '');

/**
 * Which list a `folder` parameter names: a mailbox id, 'starred', or nothing (the primary account's inbox). The target is
 * null until the folder tree has been loaded, or when the parameter names a folder that does not exist.
 */
export function resolveList(
  param: string | string[] | undefined,
  trees: ReadonlyMap<string, FolderNode[]>,
  byId: ReadonlyMap<string, FolderNode>,
): ResolvedList {
  const wanted = first(param);
  if (wanted === 'starred') {
    return {
      target: { kind: 'starred', folders: starredFolders(new Map(trees)) },
      folder: null,
      id: 'starred',
      title: 'Starred',
      type: '',
    };
  }
  const inbox = findByType(trees.get('0') ?? [], 'inbox');
  const folder = wanted === '' ? inbox : byId.get(wanted);
  if (!folder) return { target: null, folder: null, id: wanted || mailboxId('0', 'INBOX'), title: '', type: '' };
  return { target: { kind: 'folder', folder }, folder, id: folder.id, title: displayName(folder), type: folder.type };
}

/** Every selectable folder of an account, in tree order: what a search over All looks in. */
export function searchableFolders(roots: FolderNode[]): FolderNode[] {
  return flattenTree(roots, true).filter((node) => !node.flags.includes('noselect'));
}

export interface EmptyCopy {
  icon: 'inbox' | 'star' | 'paperclip' | 'search' | 'mail' | 'tag';
  title: string;
  text: string;
}

/** What to say when a list has no messages. Plain words, never a sample or a count. */
export function emptyCopy({
  chip,
  folderType,
  starred,
  labelled = false,
}: {
  chip: ChipId;
  folderType: string;
  starred: boolean;
  /** A label from the drawer narrows the list. */
  labelled?: boolean;
}): EmptyCopy {
  if (labelled) return { icon: 'tag', title: 'No messages with this label', text: 'Messages you label show up here.' };
  if (chip === 'unread') return { icon: 'mail', title: 'No unread messages', text: 'Everything here has been read.' };
  if (chip === 'starred' || starred) {
    return { icon: 'star', title: 'No starred messages', text: 'Star a message to find it here quickly.' };
  }
  if (chip === 'attachments') {
    return {
      icon: 'paperclip',
      title: 'No messages with attachments',
      text: 'Messages that carry files show up here.',
    };
  }
  if (chip === 'important') {
    return { icon: 'tag', title: 'Nothing marked important', text: 'Messages with your Important label show up here.' };
  }
  if (folderType === 'inbox')
    return { icon: 'inbox', title: 'Your inbox is empty', text: 'New messages will show up here.' };
  if (folderType === 'draft')
    return { icon: 'mail', title: 'No drafts', text: 'A message you start and leave is kept here.' };
  if (folderType === 'sent')
    return { icon: 'mail', title: 'Nothing sent yet', text: 'Messages you send are kept here.' };
  if (folderType === 'trash')
    return { icon: 'inbox', title: 'The trash is empty', text: 'Deleted messages wait here.' };
  if (folderType === 'junk')
    return { icon: 'inbox', title: 'No spam', text: 'Messages reported as spam are kept here.' };
  return { icon: 'inbox', title: 'This folder is empty', text: 'There are no messages in it.' };
}

/** The empty state of a search that found nothing. */
export const NO_RESULTS: EmptyCopy = {
  icon: 'search',
  title: 'No messages found',
  text: 'Try other words, or search in another place.',
};
