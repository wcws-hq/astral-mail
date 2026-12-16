import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isDownloadPath, isEmbeddablePath, resolveSogoPath } from '../server/sogo-path.ts';

const OWN = 'alice@example.test';

function path(rest: string): string | undefined {
  const result = resolveSogoPath(rest, OWN);
  return result.ok ? result.path : undefined;
}

describe('resolveSogoPath', () => {
  it('maps "me" to the signed-in user and keeps encoded segments', () => {
    assert.equal(path('me/Mail/0/folderINBOX/changes'), '/SOGo/so/alice%40example.test/Mail/0/folderINBOX/changes');
    assert.equal(path('me/Mail/0/folderINBOX%2FSub/12/view'), '/SOGo/so/alice%40example.test/Mail/0/folderINBOX%2FSub/12/view');
    assert.equal(path('me/Calendar/personal/'), '/SOGo/so/alice%40example.test/Calendar/personal/');
  });

  it('allows preference endpoints for the signed-in user only', () => {
    assert.equal(path('me/jsonDefaults'), '/SOGo/so/alice%40example.test/jsonDefaults');
    assert.equal(path('me/Preferences/save'), '/SOGo/so/alice%40example.test/Preferences/save');
    assert.equal(path('bob@example.test/jsonDefaults'), undefined);
  });

  it('allows addressing another user for shared folders', () => {
    assert.equal(path('bob@example.test/Calendar/personal'), '/SOGo/so/bob%40example.test/Calendar/personal');
  });

  it('rejects areas outside mail, calendar, contacts and preferences', () => {
    for (const rest of ['me/ControlPanel/Products', 'me/Administration', 'me/Mail2', 'me', '', 'me/foo/Mail']) {
      assert.equal(path(rest), undefined, rest);
    }
  });

  it('rejects traversal, control characters and malformed encoding', () => {
    for (const rest of [
      'me/Mail/../../Administration',
      'me/Mail/%2e%2e/x',
      'me/Mail/..%2f..%2fx',
      'me/Mail/%5c..%5cx',
      'me/Mail/a%00b',
      'me/Mail/%zz',
      'me/Mail//double',
      'me/Mail/.',
      'bad uid/Mail/x',
    ]) {
      assert.equal(path(rest), undefined, rest);
    }
  });

  it('reaches a mail folder with a backslash in its name, but a backslash never stands in for a slash', () => {
    assert.equal(path('me/Mail/0/folderINBOX/folderBack%5Cslash/view'), '/SOGo/so/alice%40example.test/Mail/0/folderINBOX/folderBack%5Cslash/view');
    for (const rest of [
      'me/Mail/0/folderINBOX%5C..%5C..%5CAdministration',
      'me/Mail/0/folderINBOX/..%5Cx',
      'me/Mail/0/folderINBOX/x%5C..',
      'me/Mail/0/folderINBOX/.%5Cx',
      'me/Mail/0/folderINBOX%5CexportFolder',
      'me/Mail/0/folderINBOX/exportFolder%5Cx',
      'me%5CMail/0/folderINBOX/view',
      'me/Mail%5C0/folderINBOX/view',
    ]) {
      assert.equal(path(rest), undefined, rest);
    }
    const upstream = path('me/Mail/0/folderINBOX/12/2/x%5Cdelete');
    assert.ok(upstream);
    assert.equal(isEmbeddablePath(upstream), false, 'an action name behind a backslash is not a file an element may load');
  });

  it('rejects absurdly long or deep paths', () => {
    assert.equal(path(`me/Mail/${'a'.repeat(3000)}`), undefined);
    assert.equal(path(`me/Mail/${Array.from({ length: 30 }, () => 'a').join('/')}`), undefined);
  });
});

describe('read-only user actions', () => {
  it('allows user search for the signed-in user and folder search for other users, both read-only', () => {
    const own = resolveSogoPath('me/usersSearch', OWN);
    assert.ok(own.ok && own.readOnly);
    assert.equal(own.ok && own.path, '/SOGo/so/alice%40example.test/usersSearch');
    const foreign = resolveSogoPath('bob@example.test/foldersSearch', OWN);
    assert.ok(foreign.ok && foreign.readOnly);
    assert.equal(foreign.ok && foreign.path, '/SOGo/so/bob%40example.test/foldersSearch');
  });

  it('does not let user search or preferences be addressed to another user', () => {
    assert.equal(path('bob@example.test/usersSearch'), undefined);
    assert.equal(path('bob@example.test/jsonSettings'), undefined);
  });

  it('marks module paths as writable', () => {
    const result = resolveSogoPath('me/Mail/0/folderINBOX', OWN);
    assert.ok(result.ok && !result.readOnly);
  });
});

