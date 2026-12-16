/**
 * A mailbox with very many folders (dev/mock/deep-folders.ts, shaped like SOGo 5.12.13's folder list, see
 * dev/mock/folder-tree.ts): every folder must be reachable in the sidebar, nothing dropped or listed twice, ids unique, deep
 * links open their branches, the filter finds folders inside collapsed branches, and unread count requests stay bounded.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deepFolders, DEEP_WITH_MAIL, encodeMailboxName } from '../../dev/mock/deep-folders.ts';
import { buildTree } from '../../dev/mock/folder-tree.ts';
import { href, parseHash } from '../../web/js/core/router.js';
import {
  FILTER_MIN_FOLDERS,
  MAX_UNSEEN_IDS,
  ancestorsOf,
  applySpecialMailboxes,
  buildFolderTree,
  expandAncestors,
  filterFolders,
  findArchive,
  flattenTree,
  folderTrail,
  isSelectable,
  matchRange,
  orderRoots,
  setAllExpanded,
  uncountedTargets,
  unseenTargets,
} from '../../web/js/views/mail/folders.js';
import { folderFilterField, folderOptions, wireFolderFilter } from '../../web/js/views/mail/pickers.js';
import { folderSegments, parseMailRoute } from '../../web/js/views/mail/route.js';
import { accountSection } from '../../web/js/views/mail/sidebar.js';

const system = (path, type) => ({ path, type, name: path, subscribed: true });
const SYSTEM = [system('INBOX', 'inbox'), system('Drafts', 'draft'), system('Sent', 'sent'), system('Trash', 'trash'), system('Junk', 'junk'), { path: 'Archive', type: 'folder', name: 'Archive', subscribed: true }];
const SPECIAL = { Drafts: 'Drafts', Sent: 'Sent', Trash: 'Trash', Junk: 'Junk' };
const LISTED = [...SYSTEM, ...deepFolders()];

/** What the sidebar gets: SOGo's list with only subscribed folders (SOGoMailShowSubscribedFoldersOnly) or with all of them. */
function load(folders = LISTED, { all = false, subscribedOnly = false } = {}) {
  return orderRoots(applySpecialMailboxes(buildFolderTree('0', { mailboxes: buildTree(folders, all, subscribedOnly) }), SPECIAL));
}

const section = (roots, { target = { kind: 'none' }, filterText = '', subscribedOnly = false } = {}) => String(accountSection({ id: '0', name: 'Demo' }, roots, target, { multiple: false, filterText, subscribedOnly }));
const linkIds = (markup) => [...markup.matchAll(/data-folder-link="([^"]+)"/g)].map((match) => match[1]).filter((id) => id.includes('/folder'));

describe('the fixture is what it claims to be', () => {
  it('has 64 folders directly under the inbox, six levels below it, and the awkward names', () => {
    const paths = deepFolders().map((folder) => folder.path);
    assert.equal(paths.filter((path) => path.split('/').length === 2).length >= 64, true);
    assert.equal(Math.max(...paths.map((path) => path.split('/').length)), 7);
    assert.equal(new Set(paths).size, paths.length);
    for (const name of ['Café', '日本語', 'R&D', 'v1.2 Release notes', 'Sales ∕ EMEA', 'Archive', '2024']) assert.equal(deepFolders().some((folder) => folder.name === name), true, name);
    assert.equal(deepFolders().filter((folder) => folder.name === 'Invoices').length >= 10, true);
    assert.equal(deepFolders().some((folder) => !folder.subscribed), true);
    for (const path of paths) assert.match(path, /^[\x20-\x7e]+$/, 'IMAP names are sent in modified UTF-7, so a path is plain ASCII');
  });

  it('encodes names like an IMAP server (RFC 3501 5.1.3)', () => {
    assert.equal(encodeMailboxName('Café'), 'Caf&AOk-');
    assert.equal(encodeMailboxName('日本語'), '&ZeVnLIqe-');
    assert.equal(encodeMailboxName('R&D'), 'R&-D');
  });

  it('lists folders like SOGo does: ancestors of a listed folder are made up, children sort by name', () => {
    const roots = load(LISTED, { subscribedOnly: true });
    const legacy = flattenTree(roots, true).find((node) => node.path === 'INBOX/Legacy');
    assert.equal(legacy?.type, 'additional');
    assert.deepEqual(legacy?.flags, ['noselect']);
    assert.equal(isSelectable(legacy), false);
    const keep = flattenTree(roots, true).find((node) => node.path === 'INBOX/Legacy/2019/Keep me');
    assert.equal(keep?.type, 'folder');
    assert.equal(keep?.parent?.type, 'additional');
    const names = roots.find((node) => node.type === 'inbox').children.filter((node) => node.type === 'folder').map((node) => node.name.toLowerCase());
    assert.deepEqual(names, [...names].sort());
    assert.equal(flattenTree(roots, true).every((node) => node.subscribed === false), true, 'the plain list never says who is subscribed, only the list of all folders does');
  });
});

