import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyOperations } from '../../web/js/core/astral-settings.js';
import {
  FOLDER_COLORS_PATH, NO_COLOR, PALETTE, colorOf, dropFolderColors, folderKey, isPaletteId, movedPath, moveFolderColors, normalizeColors, renamedPath, setFolderColor,
} from '../../web/js/views/mail/folder-colors.js';

test('the palette has ten unique ids', () => {
  assert.equal(PALETTE.length, 10);
  assert.equal(new Set(PALETTE.map((color) => color.id)).size, 10);
  assert.ok(PALETTE.every((color) => color.label !== '' && isPaletteId(color.id)));
  assert.equal(isPaletteId(NO_COLOR), false);
  assert.equal(isPaletteId('chartreuse'), false);
});

test('folder keys are the IMAP path, with an account prefix for extra accounts', () => {
  assert.equal(folderKey('0', 'INBOX/Receipts'), 'INBOX/Receipts');
  assert.equal(folderKey('0', '/INBOX//Receipts/'), 'INBOX/Receipts');
  assert.equal(folderKey('2', 'Work'), '@2/Work');
  assert.equal(folderKey('0', ''), '');
});

test('normalizeColors keeps only valid entries', () => {
  assert.deepEqual(normalizeColors({ INBOX: 'blue', Bad: 'puce', '': 'red', '/Slash/': 'red', 'A/B': 'teal' }), { INBOX: 'blue', 'A/B': 'teal' });
  assert.deepEqual(normalizeColors(null), {});
  assert.deepEqual(normalizeColors(['red']), {});
  assert.deepEqual(normalizeColors('red'), {});
});

test('setFolderColor sets, replaces and removes without mutating', () => {
  const start = { A: 'red' };
  const added = setFolderColor(start, 'B', 'green');
  assert.deepEqual(added, { A: 'red', B: 'green' });
  assert.deepEqual(start, { A: 'red' });
  assert.deepEqual(setFolderColor(added, 'A', 'blue'), { A: 'blue', B: 'green' });
  assert.deepEqual(setFolderColor(added, 'A', NO_COLOR), { B: 'green' });
  assert.equal(setFolderColor(start, 'A', 'red'), start);
  assert.equal(setFolderColor(start, 'A', 'nonsense'), start);
  assert.equal(setFolderColor(start, '', 'red'), start);
  assert.equal(colorOf(added, 'B'), 'green');
  assert.equal(colorOf(added, 'C'), '');
});

test('renaming or moving a folder moves its color and its subfolders', () => {
  const colors = { Work: 'red', 'Work/Q1': 'blue', 'Workshop': 'green', Other: 'teal' };
  assert.deepEqual(moveFolderColors(colors, 'Work', 'Jobs'), { Jobs: 'red', 'Jobs/Q1': 'blue', Workshop: 'green', Other: 'teal' });
  assert.equal(moveFolderColors(colors, 'Nothing', 'Else'), colors);
  assert.equal(moveFolderColors(colors, 'Work', 'Work'), colors);
  assert.deepEqual(moveFolderColors({ A: 'red', B: 'blue' }, 'A', 'B'), { B: 'red' });
  assert.equal(renamedPath('Work/Q1', 'Q2'), 'Work/Q2');
  assert.equal(renamedPath('Work', 'Jobs'), 'Jobs');
  assert.equal(movedPath('Work/Q1', 'Archive'), 'Archive/Q1');
  assert.equal(movedPath('Work/Q1', ''), 'Q1');
});

test('deleting a folder drops its color and its subfolders', () => {
  const colors = { Work: 'red', 'Work/Q1': 'blue', Workshop: 'green' };
  assert.deepEqual(dropFolderColors(colors, 'Work'), { Workshop: 'green' });
  assert.equal(dropFolderColors(colors, 'Missing'), colors);
});

test('storing colors leaves every other settings key untouched', () => {
  const settings = { Mail: { SortingState: ['date', '0'] }, Calendar: { View: 'week' }, AstralMail: { layout: { listFraction: 0.5 }, savedSearches: [{ id: 'x' }] } };
  const next = applyOperations(settings, [{ path: [FOLDER_COLORS_PATH], value: setFolderColor({}, 'INBOX/Receipts', 'blue') }]);
  assert.deepEqual(next.Mail, settings.Mail);
  assert.deepEqual(next.Calendar, settings.Calendar);
  assert.deepEqual(next.AstralMail.layout, { listFraction: 0.5 });
  assert.deepEqual(next.AstralMail.savedSearches, [{ id: 'x' }]);
  assert.deepEqual(normalizeColors(JSON.parse(JSON.stringify(next.AstralMail.folderColors))), { 'INBOX/Receipts': 'blue' });
});
