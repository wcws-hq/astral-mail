import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SELECT_CHOICES, pageCounter, selectKeys, selectionState } from '../../web/js/views/mail/list-toolbar-model.js';

const ROWS = [
  { key: 'a', read: false, flagged: true },
  { key: 'b', read: true, flagged: false },
  { key: 'c', read: false, flagged: false },
  { key: 'd', read: true, flagged: true },
  { key: 'e' },
];

test('the select menu offers six choices in a fixed order', () => {
  assert.deepEqual(SELECT_CHOICES.map((choice) => choice.label), ['All', 'None', 'Read', 'Unread', 'Starred', 'Unstarred']);
  assert.equal(new Set(SELECT_CHOICES.map((choice) => choice.id)).size, SELECT_CHOICES.length);
});

test('each select choice picks the matching rows on screen', () => {
  assert.deepEqual(selectKeys('all', ROWS), ['a', 'b', 'c', 'd', 'e']);
  assert.deepEqual(selectKeys('none', ROWS), []);
  assert.deepEqual(selectKeys('read', ROWS), ['b', 'd']);
  assert.deepEqual(selectKeys('unread', ROWS), ['a', 'c']);
  assert.deepEqual(selectKeys('starred', ROWS), ['a', 'd']);
  assert.deepEqual(selectKeys('unstarred', ROWS), ['b', 'c']);
});

test('a row whose headers have not arrived is only picked by All', () => {
  const loading = [{ key: 'x' }];
  assert.deepEqual(selectKeys('all', loading), ['x']);
  for (const choice of ['read', 'unread', 'starred', 'unstarred', 'none']) assert.deepEqual(selectKeys(choice, loading), [], choice);
});

test('an unknown choice or no rows picks nothing', () => {
  assert.deepEqual(selectKeys('everything', ROWS), []);
  assert.deepEqual(selectKeys('all', []), []);
});

test('the select-all checkbox is empty, dashed or ticked', () => {
  assert.equal(selectionState(0, 10), 'none');
  assert.equal(selectionState(3, 10), 'some');
  assert.equal(selectionState(10, 10), 'all');
  assert.equal(selectionState(12, 10), 'all', 'a selection larger than the rows on screen still counts as all');
  assert.equal(selectionState(0, 0), 'none');
  assert.equal(selectionState(2, 0), 'none', 'nothing on screen means nothing to tick');
});

test('a long list reads "1-50 of 573" and is paged', () => {
  assert.deepEqual(pageCounter({ shown: 50, total: 573, pageSize: 50, selected: 0 }), { text: '1-50 of 573', paged: true });
  assert.deepEqual(pageCounter({ shown: 100, total: 573, pageSize: 50, selected: 0 }), { text: '1-100 of 573', paged: true });
  assert.deepEqual(pageCounter({ shown: 573, total: 573, pageSize: 50, selected: 0 }), { text: '1-573 of 573', paged: true });
  assert.deepEqual(pageCounter({ shown: 700, total: 573, pageSize: 50, selected: 0 }), { text: '1-573 of 573', paged: true }, 'never past the total');
});

test('a short list is a plain count and has no page buttons', () => {
  assert.deepEqual(pageCounter({ shown: 30, total: 30, pageSize: 50, selected: 0 }), { text: '30 messages', paged: false });
  assert.deepEqual(pageCounter({ shown: 50, total: 50, pageSize: 50, selected: 0 }), { text: '50 messages', paged: false });
  assert.deepEqual(pageCounter({ shown: 1, total: 1, pageSize: 50, selected: 0 }), { text: '1 message', paged: false });
  assert.deepEqual(pageCounter({ shown: 0, total: 0, pageSize: 50, selected: 0 }), { text: '', paged: false });
});

test('with a selection the counter says how many are selected and keeps the paging', () => {
  assert.deepEqual(pageCounter({ shown: 50, total: 573, pageSize: 50, selected: 3 }), { text: '3 selected', paged: true });
  assert.deepEqual(pageCounter({ shown: 30, total: 30, pageSize: 50, selected: 1 }), { text: '1 selected', paged: false });
});
