import { buildFolderTree, flattenTree } from '../folders';
import { mailboxId } from '../paths';
import { must } from '../test-support';
import { refFromMailboxId, resolveFolder } from './folder-ref';

describe('refFromMailboxId', () => {
  it('reads the account and the IMAP path of a mailbox id', () => {
    expect(refFromMailboxId('0/folderINBOX')).toEqual({ accountId: '0', path: 'INBOX' });
    expect(refFromMailboxId('1/folderINBOX/folderClients')).toEqual({ accountId: '1', path: 'INBOX/Clients' });
  });

  it('undoes the escaping of SOGo folder names', () => {
    for (const path of ['INBOX/My Folder', 'Archive/2026', 'Work/a.b_c', "Tom's & Jerry", '100%', 'a+b@c:d,e#f*g']) {
      const id = mailboxId('0', path);
      // Non-ASCII characters are dropped by SOGo's escaping, so only ASCII names round-trip.
      expect(refFromMailboxId(id)).toEqual({ accountId: '0', path });
    }
  });

  it('refuses ids that are not mailbox ids', () => {
    expect(refFromMailboxId('starred')).toBeNull();
    expect(refFromMailboxId('0')).toBeNull();
    expect(refFromMailboxId('x/folderINBOX')).toBeNull();
    expect(refFromMailboxId('0/INBOX')).toBeNull();
    expect(refFromMailboxId('0/folder')).toBeNull();
  });
});

describe('resolveFolder', () => {
  const roots = buildFolderTree('0', {
    mailboxes: [{ path: 'INBOX', name: 'INBOX', type: 'inbox', children: [{ path: 'INBOX/Café', name: 'Café' }] }],
  });
  const byId = new Map(flattenTree(roots, true).map((node) => [node.id, node]));

  it('prefers the folder list, which keeps names the id cannot', () => {
    const found = must(resolveFolder(mailboxId('0', 'INBOX/Café'), byId));
    expect(found.ref).toEqual({ accountId: '0', path: 'INBOX/Café' });
    expect(found.folder?.name).toBe('Café');
  });

  it('decodes the id when the folder list does not have it yet', () => {
    expect(resolveFolder('0/folderINBOX', new Map())).toEqual({ ref: { accountId: '0', path: 'INBOX' }, folder: null });
  });

  it('is null without a usable id', () => {
    expect(resolveFolder(undefined, byId)).toBeNull();
    expect(resolveFolder('', byId)).toBeNull();
    expect(resolveFolder('starred', byId)).toBeNull();
  });
});
