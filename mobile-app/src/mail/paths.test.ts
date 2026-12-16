import {
  asCssIdentifier,
  destinationFolder,
  isAttachmentProxyUrl,
  mailboxId,
  mailboxSegments,
  messageSegments,
  toProxyUrl,
} from './paths';

describe('paths', () => {
  it('escapes folder names like SOGo does', () => {
    expect(asCssIdentifier('My Folder')).toBe('My_SP_Folder');
    expect(asCssIdentifier('a.b_c')).toBe('a_D_b_U_c');
    expect(asCssIdentifier('R&D+Ops')).toBe('R_AM_D_P_Ops');
    expect(asCssIdentifier('2026')).toBe('_2026');
    expect(asCssIdentifier('Caf\u00e9')).toBe('Caf');
  });

  it('builds mailbox and message paths', () => {
    expect(mailboxId('0', 'INBOX/Sub Folder')).toBe('0/folderINBOX/folderSub_SP_Folder');
    expect(mailboxSegments(2, 'INBOX')).toStrictEqual(['2', 'folderINBOX']);
    expect(messageSegments('0', 'Projects/My Team', 12)).toStrictEqual([
      '0',
      'folderProjects',
      'folderMy_SP_Team',
      '12',
    ]);
    expect(destinationFolder('0', 'Archive')).toBe('/0/folderArchive');
    expect(mailboxSegments('0', '')).toStrictEqual(['0']);
  });

  it('maps SOGo generated URLs to the proxy', () => {
    const own = 'demo@example.test';
    expect(
      toProxyUrl('https://mail.example/SOGo/so/demo%40example.test/Mail/0/folderINBOX/5/2/a%20b.png?x=1', own),
    ).toBe('/api/sogo/me/Mail/0/folderINBOX/5/2/a%20b.png?x=1');
    expect(toProxyUrl('/SOGo/so/other/Mail/0/folderINBOX/5/2/a.png', own)).toBe(
      '/api/sogo/other/Mail/0/folderINBOX/5/2/a.png',
    );
    expect(toProxyUrl('https://elsewhere.example/img.png', own)).toBe(null);
    expect(toProxyUrl('not a url ::', own)).toBe(null);
  });

  it('only allows message part URLs to be fetched for message content', () => {
    expect(isAttachmentProxyUrl('/api/sogo/me/Mail/0/folderINBOX/5/2/photo.png')).toBe(true);
    expect(isAttachmentProxyUrl('/api/sogo/me/Mail/0/folderINBOX/folderSub/5/1.2/photo.png')).toBe(true);
    expect(isAttachmentProxyUrl('/api/sogo/me/Mail/0/folderINBOX/5/markMessageRead')).toBe(false);
    expect(isAttachmentProxyUrl('/api/sogo/me/Mail/0/folderDrafts/newDraft1/delete')).toBe(false);
    expect(isAttachmentProxyUrl('/api/sogo/me/Calendar/personal')).toBe(false);
  });
});
