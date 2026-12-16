/**
 * Which mailbox the reader's `folder` parameter names. The folder list knows the real IMAP path of every mailbox id; when
 * the list is not loaded (a link, a cold start offline) the id is decoded instead. SOGo's URL escaping drops non-ASCII
 * characters, so the folder list is always preferred.
 */
import type { MailboxRef } from '../api';
import type { FolderNode } from '../folders';

const FOLDER_PREFIX = 'folder';
const ESCAPES: Record<string, string> = {
  U: '_',
  D: '.',
  H: '#',
  A: '@',
  S: '*',
  C: ':',
  CO: ',',
  SP: ' ',
  SQ: "'",
  AM: '&',
  P: '+',
};
const TOKEN = /_(U|D|H|A|S|CO|C|SP|SQ|AM|P)_/g;
const DIGIT_GUARD = /^_(?=\d)/;
const ACCOUNT = /^\d+$/;

/** Inverse of paths.ts asCssIdentifier for one folder segment (without the 'folder' prefix). */
function unescapeSegment(value: string): string {
  return value.replace(DIGIT_GUARD, '').replace(TOKEN, (_whole, name: string) => ESCAPES[name] ?? '');
}

/** '0/folderINBOX/folderSub_SP_Folder' -> {accountId: '0', path: 'INBOX/Sub Folder'}; null when it is not a mailbox id. */
export function refFromMailboxId(id: string): MailboxRef | null {
  const [account, ...folders] = id.split('/');
  if (account === undefined || !ACCOUNT.test(account) || folders.length === 0) return null;
  if (!folders.every((segment) => segment.startsWith(FOLDER_PREFIX) && segment.length > FOLDER_PREFIX.length))
    return null;
  return {
    accountId: account,
    path: folders.map((segment) => unescapeSegment(segment.slice(FOLDER_PREFIX.length))).join('/'),
  };
}

export interface ResolvedFolder {
  ref: MailboxRef;
  /** The folder node when the folder list knows it. */
  folder: FolderNode | null;
}

export function resolveFolder(id: string | undefined, byId: ReadonlyMap<string, FolderNode>): ResolvedFolder | null {
  if (id === undefined || id === '') return null;
  const folder = byId.get(id);
  if (folder) return { ref: { accountId: folder.accountId, path: folder.path }, folder };
  const ref = refFromMailboxId(id);
  return ref ? { ref, folder: null } : null;
}