describe('every folder of a large mailbox is reachable', () => {
  for (const mode of [{ all: true }, { subscribedOnly: true }]) {
    it(`keeps every listed node once, with unique ids and paths (${Object.keys(mode)[0]})`, () => {
      const roots = load(LISTED, mode);
      const nodes = flattenTree(roots, true);
      assert.equal(new Set(nodes.map((node) => node.id)).size, nodes.length);
      assert.equal(new Set(nodes.map((node) => node.path)).size, nodes.length);
      const expected = LISTED.filter((folder) => mode.all || folder.subscribed || folder.type !== 'folder').map((folder) => folder.path);
      for (const path of expected) assert.equal(nodes.some((node) => node.path === path), true, path);
      for (const node of nodes) assert.equal(node.parent ? ancestorsOf(node).at(-1) === node.parent : ancestorsOf(node).length === 0, true);
      if (mode.all) assert.equal(nodes.length, LISTED.length);
    });
  }

  it('opens every folder from its route, whatever it is called', () => {
    const roots = load(LISTED, { all: true });
    const nodes = flattenTree(roots, true);
    const known = new Set(nodes.map((node) => node.path));
    for (const node of nodes) {
      const route = parseHash(href('mail', ...folderSegments('0', node.path))).path;
      assert.deepEqual(parseMailRoute(route, (account, path) => known.has(path)), { kind: 'folder', accountId: '0', path: node.path }, node.path);
    }
  });

  it('shows full paths so folders that share a name can be told apart', () => {
    const nodes = flattenTree(load(LISTED, { all: true }), true).filter(isSelectable);
    const trails = nodes.map(folderTrail);
    assert.equal(new Set(trails).size, trails.length);
    assert.equal(folderTrail(nodes.find((node) => node.path.endsWith('Raw files'))), 'Inbox / Clients / Acme Corp / Projects / Website redesign / Assets / Raw files');
    assert.equal(folderTrail(nodes.find((node) => node.name === 'Café')), 'Inbox / Café');
    const options = folderOptions(nodes, (node) => node.id);
    assert.equal(new Set(options.map((option) => option.label)).size, options.length);
    assert.equal(String(folderFilterField(FILTER_MIN_FOLDERS)), '');
    assert.match(String(folderFilterField(FILTER_MIN_FOLDERS + 1)), /data-option-filter/);
  });
});

