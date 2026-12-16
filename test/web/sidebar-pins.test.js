/** The pinned main folders, the line under them, the junk folder behind every Spam action, and the session's hidden folder count. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applySpecialMailboxes, buildFolderTree, junkFolder, orderRoots } from '../../web/js/views/mail/folders.js';
import { hiddenCount, rememberHiddenCount, subscribeHidden } from '../../web/js/views/mail/hidden-folders.js';
import { pinnedFolders, separatorVisible } from '../../web/js/views/mail/sidebar-pins.js';
import { accountSection } from '../../web/js/views/mail/sidebar.js';

const box = (path, type, extra = {}) => ({ path, name: path, type, subscribed: true, children: [], ...extra });
const tree = (mailboxes, special, id = '0') => orderRoots(applySpecialMailboxes(buildFolderTree(id, { mailboxes }), special));
const markup = (account, roots, options = {}) => String(accountSection(account, roots, { kind: 'none' }, { multiple: false, filterText: '', ...options }));

describe('pinnedFolders', () => {
  it('returns Inbox, Sent and Trash in that order whatever order the server lists them', () => {
    const roots = tree([box('Trash', 'trash'), box('Drafts', 'draft'), box('Sent', 'sent'), box('Junk', 'junk'), box('INBOX', 'inbox'), box('Work', 'folder')]);
    assert.deepEqual(pinnedFolders(roots).map((node) => node.type), ['inbox', 'sent', 'trash']);
  });

  it('skips the ones the account lacks and never pins a subfolder', () => {
    const roots = tree([box('INBOX', 'inbox', { children: [box('INBOX/Sent', 'sent')] })]);
    assert.deepEqual(pinnedFolders(roots).map((node) => node.type), ['inbox']);
  });
});

describe('separatorVisible', () => {
  it('shows the line once the pinned block has reached the top of the scrolling area', () => {
    assert.equal(separatorVisible(120, 80), false, 'still below the top: nothing has scrolled under it');
    assert.equal(separatorVisible(80.4, 80), true, 'at the top, within a pixel');
    assert.equal(separatorVisible(60, 80), true, 'pushed past the top');
  });
});

describe('the sidebar section', () => {
  const roots = tree([
    box('INBOX', 'inbox', { expanded: true, children: [box('INBOX/Clients', 'folder')] }),
    box('Sent', 'sent'), box('Drafts', 'draft'), box('Junk', 'junk'), box('Trash', 'trash'), box('Work', 'folder'),
  ]);
  roots[0].expanded = true;

  it('puts the primary account\'s Inbox, Sent and Trash in the pinned block, once each', () => {
    const html = markup({ id: '0', name: 'Demo' }, roots);
    const block = html.slice(html.indexOf('data-nav-top'), html.indexOf('folderClients'));
    const pinned = [...block.matchAll(/data-folder-link="([^"]+)"/g)].map((match) => match[1]);
    assert.deepEqual(pinned, pinnedFolders(roots).map((node) => node.id));
    assert.equal(pinned.length, 3);
    for (const id of pinned) assert.equal(html.split(`data-folder-link="${id}"`).length, 2, `${id} is listed once`);
  });

  it('lists the subfolders of an expanded pinned folder in the scrolling list, after the pinned block', () => {
    const html = markup({ id: '0', name: 'Demo' }, roots);
    assert.ok(html.indexOf('folderClients') > html.indexOf('data-nav-top'));
    assert.equal((html.match(/data-nav-top/g) ?? []).length, 1);
  });

  it('pins nothing in another account and keeps its folders in the list', () => {
    const other = tree([box('INBOX', 'inbox'), box('Sent', 'sent')], undefined, '1');
    const html = markup({ id: '1', name: 'Work' }, other);
    assert.equal(html.includes('data-nav-top'), false);
    assert.equal([...html.matchAll(/data-folder-link="([^"]+)"/g)].length, 2);
  });

  it('draws the line only when told the list has scrolled', () => {
    assert.equal(markup({ id: '0', name: 'Demo' }, roots).includes('is-stuck'), false);
    assert.equal(markup({ id: '0', name: 'Demo' }, roots, { stuck: true }).includes('is-stuck'), true);
  });

  it('shows the quiet Settings link only after a check found hidden folders, and no notice block ever', () => {
    assert.equal(markup({ id: '0', name: 'Demo' }, roots).includes('Check in Settings'), false);
    const html = markup({ id: '0', name: 'Demo' }, roots, { hidden: 3 });
    assert.match(html, /Some folders may be hidden\. <a href="#\/settings\/mail">Check in Settings<\/a>/);
    assert.equal(html.includes('nav-hidden"'), false);
    assert.equal(html.includes('data-show-hidden'), false);
  });

  it('marks the Spam row, its count and its Empty action', () => {
    const counted = tree([box('INBOX', 'inbox'), box('Junk', 'junk')]);
    counted[1].unseen = 4;
    const html = markup({ id: '0', name: 'Demo' }, counted);
    assert.match(html, /data-special="junk"/);
    assert.match(html, /class="nav-count junk-count"/);
    assert.match(html, /data-empty-folder="0\/Junk"|data-empty-folder="[^"]*Junk"/);
  });
});

describe('junkFolder', () => {
  it('is the folder SOGo types junk', () => {
    assert.equal(junkFolder(tree([box('INBOX', 'inbox'), box('Junk E-mail', 'junk')])).path, 'Junk E-mail');
  });

  it('falls back to the account\'s special mailbox name', () => {
    const roots = tree([box('INBOX', 'inbox'), box('Bulk', 'folder'), box('Junk', 'folder')], { Junk: 'Bulk' });
    assert.equal(junkFolder(roots).path, 'Bulk');
    assert.equal(roots.find((node) => node.path === 'Junk').type, 'folder', 'another folder named Junk is left alone when the account names one');
  });

  it('falls back to a top-level folder named Junk or Spam when nothing names one, and never to a subfolder', () => {
    assert.equal(junkFolder(tree([box('INBOX', 'inbox'), box('Spam', 'folder')])).path, 'Spam');
    assert.equal(junkFolder(tree([box('INBOX', 'inbox', { children: [box('INBOX/Junk', 'folder')] })])), undefined);
  });
});

describe('the remembered hidden folder count', () => {
  it('is per account, starts at 0 and tells listeners only when it changes', () => {
    let calls = 0;
    const off = subscribeHidden(() => { calls += 1; });
    assert.equal(hiddenCount('9'), 0);
    rememberHiddenCount('9', 2);
    rememberHiddenCount('9', 2);
    assert.equal(hiddenCount('9'), 2);
    assert.equal(hiddenCount('8'), 0);
    rememberHiddenCount('9', 0);
    assert.equal(calls, 2);
    off();
  });
});
