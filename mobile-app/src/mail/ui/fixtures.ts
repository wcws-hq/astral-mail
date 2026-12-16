/** Builders for tests of the mail screens: folders, list rows and messages. */
import { buildFolderTree, type FolderNode } from '../folders';
import type { ListRow } from '../message-list';
import type { MessageSummary, UidEntry } from '../messages';
import { mailboxId } from '../paths';

export function message(uid: number, patch: Partial<MessageSummary> = {}): MessageSummary {
  return {
    uid,
    subject: `Subject ${uid}`,
    from: [{ name: 'Ada Lovelace', email: 'ada@example.com' }],
    to: [{ name: 'Grace Hopper', email: 'grace@example.com' }],
    read: true,
    flagged: false,
    hasAttachment: false,
    answered: false,
    forwarded: false,
    priority: { level: 3, name: '' },
    date: '14:32',
    size: '2 KB',
    labels: [],
    ...patch,
  };
}

export function row(uid: number, patch: Partial<MessageSummary> = {}, entry: Partial<UidEntry> = {}): ListRow {
  const folderId = mailboxId('0', 'INBOX');
  return {
    key: `${folderId}:${uid}`,
    ref: { accountId: '0', path: 'INBOX' },
    folderId,
    folderName: 'Inbox',
    entry: { uid, level: 0, first: false, count: 1, ...entry },
    message: message(uid, patch),
  };
}

const mailbox = (path: string, type: string, children: unknown[] = [], flags: string[] = []) => ({
  path,
  type,
  name: path.split('/').pop() ?? path,
  flags,
  subscribed: true,
  children,
});

/** A typical account: system folders, an Archive, and a small tree of the person's own folders. */
export function sampleRoots(): FolderNode[] {
  return buildFolderTree('0', {
    mailboxes: [
      mailbox('Trash', 'trash'),
      mailbox('Projects', 'folder', [mailbox('Projects/Acme', 'folder'), mailbox('Projects/Beta', 'folder')]),
      mailbox('INBOX', 'inbox', [mailbox('INBOX/Receipts', 'folder')]),
      mailbox('Junk', 'junk'),
      mailbox('Sent', 'sent'),
      mailbox('Drafts', 'draft'),
      mailbox('Archive', 'folder'),
      mailbox('Shared', 'additional', [], ['noselect']),
    ],
  });
}
