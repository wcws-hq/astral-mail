import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_SAVED_SEARCHES, addSearch, describeSearch, isSearchable, normalizeSearches, removeSearch, renameSearch, scopeLabel } from '../../web/js/views/mail/saved-searches.js';

const ids = () => {
  let count = 0;
  return () => `id${(count += 1)}`;
};
const input = { name: 'Invoices', query: 'invoice', scope: 'subject', accountId: '0', path: 'INBOX' };

test('addSearch stores a normalized entry with a fresh id', () => {
  const result = addSearch([], { ...input, query: '  invoice  ' }, ids());
  assert.equal(result.ok, true);
  assert.deepEqual(result.list, [{ id: 'id1', name: 'Invoices', query: 'invoice', scope: 'subject', accountId: '0', path: 'INBOX' }]);
});

test('addSearch fills defaults and rejects short queries', () => {
  const result = addSearch([], { query: 'hello', scope: 'nonsense' }, ids());
  assert.equal(result.ok && result.entry.scope, 'subject_or_from');
  assert.equal(result.ok && result.entry.name, 'hello');
  assert.equal(result.ok && result.entry.path, 'INBOX');
  assert.equal(addSearch([], { query: 'a' }, ids()).ok, false);
  assert.equal(isSearchable(' a '), false);
  assert.equal(isSearchable('ab'), true);
});

test('saving the same search again renames it instead of duplicating', () => {
  const first = addSearch([], input, ids());
  const again = addSearch(first.list, { ...input, name: 'Bills' }, ids());
  assert.equal(again.list.length, 1);
  assert.equal(again.list[0].name, 'Bills');
  assert.equal(again.list[0].id, 'id1');
});

test('there is a limit of 25 saved searches', () => {
  const makeId = ids();
  let list = [];
  for (let index = 0; index < MAX_SAVED_SEARCHES; index += 1) list = addSearch(list, { ...input, query: `query ${index}` }, makeId).list;
  assert.equal(list.length, 25);
  const over = addSearch(list, { ...input, query: 'one more' }, makeId);
  assert.equal(over.ok, false);
  assert.match(over.reason, /25/);
});

test('rename and remove', () => {
  const list = addSearch([], input, ids()).list;
  assert.equal(renameSearch(list, 'id1', ' Bills ')[0].name, 'Bills');
  assert.equal(renameSearch(list, 'id1', '   '), list);
  assert.deepEqual(removeSearch(list, 'id1'), []);
  assert.equal(removeSearch(list, 'nope').length, 1);
});

test('normalizeSearches drops invalid and repeated entries and caps the list', () => {
  const raw = [{ id: 'a', query: 'hello', name: 'Hi', scope: 'body' }, { id: 'a', query: 'dupe' }, { id: '', query: 'noid' }, { id: 'b', query: 'x' }, 'text', null];
  assert.deepEqual(normalizeSearches(raw), [{ id: 'a', name: 'Hi', query: 'hello', scope: 'body', accountId: '0', path: 'INBOX' }]);
  assert.deepEqual(normalizeSearches({}), []);
  const many = Array.from({ length: 40 }, (_, index) => ({ id: `s${index}`, query: `query${index}` }));
  assert.equal(normalizeSearches(many).length, MAX_SAVED_SEARCHES);
});

test('descriptions use the scope labels', () => {
  assert.equal(scopeLabel('body'), 'Entire message');
  assert.equal(scopeLabel('nope'), 'Subject or sender');
  assert.equal(describeSearch({ query: 'tax', scope: 'from' }), 'tax in sender');
});
