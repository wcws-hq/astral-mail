import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  SEARCH_ID,
  buildSections,
  flattenSections,
  moveActive,
  parseRecent,
  pushRecent,
  rankItems,
  readRecent,
  scoreItem,
  scoreWord,
  writeRecent,
} from '../../web/js/core/palette.js';
import { parseRowKey, replyRoute, stepIndex } from '../../web/js/views/mail/list-commands.js';

const item = (id, label, group = 'Actions', extra = {}) => ({ id, label, group, run: () => undefined, ...extra });
const ITEMS = [
  item('compose', 'Compose a new message', 'Actions', { keywords: ['write', 'email'] }),
  item('theme', 'Switch to light theme', 'Actions', { keywords: ['dark', 'appearance'] }),
  item('signout', 'Sign out', 'Actions', { keywords: ['log out'] }),
  item('inbox', 'Inbox', 'Go to', { keywords: ['open'] }),
  item('sent', 'Sent', 'Go to'),
  item('calendar', 'Calendar', 'Go to'),
  item('folder-news', 'Newsletters', 'Folders'),
  item('settings-filters', 'Filters', 'Settings', { keywords: ['settings'] }),
];
const search = (text) => item(SEARCH_ID, `Search mail for "${text}"`, 'Search');

describe('scoreWord', () => {
  it('rejects text that does not contain the letters in order', () => {
    assert.equal(scoreWord('xyz', 'Inbox'), null);
    assert.equal(scoreWord('xni', 'Inbox'), null);
  });

  it('ranks a prefix above a word start above the middle of a word above a scattered match', () => {
    const prefix = scoreWord('sen', 'Sent');
    const wordStart = scoreWord('sen', 'Message sent');
    const middle = scoreWord('ent', 'Sent');
    const scattered = scoreWord('snt', 'Sent');
    assert.ok(prefix > wordStart, 'prefix beats word start');
    assert.ok(wordStart > middle, 'word start beats middle');
    assert.ok(middle > scattered, 'contiguous beats scattered');
    assert.ok(scattered > 0);
  });

  it('prefers shorter texts and ignores case and surrounding space', () => {
    assert.ok(scoreWord('in', 'Inbox') > scoreWord('in', 'Inbox archive for the year'));
    assert.equal(scoreWord('  INB ', 'inbox'), scoreWord('inb', 'Inbox'));
  });

  it('with wordsOnly needs the query to start a word and refuses scattered letters', () => {
    assert.notEqual(scoreWord('set', 'settings', true), null);
    assert.equal(scoreWord('tings', 'open settings', true), null);
    assert.equal(scoreWord('in', 'settings', true), null);
    assert.equal(scoreWord('stg', 'settings', true), null);
    assert.notEqual(scoreWord('stg', 'settings'), null);
    assert.notEqual(scoreWord('set', 'open settings', true), null);
  });

  it('does not let a short query find every item through a shared keyword', () => {
    const sections = [item('a', 'General', 'Settings', { keywords: ['settings'] }), item('b', 'Inbox', 'Go to')];
    assert.deepEqual(rankItems(sections, 'in').map((entry) => entry.item.id), ['b']);
  });

  it('gives an empty query a neutral score', () => {
    assert.equal(scoreWord('', 'anything'), 0);
  });
});

describe('scoreItem and rankItems', () => {
  it('needs every word to match somewhere', () => {
    assert.notEqual(scoreItem('new msg', ITEMS[0]), null);
    assert.equal(scoreItem('new zebra', ITEMS[0]), null);
  });

  it('matches keywords and the group name, but less than the label', () => {
    const byLabel = scoreItem('compose', ITEMS[0]);
    const byKeyword = scoreItem('write', ITEMS[0]);
    assert.ok(byLabel > byKeyword);
    assert.notEqual(scoreItem('go to', ITEMS[3]), null);
  });

  it('orders by score and keeps the original order on ties', () => {
    const ranked = rankItems(ITEMS, 'in').map((entry) => entry.item.id);
    assert.equal(ranked[0], 'inbox');
    const tie = rankItems([item('a', 'Alpha one'), item('b', 'Alpha one')], 'alpha').map((entry) => entry.item.id);
    assert.deepEqual(tie, ['a', 'b']);
  });

  it('finds nothing for a query that matches no item', () => {
    assert.deepEqual(rankItems(ITEMS, 'qqqq'), []);
  });
});