describe('attendee free/busy lookup', () => {
  it('allows exactly <uid>/freebusy.ifb/ajaxRead for own and other users, read-only', () => {
    for (const owner of ['me', 'bob@example.test']) {
      const result = resolveSogoPath(`${owner}/freebusy.ifb/ajaxRead`, OWN);
      assert.ok(result.ok && result.readOnly, owner);
    }
    assert.equal(path('bob@example.test/freebusy.ifb/ajaxRead'), '/SOGo/so/bob%40example.test/freebusy.ifb/ajaxRead');
  });

  it('rejects other freebusy paths', () => {
    assert.equal(path('me/freebusy.ifb/other'), undefined);
    assert.equal(path('me/freebusy.ifb'), undefined);
    assert.equal(path('me/freebusy.ifb/ajaxRead/extra'), undefined);
  });
});

describe('isEmbeddablePath', () => {
  const upstream = (rest: string): string => {
    const result = resolveSogoPath(rest, OWN);
    assert.ok(result.ok, rest);
    return result.path;
  };

  it('allows message parts, attachments by name and contact photos', () => {
    for (const rest of [
      'me/Mail/0/folderINBOX/12/2',
      'me/Mail/0/folderINBOX/12/2.1',
      'me/Mail/0/folderINBOX%2FSub/12/2/README',
      'me/Mail/0/folderINBOX/12/2/photo.png',
      'me/Mail/0/folderINBOX/12/2.1.3/Report%20Q3%20%C3%BCn%C3%AFcode%20%281%29.pdf',
      'me/Mail/0/folderINBOX%2FSub/12/2/%E5%86%99%E7%9C%9F%20copy.png',
      'me/Mail/0/folderINBOX/12/3.2/notes%2Fv2.txt',
      'me/Contacts/personal/card-1.vcf/photo',
    ]) {
      assert.equal(isEmbeddablePath(upstream(rest)), true, rest);
    }
  });

  it('refuses every SOGo action, folder operation and other area', () => {
    for (const rest of [
      'me/Mail/0/folderINBOX/emptyTrash',
      'me/Mail/0/folderINBOX/12/2/accept',
      'me/Mail/0/folderINBOX/12/2/invite.ics/accept',
      'me/Mail/0/folderINBOX/12/delete',
      'me/Mail/0/folderINBOX/12',
      'me/Mail/0/folderINBOX/12/archiveAttachments',
      'me/Mail/0/folderINBOX/12/view',
      'me/Mail/0/folderINBOX/12/2/moveMessages',
      'me/Mail/mailAccounts',
      'me/Calendar/personal/x/delete',
      'me/Calendar/personal/',
      'me/Contacts/personal/card-1.vcf/delete',
      'me/Contacts/personal/card-1.vcf/photo/more',
      'me/Preferences/jsonDefaults',
      'me/jsonDefaults',
    ]) {
      assert.equal(isEmbeddablePath(upstream(rest)), false, rest);
    }
  });

  it('refuses an action name dressed up as a file name: behind an encoded slash, in another case, with a parameter, dots or spaces', () => {
    for (const rest of [
      'me/Mail/0/folderINBOX/12/2/x%2Fdelete',
      'me/Mail/0/folderINBOX/12/2/delete%2Fx.png',
      'me/Mail/0/folderINBOX/12/2/DELETE',
      'me/Mail/0/folderINBOX/12/2/delete%20',
      'me/Mail/0/folderINBOX/12/2/%20markMessageRead',
      'me/Mail/0/folderINBOX/12/2/accept.',
      'me/Mail/0/folderINBOX/12/2/accept%3Bx=1',
    ]) {
      assert.equal(isEmbeddablePath(upstream(rest)), false, rest);
    }
    for (const rest of ['me/Mail/0/folderINBOX/12/2/delete-me.png', 'me/Mail/0/folderINBOX/12/2/accepted.pdf', 'me/Mail/0/folderINBOX/12/2/notes%2Fsaved.txt']) {
      assert.equal(isEmbeddablePath(upstream(rest)), true, rest);
    }
  });

  it('refuses malformed upstream paths', () => {
    for (const bad of ['/SOGo/so/x/Mail/0/folderINBOX/12/2/%zz', '/other/so/x/Mail/0/folderINBOX/12/2', '']) assert.equal(isEmbeddablePath(bad), false, bad);
  });
});

