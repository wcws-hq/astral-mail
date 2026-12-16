import { mailboxId } from '../paths';
import { draftHref, folderHref, outboxEditHref, parseComposeParams, parseMailboxId } from './route';

describe('parseMailboxId', () => {
  it('reads the account and path of a mailbox id', () => {
    expect(parseMailboxId('0/folderINBOX')).toEqual({ accountId: '0', path: 'INBOX' });
    expect(parseMailboxId('1/folderINBOX/folderSub')).toEqual({ accountId: '1', path: 'INBOX/Sub' });
  });

  it('undoes the escaping of SOGo folder names', () => {
    for (const path of ['My Folder', 'a.b#c@d', '_x', '5th', 'Rock & Roll+', "it's:ok,fine*", 'Drafts/2030']) {
      expect(parseMailboxId(mailboxId('0', path))).toEqual({ accountId: '0', path });
    }
  });

  it('rejects anything that is not a mailbox id', () => {
    expect(parseMailboxId('starred')).toBeNull();
    expect(parseMailboxId('x/folderINBOX')).toBeNull();
    expect(parseMailboxId('0/INBOX')).toBeNull();
  });
});

describe('parseComposeParams', () => {
  it('reads a reply', () => {
    expect(parseComposeParams({ mode: 'reply', folder: '0/folderINBOX', uid: '12' })).toEqual({
      mode: 'reply',
      folder: '0/folderINBOX',
      uid: 12,
    });
  });

  it('opens a new message for an unknown mode and ignores a bad uid', () => {
    expect(parseComposeParams({ mode: 'evil', uid: 'abc' })).toEqual({ mode: 'new' });
    expect(parseComposeParams({})).toEqual({ mode: 'new' });
    expect(parseComposeParams({ uid: '-3' })).toEqual({ mode: 'new' });
  });

  it('takes the first of a repeated parameter and the mailto fields', () => {
    expect(
      parseComposeParams({ to: ['a@x.com', 'b@x.com'], subject: 'Hi', body: 'Text', cc: '', outbox: 'o1' }),
    ).toEqual({
      mode: 'new',
      to: 'a@x.com',
      subject: 'Hi',
      body: 'Text',
      outbox: 'o1',
    });
  });
});

describe('links', () => {
  it('build routes the mail screens understand', () => {
    expect(draftHref('0', 'Drafts', 7)).toBe('/compose?mode=draft&folder=0%2FfolderDrafts&uid=7');
    expect(folderHref('0', 'Drafts')).toBe('/?folder=0%2FfolderDrafts');
    expect(outboxEditHref('o1')).toBe('/compose?mode=new&outbox=o1');
  });
});