describe('buildSections', () => {
  it('with no query lists recent items first, then the groups in their fixed order, without repeats', () => {
    const sections = buildSections(ITEMS, '', { recentIds: ['sent', 'gone', 'compose'] });
    assert.deepEqual(sections.map((section) => section.title), ['Recent', 'Actions', 'Go to', 'Folders', 'Settings']);
    assert.deepEqual(sections[0].items.map((entry) => entry.id), ['sent', 'compose']);
    const ids = flattenSections(sections).map((entry) => entry.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(ids.length, ITEMS.length);
  });

  it('with a query puts the group of the best match first and the search item last', () => {
    const sections = buildSections(ITEMS, 'cal', { searchItem: search });
    assert.equal(sections[0].title, 'Go to');
    assert.equal(sections[0].items[0].id, 'calendar');
    assert.equal(sections.at(-1).title, 'Search');
    assert.equal(flattenSections(sections).at(-1).label, 'Search mail for "cal"');
  });

  it('offers only the mail search when nothing matches', () => {
    const sections = buildSections(ITEMS, 'hello there', { searchItem: search });
    assert.equal(sections.length, 1);
    assert.equal(sections[0].items[0].id, SEARCH_ID);
  });

  it('shows no search item without a query or without a search builder', () => {
    assert.ok(!flattenSections(buildSections(ITEMS, '', { searchItem: search })).some((entry) => entry.id === SEARCH_ID));
    assert.ok(!flattenSections(buildSections(ITEMS, 'inbox')).some((entry) => entry.id === SEARCH_ID));
  });

  it('keeps the search text as typed, so special characters stay text', () => {
    const [section] = buildSections([], '<b>&', { searchItem: search });
    assert.equal(section.items[0].label, 'Search mail for "<b>&"');
  });
});

describe('moveActive', () => {
  it('wraps at both ends and starts from the right edge', () => {
    assert.equal(moveActive(0, 3, 1), 1);
    assert.equal(moveActive(2, 3, 1), 0);
    assert.equal(moveActive(0, 3, -1), 2);
    assert.equal(moveActive(-1, 3, 1), 0);
    assert.equal(moveActive(-1, 3, -1), 2);
    assert.equal(moveActive(0, 0, 1), -1);
  });
});

describe('recent items', () => {
  it('moves a repeated id to the front and keeps five', () => {
    let list = [];
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) list = pushRecent(list, id);
    assert.deepEqual(list, ['f', 'e', 'd', 'c', 'b']);
    assert.deepEqual(pushRecent(list, 'c'), ['c', 'f', 'e', 'd', 'b']);
  });

  it('reads stored text defensively', () => {
    assert.deepEqual(parseRecent('["a","a",1,"b"]'), ['a', 'b']);
    assert.deepEqual(parseRecent('not json'), []);
    assert.deepEqual(parseRecent('{"a":1}'), []);
    assert.deepEqual(parseRecent(null), []);
  });

  it('round-trips through storage and survives storage that throws', () => {
    const data = new Map();
    const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
    writeRecent(['x', 'y'], storage);
    assert.deepEqual(readRecent(storage), ['x', 'y']);
    const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    assert.deepEqual(readRecent(broken), []);
    assert.doesNotThrow(() => writeRecent(['x'], broken));
  });
});

describe('list command helpers', () => {
  it('steps through rows without wrapping', () => {
    assert.equal(stepIndex(-1, 5, 1), 0);
    assert.equal(stepIndex(-1, 5, -1), 0);
    assert.equal(stepIndex(2, 5, 1), 3);
    assert.equal(stepIndex(4, 5, 1), 4);
    assert.equal(stepIndex(0, 5, -1), 0);
    assert.equal(stepIndex(0, 0, 1), -1);
  });

  it('splits a row key into folder id and uid', () => {
    assert.deepEqual(parseRowKey('0/folderINBOX:42'), { folderId: '0/folderINBOX', uid: 42 });
    assert.equal(parseRowKey('nonsense'), null);
    assert.equal(parseRowKey('0/folderINBOX:abc'), null);
  });

  it('builds the same composer address as the message view', () => {
    assert.equal(replyRoute('reply', { accountId: '0', path: 'INBOX/Sub folder' }, 7), '#/compose?action=reply&account=0&folder=INBOX%2FSub%20folder&uid=7');
  });
});
