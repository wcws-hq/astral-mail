import { SELECT_CHOICES, pageCounter, selectKeys, selectionState } from './list-toolbar-model';

const ROWS = [
  { key: 'a', read: false, flagged: true },
  { key: 'b', read: true, flagged: false },
  { key: 'c', read: false, flagged: false },
  { key: 'd', read: true, flagged: true },
  { key: 'e' },
];

test('the select menu offers six choices in a fixed order', () => {
  expect(SELECT_CHOICES.map((choice) => choice.label)).toStrictEqual([
    'All',
    'None',
    'Read',
    'Unread',
    'Starred',
    'Unstarred',
  ]);
  expect(new Set(SELECT_CHOICES.map((choice) => choice.id)).size).toBe(SELECT_CHOICES.length);
});

test('each select choice picks the matching rows on screen', () => {
  expect(selectKeys('all', ROWS)).toStrictEqual(['a', 'b', 'c', 'd', 'e']);
  expect(selectKeys('none', ROWS)).toStrictEqual([]);
  expect(selectKeys('read', ROWS)).toStrictEqual(['b', 'd']);
  expect(selectKeys('unread', ROWS)).toStrictEqual(['a', 'c']);
  expect(selectKeys('starred', ROWS)).toStrictEqual(['a', 'd']);
  expect(selectKeys('unstarred', ROWS)).toStrictEqual(['b', 'c']);
});

test('a row whose headers have not arrived is only picked by All', () => {
  const loading = [{ key: 'x' }];
  expect(selectKeys('all', loading)).toStrictEqual(['x']);
  for (const choice of ['read', 'unread', 'starred', 'unstarred', 'none'])
    expect(selectKeys(choice, loading)).toStrictEqual([]);
});

test('an unknown choice or no rows picks nothing', () => {
  expect(selectKeys('everything', ROWS)).toStrictEqual([]);
  expect(selectKeys('all', [])).toStrictEqual([]);
});

test('the select-all checkbox is empty, dashed or ticked', () => {
  expect(selectionState(0, 10)).toBe('none');
  expect(selectionState(3, 10)).toBe('some');
  expect(selectionState(10, 10)).toBe('all');
  expect(selectionState(12, 10)).toBe('all');
  expect(selectionState(0, 0)).toBe('none');
  expect(selectionState(2, 0)).toBe('none');
});

test('a long list reads "1-50 of 573" and is paged', () => {
  expect(pageCounter({ shown: 50, total: 573, pageSize: 50, selected: 0 })).toStrictEqual({
    text: '1-50 of 573',
    paged: true,
  });
  expect(pageCounter({ shown: 100, total: 573, pageSize: 50, selected: 0 })).toStrictEqual({
    text: '1-100 of 573',
    paged: true,
  });
  expect(pageCounter({ shown: 573, total: 573, pageSize: 50, selected: 0 })).toStrictEqual({
    text: '1-573 of 573',
    paged: true,
  });
  expect(pageCounter({ shown: 700, total: 573, pageSize: 50, selected: 0 })).toStrictEqual({
    text: '1-573 of 573',
    paged: true,
  });
});

test('a short list is a plain count and has no page buttons', () => {
  expect(pageCounter({ shown: 30, total: 30, pageSize: 50, selected: 0 })).toStrictEqual({
    text: '30 messages',
    paged: false,
  });
  expect(pageCounter({ shown: 50, total: 50, pageSize: 50, selected: 0 })).toStrictEqual({
    text: '50 messages',
    paged: false,
  });
  expect(pageCounter({ shown: 1, total: 1, pageSize: 50, selected: 0 })).toStrictEqual({
    text: '1 message',
    paged: false,
  });
  expect(pageCounter({ shown: 0, total: 0, pageSize: 50, selected: 0 })).toStrictEqual({ text: '', paged: false });
});

test('with a selection the counter says how many are selected and keeps the paging', () => {
  expect(pageCounter({ shown: 50, total: 573, pageSize: 50, selected: 3 })).toStrictEqual({
    text: '3 selected',
    paged: true,
  });
  expect(pageCounter({ shown: 30, total: 30, pageSize: 50, selected: 1 })).toStrictEqual({
    text: '1 selected',
    paged: false,
  });
});
