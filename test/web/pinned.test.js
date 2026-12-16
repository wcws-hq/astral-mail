import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyOperations } from '../../web/js/core/astral-settings.js';
import {
  DEFAULT_SHOW, MAX_PINS, PINNED_PATH, SHOW_CHOICES, addPin, groupByFolder, isPinned, normalizePin, normalizePins, normalizeShow, pinFor, pinKey, pinsForFolder, reconcilePins, removePin, removePins,
} from '../../web/js/views/mail/pinned.js';

const inbox = { accountId: '0', path: 'INBOX', type: 'inbox' };
const entry = (uid, extra = {}) => ({ accountId: '0', path: 'INBOX', uid, subject: `Subject ${uid}`, from: 'Ada', time: 1000 + uid, ...extra });

test('a message becomes a clean entry, anything else is rejected', () => {
  assert.deepEqual(normalizePin({ accountId: 0, path: 'INBOX', uid: 7, subject: '  Hello   world ', from: 'Ada', time: 12.9, extra: 'x' }), { accountId: '0', path: 'INBOX', uid: 7, subject: 'Hello world', from: 'Ada', time: 12 });
  assert.equal(normalizePin(null), null);
  assert.equal(normalizePin([]), null);
  assert.equal(normalizePin({ ...entry(1), accountId: 'x' }), null);
  assert.equal(normalizePin({ ...entry(1), accountId: '' }), null);
  assert.equal(normalizePin({ ...entry(1), path: '' }), null);
  assert.equal(normalizePin({ ...entry(1), path: 'IN\nBOX' }), null);
  assert.equal(normalizePin({ ...entry(1), path: 'a'.repeat(513) }), null);
  assert.equal(normalizePin({ ...entry(1), uid: 0 }), null);
  assert.equal(normalizePin({ ...entry(1), uid: 1.5 }), null);
  assert.equal(normalizePin({ ...entry(1), uid: '3' }), null);
  assert.equal(normalizePin({ ...entry(1), uid: 2 ** 32 }), null);
});

test('text fields are trimmed and capped, a bad time becomes zero', () => {
  const pin = normalizePin({ ...entry(1), subject: 's'.repeat(500), from: 42, time: 'soon' });
  assert.equal(pin.subject.length, 200);
  assert.equal(pin.from, '');
  assert.equal(pin.time, 0);
  assert.equal(normalizePin({ ...entry(1), time: -5 }).time, 0);
});

test('a stored list keeps valid entries once each and at most the cap', () => {
  assert.deepEqual(normalizePins('nope'), []);
  assert.deepEqual(normalizePins(undefined), []);
  assert.deepEqual(normalizePins([entry(1), { bad: true }, entry(1, { subject: 'Again' }), entry(2)]).map((pin) => pin.uid), [1, 2]);
  const many = Array.from({ length: MAX_PINS + 20 }, (_, index) => entry(index + 1));
  const kept = normalizePins(many);
  assert.equal(kept.length, MAX_PINS);
  assert.equal(kept[0]?.uid, 1);
});

test('pinning puts the message first and refuses duplicates', () => {
  const first = addPin([], entry(1));
  assert.equal(first.status, 'added');
  const second = addPin(first.pins, entry(2));
  assert.deepEqual(second.pins.map((pin) => pin.uid), [2, 1]);
  const again = addPin(second.pins, entry(1));
  assert.equal(again.status, 'exists');
  assert.equal(again.pins, second.pins);
  const invalid = addPin(second.pins, { ...entry(3), uid: -1 });
  assert.equal(invalid.status, 'invalid');
  assert.equal(invalid.pins, second.pins);
});

test('the list is capped: a full list refuses a new pin and keeps what it has', () => {
  let pins = [];
  for (let uid = 1; uid <= MAX_PINS; uid += 1) pins = addPin(pins, entry(uid)).pins;
  assert.equal(pins.length, MAX_PINS);
  const refused = addPin(pins, entry(999));
  assert.equal(refused.status, 'full');
  assert.equal(refused.pins, pins);
  const room = addPin(removePin(pins, '0', 'INBOX', 5), entry(999));
  assert.equal(room.status, 'added');
  assert.equal(room.pins.length, MAX_PINS);
});

test('unpinning removes one message and returns the same list when it was not pinned', () => {
  const pins = [entry(1), entry(2), entry(3, { path: 'Archive' })];
  assert.deepEqual(removePin(pins, '0', 'INBOX', 2).map((pin) => pin.uid), [1, 3]);
  assert.equal(removePin(pins, '0', 'INBOX', 9), pins);
  assert.equal(removePin(pins, '1', 'INBOX', 1), pins);
  assert.equal(isPinned(pins, '0', 'Archive', 3), true);
  assert.equal(isPinned(pins, '0', 'INBOX', 3), false);
});

test('messages that left their folder lose their pins', () => {
  const pins = [entry(1), entry(2), entry(3, { path: 'Archive' })];
  assert.deepEqual(removePins(pins, [{ accountId: '0', path: 'INBOX', uid: 1 }, { accountId: '0', path: 'INBOX', uid: 3 }]).map((pin) => pin.uid), [2, 3]);
  assert.equal(removePins(pins, [{ accountId: '0', path: 'Sent', uid: 1 }]), pins);
  assert.equal(removePins(pins, []), pins);
});