describe('the sidebar draws the whole tree', () => {
  it('lists every folder once when everything is expanded, however deep', () => {
    const roots = load(LISTED, { all: true });
    setAllExpanded(roots, true);
    const ids = linkIds(section(roots));
    const selectable = flattenTree(roots, true).filter(isSelectable).map((node) => node.id);
    assert.equal(new Set(ids).size, ids.length, 'no folder is listed twice');
    assert.deepEqual([...ids].sort(), [...selectable].sort());
  });

  it('opens nothing by itself, then lists a branch below its folder when expanded (also for the inbox)', () => {
    const roots = load(LISTED, { all: true });
    assert.equal(linkIds(section(roots)).length, 6, 'only the inbox, sent, drafts, archive, junk and trash are listed');
    const inbox = roots.find((node) => node.type === 'inbox');
    inbox.expanded = true;
    const direct = new Set(inbox.children.map((node) => node.id));
    const shown = new Set(linkIds(section(roots)));
    for (const id of direct) if (isSelectable(inbox.children.find((node) => node.id === id))) assert.equal(shown.has(id), true, id);
    assert.equal(inbox.children.length >= 64, true);
  });

  it('keeps a folder named Archive under the inbox in its own place and lists it once', () => {
    const roots = load(LISTED, { all: true });
    setAllExpanded(roots, true);
    const ids = linkIds(section(roots));
    assert.equal(ids.filter((id) => id === '0/folderINBOX/folderArchive').length, 1);
    assert.equal(ids.filter((id) => id === '0/folderArchive').length, 1);
    assert.equal(findArchive(roots).path, 'Archive', 'the top-level Archive is the one the Archive button files into');
    const only = load(LISTED.filter((folder) => folder.path !== 'Archive'), { all: true });
    assert.equal(findArchive(only).path, 'INBOX/Archive');
    setAllExpanded(only, true);
    const idsOnly = linkIds(section(only));
    assert.equal(idsOnly.filter((id) => id === '0/folderINBOX/folderArchive').length, 1);
    const none = load(LISTED.filter((folder) => !/^(INBOX\/)?Archive$/.test(folder.path)), { all: true });
    assert.equal(findArchive(none), undefined, 'an Archive folder under any other parent is an ordinary folder');
  });

  it('still draws the top-level Archive, Reminders and Starred when there is no Drafts folder at the top', () => {
    const roots = load(LISTED.filter((folder) => folder.type !== 'draft'), { all: true });
    const ids = linkIds(section(roots));
    assert.equal(ids.includes('0/folderArchive'), true);
    const markup = section(roots);
    assert.match(markup, /data-folder-link="reminders"/);
    assert.match(markup, /data-folder-link="starred"/);
  });

  it('draws nested rows with a capped indent, the full path as a tooltip and names that may be cut', () => {
    const roots = load(LISTED, { all: true });
    setAllExpanded(roots, true);
    const markup = section(roots);
    const depths = [...markup.matchAll(/--depth:(\d+)/g)].map((match) => Number(match[1]));
    assert.equal(Math.max(...depths), 5);
    assert.match(markup, /title="Inbox \/ Clients \/ Acme Corp \/ Projects \/ Website redesign \/ Assets \/ Raw files"/);
    assert.match(markup, /R&amp;D/);
    assert.match(markup, /日本語/);
  });

  it('shows the filter box only for more than 20 folders, and the hint only when the server lists subscribed folders only', () => {
    const small = load(SYSTEM, { all: true });
    assert.equal(flattenTree(small, true).length <= FILTER_MIN_FOLDERS, true);
    assert.doesNotMatch(section(small), /data-folder-filter/);
    const big = load(LISTED, { all: true });
    assert.match(section(big), /data-folder-filter="0"/);
    assert.doesNotMatch(section(big), /Only subscribed folders are listed/);
    assert.match(section(big, { subscribedOnly: true }), /Only subscribed folders are listed/);
  });

  it('makes up the unsubscribed parents of a subscribed folder as labels, not links', () => {
    const roots = load(LISTED, { subscribedOnly: true });
    setAllExpanded(roots, true);
    const markup = section(roots, { subscribedOnly: true });
    assert.match(markup, /nav-static" title="Inbox \/ Legacy"/);
    assert.equal(linkIds(markup).includes('0/folderINBOX/folderLegacy/folder_2019/folderKeep_SP_me'), true);
    assert.equal(linkIds(markup).includes('0/folderINBOX/folderLegacy/folder_2018/folderQ1'), false, 'unsubscribed folders are the server\'s to list; Manage folders shows them');
  });

  it('filters across collapsed branches, keeps the way to each match and marks the matching text', () => {
    const roots = load(LISTED, { all: true });
    const found = filterFolders(roots, 'invoices');
    const matching = flattenTree(roots, true).filter((node) => node.name.toLowerCase().includes('invoices'));
    assert.equal(found.matches.size, matching.length);
    for (const id of found.shown) {
      const node = flattenTree(roots, true).find((entry) => entry.id === id);
      assert.equal(node.parent === null || found.shown.has(node.parent.id), true, 'a shown folder always has its parent shown');
    }
    const markup = section(roots, { filterText: 'Invoices' });
    assert.equal((markup.match(/<mark>/g) ?? []).length, matching.length);
    assert.match(markup, /<mark>Invoices<\/mark>/);
    assert.doesNotMatch(markup, /Banking/);
    assert.match(markup, new RegExp(`${matching.length} folders match`));
    assert.doesNotMatch(markup, /data-toggle-folder/, 'the filter decides what is open, so rows have no expand arrow');
    assert.match(section(roots, { filterText: '日本' }), /<mark>日本<\/mark>語/);
    assert.match(section(roots, { filterText: 'qqqq' }), /No folder matches "qqqq"\./);
    assert.equal(filterFolders(roots, '   '), null);
    assert.deepEqual(matchRange('Café', 'FÉ'), [2, 4]);
    assert.equal(matchRange('Café', ''), null);
  });
});

describe('expansion', () => {
  it('opens the branches above a deep folder and says whether it had to', () => {
    const roots = load(LISTED, { all: true });
    const path = 'INBOX/Clients/Acme Corp/Projects/Website redesign/Assets/Raw files';
    assert.equal(flattenTree(roots).some((node) => node.path === path), false);
    assert.equal(expandAncestors(roots, path), true);
    assert.equal(flattenTree(roots).some((node) => node.path === path), true);
    assert.equal(expandAncestors(roots, path), false);
    assert.equal(expandAncestors(roots, 'No/Such/Folder'), false);
    const leaf = flattenTree(roots, true).find((node) => node.path === 'INBOX/Banking');
    assert.equal(expandAncestors(roots, leaf.path), false);
    assert.equal(expandAncestors(roots, leaf.path, true), true, 'a folder that is about to get its first subfolder is opened too');
    assert.equal(leaf.expanded, true);
    const rendered = section(roots, { target: { kind: 'folder', accountId: '0', path } });
    assert.match(rendered, /is-active/);
  });

  it('expands and collapses everything, reporting when nothing changed', () => {
    const roots = load(LISTED, { all: true });
    assert.equal(setAllExpanded(roots, false), false);
    assert.equal(setAllExpanded(roots, true), true);
    assert.equal(flattenTree(roots).length, flattenTree(roots, true).length);
    assert.equal(setAllExpanded(roots, true), false);
    assert.equal(setAllExpanded(roots, false), true);
    assert.equal(flattenTree(roots).length, roots.length);
  });
});

describe('unread counts for a large tree', () => {
  const countable = (roots) => flattenTree(roots, true).filter(isSelectable).length;

  it('asks about the inbox and the folders on screen, never more than the limit', () => {
    const roots = load(LISTED, { all: true });
    const trees = new Map([['0', roots]]);
    assert.equal(countable(roots) > MAX_UNSEEN_IDS, true, 'the fixture has more folders than one request may ask about');
    const collapsed = unseenTargets(trees, false);
    assert.equal(collapsed[0], '0/folderINBOX');
    assert.equal(collapsed.length, roots.filter(isSelectable).length);
    setAllExpanded(roots, true);
    for (const fetchAll of [false, true]) {
      const ids = unseenTargets(trees, fetchAll);
      assert.equal(ids.length, MAX_UNSEEN_IDS);
      assert.equal(new Set(ids).size, ids.length);
      assert.equal(ids[0], '0/folderINBOX');
    }
    assert.equal(unseenTargets(trees, true, 5).length, 5);
  });

  it('puts folders on screen first, then folders with a known count, and others only when every folder is wanted', () => {
    const roots = load(LISTED, { all: true });
    const trees = new Map([['0', roots]]);
    const hidden = flattenTree(roots, true).find((node) => node.path === 'INBOX/Clients/Acme Corp/Invoices/2025');
    const other = flattenTree(roots, true).find((node) => node.path === 'INBOX/Banking');
    hidden.unseen = 4;
    assert.equal(unseenTargets(trees, false).includes(hidden.id), true);
    assert.equal(unseenTargets(trees, false).includes(other.id), false, 'collapsed and never counted');
    const all = unseenTargets(trees, true, 1000);
    assert.equal(all.includes(other.id), true);
    assert.equal(all.indexOf(hidden.id) < all.indexOf(other.id), true);
    assert.equal(all.length, countable(roots));
  });

  it('asks for the folders that just came into view and have no count, in one bounded list', () => {
    const roots = load(LISTED, { all: true });
    const trees = new Map([['0', roots]]);
    const inbox = roots.find((node) => node.type === 'inbox');
    assert.equal(uncountedTargets(trees).includes(inbox.id), true);
    for (const node of flattenTree(roots)) node.unseen = 0;
    assert.deepEqual(uncountedTargets(trees), []);
    inbox.expanded = true;
    const fresh = uncountedTargets(trees);
    assert.equal(fresh.length, inbox.children.filter(isSelectable).length);
    assert.equal(fresh.every((id) => id !== inbox.id), true);
    setAllExpanded(roots, true);
    for (const node of flattenTree(roots, true)) node.unseen = undefined;
    assert.equal(uncountedTargets(trees).length, MAX_UNSEEN_IDS);
    assert.equal(uncountedTargets(trees, 3).length, 3);
  });

  it('has mail in the folders the mock seeds, so counts can be seen in the browser', () => {
    const known = new Set(LISTED.map((folder) => folder.path));
    for (const path of DEEP_WITH_MAIL) assert.equal(known.has(path), true, path);
  });
});

it('findHiddenFolders lists the selectable, unsubscribed folders the sidebar list lacks, at any depth', async () => {
  const { findHiddenFolders } = await import('../../web/js/views/mail/hidden-folders.js');
  const all = buildFolderTree('0', { mailboxes: [
    { path: 'INBOX', type: 'inbox', name: 'INBOX', subscribed: true, children: [
      { path: 'INBOX/Shown', type: 'folder', name: 'Shown', subscribed: true, children: [] },
      { path: 'INBOX/Hidden', type: 'folder', name: 'Hidden', subscribed: false, children: [
        { path: 'INBOX/Hidden/Deep', type: 'folder', name: 'Deep', subscribed: false, children: [] },
      ] },
      { path: 'INBOX/Label only', type: 'folder', name: 'Label only', subscribed: false, flags: ['noselect'], children: [] },
      { path: 'INBOX/Off but listed', type: 'folder', name: 'Off but listed', subscribed: false, children: [] },
    ] },
  ] });
  const listed = buildFolderTree('0', { mailboxes: [
    { path: 'INBOX', type: 'inbox', name: 'INBOX', subscribed: true, children: [
      { path: 'INBOX/Shown', type: 'folder', name: 'Shown', subscribed: true, children: [] },
      { path: 'INBOX/Off but listed', type: 'folder', name: 'Off but listed', subscribed: false, children: [] },
    ] },
  ] });
  assert.deepEqual(findHiddenFolders(listed, all).map((node) => node.path), ['INBOX/Hidden', 'INBOX/Hidden/Deep']);
  assert.deepEqual(findHiddenFolders(all, all), [], 'a list that already has every folder hides none');
});

it('wireFolderFilter fills the folder choices of a short list that has no filter box, and narrows a long one', () => {
  const entries = [{ value: 'INBOX', label: 'Inbox' }, { value: 'Archive', label: 'Archive' }, { value: 'Projects/Astral', label: 'Projects / Astral' }];
  const values = (select) => [...select.innerHTML.matchAll(/<option value="([^"]*)"/g)].map((match) => match[1]);
  const fakeSelect = () => ({
    innerHTML: '',
    selectedIndex: -1,
    get options() {
      return values(this);
    },
  });

  const short = fakeSelect();
  wireFolderFilter({ querySelector: () => null }, short, entries);
  assert.deepEqual(values(short), ['INBOX', 'Archive', 'Projects/Astral'], 'a mailbox with few folders still offers them');

  const long = fakeSelect();
  const filter = { value: '', listeners: [], addEventListener(type, listener) { this.listeners.push(listener); } };
  wireFolderFilter({ querySelector: () => filter }, long, entries);
  assert.deepEqual(values(long), ['INBOX', 'Archive', 'Projects/Astral']);
  filter.value = 'astral';
  for (const listener of filter.listeners) listener();
  assert.deepEqual(values(long), ['Projects/Astral']);
  assert.equal(long.selectedIndex, 0);
});