describe('isDownloadPath', () => {
  const upstream = (rest: string): string => {
    const result = resolveSogoPath(rest, OWN);
    assert.ok(result.ok, rest);
    return result.path;
  };

  it('allows the downloads the app links to: a message, its attachments, a calendar and an address book profile', () => {
    for (const rest of [
      'me/Mail/0/folderINBOX/12/export',
      'me/Mail/0/folderINBOX/folderSub/12/archiveAttachments',
      'me/Calendar/personal.ics/export',
      'bob@example.com/Calendar/team.ics/export',
      'me/Contacts/personal/mobileconfig',
    ]) {
      assert.equal(isDownloadPath(upstream(rest)), true, rest);
    }
  });

  it('refuses everything that changes something, and anything that is not exactly one of those addresses', () => {
    for (const rest of [
      'me/Mail/0/folderINBOX/markRead',
      'me/Mail/0/folderTrash/emptyTrash',
      'me/Mail/0/folderINBOX/delete',
      'me/Mail/0/folderINBOX/export',
      'me/Mail/0/folderINBOX/12/markMessageRead',
      'me/Mail/0/folderINBOX/12/export/x',
      'me/Mail/0/folderINBOX/12/Export',
      'me/Mail/0/folderINBOX/12/2/export',
      'me/Mail/0/folderINBOX/12/export/',
      'me/Mail/x/folderINBOX/12/export',
      'me/Calendar/personal/export',
      'me/Calendar/personal.ics/delete',
      'me/Calendar/personal.ics/export/x',
      'me/Calendar/personal/1.ics/export',
      'me/Contacts/personal/x.vcf/mobileconfig',
      'me/Contacts/personal/delete',
      'me/Preferences/mobileconfig',
      'me/jsonDefaults',
    ]) {
      assert.equal(isDownloadPath(upstream(rest)), false, rest);
    }
    for (const bad of ['/SOGo/so/x/Mail/0/folderINBOX/12/%zz', '/other/so/x/Mail/0/folderINBOX/12/export', '']) assert.equal(isDownloadPath(bad), false, bad);
  });
});

describe('folder zip download', () => {
  it('is never passed to SOGo', () => {
    assert.equal(resolveSogoPath('me/Mail/0/folderINBOX/exportFolder', 'demo').ok, false);
    assert.equal(resolveSogoPath('me/Mail/0/folderProjects/folderAstral/exportFolder', 'demo').ok, false);
  });

  it('is refused under every spelling a server on the way could read as the same name', () => {
    for (const rest of [
      'me/Mail/0/folderINBOX/ExportFolder',
      'me/Mail/0/folderINBOX/EXPORTFOLDER',
      'me/Mail/0/folderINBOX/export%46older',
      'me/Mail/0/folderINBOX/exportFolder/',
      'me/Mail/0/folderINBOX/exportFolder/x',
      'me/Mail/0/folderINBOX/exportFolder%2F',
      'me/Mail/0/folderINBOX%2FexportFolder',
      'me/Mail/0/folderINBOX/exportFolder%20',
      'me/Mail/0/folderINBOX/%20exportFolder',
      'me/Mail/0/folderINBOX/exportFolder.',
      'me/Mail/0/folderINBOX/exportFolder;x=1',
      'me/Mail/0/folderINBOX/exportFolder%3Bjsessionid=1',
    ]) {
      assert.equal(resolveSogoPath(rest, 'demo').ok, false, rest);
    }
    assert.equal(resolveSogoPath('me/Mail/0/folderexportFolder/view', 'demo').ok, true, 'a folder of that name is still a folder');
    assert.equal(resolveSogoPath('me/Mail/0/folderINBOX/12/2/exportFolder.zip', 'demo').ok, true, 'and so is an attachment whose name only starts with it');
  });
});