test('the inbox shows every pin of its account, other folders only their own and only when asked', () => {
  const pins = [entry(1), entry(2, { path: 'Archive' }), entry(3, { accountId: '1' })];
  assert.deepEqual(pinsForFolder(pins, inbox, 'inbox').map((pin) => pin.uid), [1, 2]);
  assert.deepEqual(pinsForFolder(pins, inbox, 'all').map((pin) => pin.uid), [1, 2]);
  assert.deepEqual(pinsForFolder(pins, inbox, 'off'), []);
  const archive = { accountId: '0', path: 'Archive', type: 'folder' };
  assert.deepEqual(pinsForFolder(pins, archive, 'inbox'), []);
  assert.deepEqual(pinsForFolder(pins, archive, 'all').map((pin) => pin.uid), [2]);
  assert.deepEqual(pinsForFolder(pins, { accountId: '1', path: 'INBOX', type: 'inbox' }, 'inbox').map((pin) => pin.uid), [3]);
});

test('pins are grouped by folder in list order', () => {
  const groups = groupByFolder([entry(1), entry(2, { path: 'Archive' }), entry(3)]);
  assert.deepEqual(groups.map((group) => [group.path, group.pins.map((pin) => pin.uid)]), [['INBOX', [1, 3]], ['Archive', [2]]]);
});

test('a folder check drops pins whose message is gone', () => {
  const pins = [entry(1), entry(2), entry(3, { path: 'Archive' })];
  const seen = new Map([[1, { subject: 'Subject 1', from: 'Ada' }], [2, null]]);
  const next = reconcilePins(pins, { accountId: '0', path: 'INBOX' }, seen);
  assert.deepEqual(next.map((pin) => pin.uid), [1, 3]);
  assert.equal(next[1], pins[2]);
});

test('a pin whose subject no longer matches is dropped, since its UID now belongs to another message', () => {
  const pins = [entry(1)];
  const next = reconcilePins(pins, { accountId: '0', path: 'INBOX' }, new Map([[1, { subject: 'Something else', from: 'Bo' }]]));
  assert.deepEqual(next, []);
});

test('subjects match ignoring case and spacing, and an unknown subject matches anything', () => {
  const scope = { accountId: '0', path: 'INBOX' };
  assert.equal(reconcilePins([entry(1, { subject: 'Hello  World' })], scope, new Map([[1, { subject: 'hello world', from: 'Ada' }]])).length, 1);
  assert.equal(reconcilePins([entry(1, { subject: '' })], scope, new Map([[1, { subject: 'Anything', from: 'Ada' }]])).length, 1);
  assert.equal(reconcilePins([entry(1)], scope, new Map([[1, { subject: '', from: 'Ada' }]])).length, 1);
});

test('a found message refreshes the snapshot, and an unchanged list is the same array', () => {
  const scope = { accountId: '0', path: 'INBOX' };
  const pins = [entry(1, { subject: '', from: '' })];
  const next = reconcilePins(pins, scope, new Map([[1, { subject: 'Subject 1', from: 'Ada' }]]));
  assert.deepEqual(next, [{ ...entry(1), subject: 'Subject 1', from: 'Ada' }]);
  assert.equal(reconcilePins(next, scope, new Map([[1, { subject: 'Subject 1', from: 'Ada' }]])), next);
});

test('messages that were not checked are kept', () => {
  const pins = [entry(1), entry(2)];
  assert.equal(reconcilePins(pins, { accountId: '0', path: 'INBOX' }, new Map()), pins);
  assert.equal(reconcilePins(pins, { accountId: '0', path: 'INBOX' }, new Map([[9, null]])), pins);
  assert.equal(reconcilePins(pins, { accountId: '0', path: 'Archive' }, new Map([[1, null]])), pins);
});

test('pinFor builds an entry from a list header', () => {
  const message = { subject: 'Invoice', from: [{ name: 'Ada Lovelace', email: 'ada@example.test' }] };
  assert.deepEqual(pinFor(inbox, 12, message, 5000), { accountId: '0', path: 'INBOX', uid: 12, subject: 'Invoice', from: 'Ada Lovelace', time: 5000 });
  assert.equal(pinFor(inbox, 12, { subject: 'x', from: [{ email: 'a@b.co' }] }, 1).from, 'a@b.co');
  assert.deepEqual(pinFor(inbox, 12, undefined, 1), { accountId: '0', path: 'INBOX', uid: 12, subject: '', from: '', time: 1 });
  assert.equal(normalizePin(pinFor(inbox, 12, message)) !== null, true);
});

test('pin keys tell messages apart', () => {
  assert.notEqual(pinKey('0', 'INBOX', 1), pinKey('0', 'INBOX', 11));
  assert.notEqual(pinKey('0', 'INBOX', 1), pinKey('1', 'INBOX', 1));
  assert.notEqual(pinKey('0', 'A', 1), pinKey('0', 'A/B', 1));
});

test('the show setting has three choices and falls back to the inbox', () => {
  assert.deepEqual(SHOW_CHOICES.map((choice) => choice.id), ['inbox', 'all', 'off']);
  assert.equal(DEFAULT_SHOW, 'inbox');
  assert.equal(normalizeShow('all'), 'all');
  assert.equal(normalizeShow('off'), 'off');
  assert.equal(normalizeShow('everywhere'), 'inbox');
  assert.equal(normalizeShow(undefined), 'inbox');
});

test('pins are stored under settings.AstralMail without touching other settings', () => {
  const settings = { Mail: { ExpandedFolders: ['/0/INBOX'] }, Calendar: {}, Contact: {} };
  const next = applyOperations(settings, [{ path: [PINNED_PATH], value: [entry(1)] }, { path: ['pinnedSection', 'show'], value: 'all' }]);
  assert.deepEqual(next.AstralMail.pinned, [entry(1)]);
  assert.equal(next.AstralMail.pinnedSection.show, 'all');
  assert.deepEqual(next.Mail, settings.Mail);
});
