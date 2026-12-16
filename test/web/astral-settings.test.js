import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyOperations, createAstralSettings as create, getAtPath, isSafeToSave, queueOperation, SENSITIVE_NAMESPACES, setAtPath, splitPath } from '../../web/js/core/astral-settings.js';
import { NOTES_PATH } from '../../web/js/views/contacts/card/notes-model.js';
import { PINNED_PATH } from '../../web/js/views/mail/pinned.js';
import { REMINDERS_SETTINGS_PATH } from '../../web/js/views/mail/reminders-model.js';
import { SAVED_SEARCHES_PATH } from '../../web/js/views/mail/saved-searches.js';
import { STATS_PATH } from '../../web/js/views/mail/tracker-stats.js';
import { UNSUBSCRIBED_PATH } from '../../web/js/views/mail/unsubscribe-model.js';

function fakeTimers() {
  const pending = new Map();
  let next = 1;
  return {
    setTimer: (fn) => {
      pending.set(next, fn);
      return next++;
    },
    clearTimer: (id) => pending.delete(id),
    fire: async () => {
      const [id, fn] = [...pending][0] ?? [];
      if (id === undefined) return false;
      pending.delete(id);
      fn();
      await new Promise((resolve) => setTimeout(resolve, 0));
      return true;
    },
    count: () => pending.size,
  };
}

function fakeStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: (key) => store.delete(key), store };
}

/** What SOGo always returns: the modules plus whatever else is stored. */
const full = (extra = {}) => ({ Calendar: {}, Contact: {}, Mail: {}, ...extra });
const alice = () => 'alice';
const createAstralSettings = (options) => create({ getUser: alice, ...options });

const notLoaded = () => {
  throw new Error('Preferences are not loaded yet');
};

test('paths: dotted strings and arrays, unsafe or empty segments rejected', () => {
  assert.deepEqual(splitPath('layout.density'), ['layout', 'density']);
  assert.deepEqual(splitPath(['a', 'b.c']), ['a', 'b.c']);
  for (const bad of ['', 'a..b', '__proto__', 'a.constructor', 'prototype.x', []]) assert.throws(() => splitPath(bad), /Invalid settings path/);
});

test('getAtPath returns the fallback for every missing step', () => {
  const root = { a: { b: 0, c: null, d: false }, list: [1] };
  assert.equal(getAtPath(root, ['a', 'b'], 9), 0);
  assert.equal(getAtPath(root, ['a', 'c'], 9), null);
  assert.equal(getAtPath(root, ['a', 'd'], 9), false);
  assert.equal(getAtPath(root, ['a', 'x'], 9), 9);
  assert.equal(getAtPath(root, ['a', 'b', 'deeper'], 9), 9);
  assert.equal(getAtPath(root, ['list', '0'], 9), 9, 'arrays are values, not paths');
  assert.equal(getAtPath(undefined, ['a'], 9), 9);
  assert.equal(getAtPath({}, ['toString'], 9), 9, 'inherited keys are not read');
});

test('setAtPath copies along the path, keeps siblings, replaces non-objects and removes on undefined', () => {
  const root = { a: { keep: 1, b: 2 }, other: { x: 1 } };
  const before = JSON.stringify(root);
  const next = setAtPath(root, ['a', 'b'], 3);
  assert.equal(JSON.stringify(root), before, 'input is not mutated');
  assert.deepEqual(next, { a: { keep: 1, b: 3 }, other: { x: 1 } });
  assert.equal(next.other, root.other, 'untouched branches are shared');
  assert.deepEqual(setAtPath({ a: 'text' }, ['a', 'b'], 1), { a: { b: 1 } });
  assert.deepEqual(setAtPath(undefined, ['a', 'b'], 1), { a: { b: 1 } });
  assert.deepEqual(setAtPath(root, ['a', 'b'], undefined), { a: { keep: 1 }, other: { x: 1 } });
  assert.deepEqual(setAtPath({ a: 1 }, ['gone'], undefined), { a: 1 });
});

test('applyOperations touches only our namespace and copes with malformed settings', () => {
  const settings = { Mail: { a: 1 }, Calendar: { View: 'week' }, AstralMail: { snippets: [1], layout: { density: 'cozy', extra: 'x' } } };
  const next = applyOperations(settings, [{ path: ['layout', 'density'], value: 'compact' }, { path: ['folderColors', 'INBOX'], value: '#fff' }]);
  assert.deepEqual(next.Mail, settings.Mail);
  assert.deepEqual(next.Calendar, settings.Calendar);
  assert.deepEqual(next.AstralMail, { snippets: [1], layout: { density: 'compact', extra: 'x' }, folderColors: { INBOX: '#fff' } });
  assert.deepEqual(applyOperations(undefined, [{ path: ['a'], value: 1 }]), { AstralMail: { a: 1 } });
  assert.deepEqual(applyOperations({ Mail: {}, AstralMail: 'broken' }, [{ path: ['a'], value: 1 }]), { Mail: {}, AstralMail: { a: 1 } });
  assert.deepEqual(applyOperations({ Mail: 1 }, []), { Mail: 1, AstralMail: {} });
});

test('queueOperation drops earlier writes the new one replaces', () => {
  const a = { path: ['layout', 'density'], value: 'cozy' };
  const b = { path: ['layout', 'pane'], value: 'off' };
  const c = { path: ['layout', 'density'], value: 'compact' };
  const whole = { path: ['layout'], value: {} };
  assert.deepEqual(queueOperation([a, b], c), [b, c]);
  assert.deepEqual(queueOperation([a, b], whole), [whole]);
  assert.deepEqual(queueOperation([whole], a), [whole, a], 'a write below a queued one is kept, in order');
});

test('reads prefer unsaved writes, then loaded settings, then the display copy', () => {
  const settings = { AstralMail: { layout: { density: 'cozy' }, savedSearches: ['a'] } };
  const timers = fakeTimers();
  const storage = fakeStorage({ 'astral-display': JSON.stringify({ layout: { density: 'compact' } }) });
  let loaded = false;
  const store = createAstralSettings({ getSettings: () => (loaded ? settings : notLoaded()), load: async () => settings, save: async () => undefined, storage, ...timers });
  assert.equal(store.get('layout.density', 'comfortable'), 'compact', 'display copy before the settings are loaded');
  assert.equal(store.get('savedSearches', []).length, 0);
  loaded = true;
  assert.equal(store.get('layout.density', 'comfortable'), 'cozy', 'loaded settings beat the display copy');
  assert.deepEqual(store.get('savedSearches', []), ['a']);
  store.set('layout.density', 'compact');
  assert.equal(store.get('layout.density', 'comfortable'), 'compact', 'unsaved write beats loaded settings');
  assert.equal(store.get('missing', 'fallback'), 'fallback');
});

test('writes are debounced and coalesced into one save on the latest settings', async () => {
  const timers = fakeTimers();
  const storage = fakeStorage();
  const saved = [];
  let server = full({ Mail: { a: 1 }, AstralMail: { snippets: ['keep'] } });
  const store = createAstralSettings({
    getSettings: () => server,
    load: async () => server,
    save: async (settings) => { saved.push(settings); server = settings; },
    storage,
    ...timers,
  });
  store.set('layout.density', 'cozy');
  store.set('layout.density', 'compact');
  store.set('layout.pane', 'off');
  store.set('folderColors', { INBOX: '#abc' });
  assert.equal(timers.count(), 1);
  await timers.fire();
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0], { Calendar: {}, Contact: {}, Mail: { a: 1 }, AstralMail: { snippets: ['keep'], layout: { density: 'compact', pane: 'off' }, folderColors: { INBOX: '#abc' } } });
  assert.equal(storage.getItem('astral-settings-unsynced'), null, 'nothing left unsaved');
  assert.deepEqual(JSON.parse(storage.getItem('astral-display')), { layout: { density: 'compact', pane: 'off' } }, 'only the display choices are copied');
  assert.equal(storage.getItem('astral-settings'), null);
});

test('an unsaved write is remembered across page views and saved once the settings are loaded', async () => {
  const timers = fakeTimers();
  const storage = fakeStorage();
  let loaded = false;
  const first = createAstralSettings({ getSettings: () => (loaded ? {} : notLoaded()), load: async () => full(), save: async () => { throw new Error('offline'); }, storage, ...timers });
  first.set('layout.accent', 'teal');
  assert.ok(storage.getItem('astral-settings-unsynced'));

  const saved = [];
  const secondTimers = fakeTimers();
  const second = createAstralSettings({ getSettings: () => (loaded ? { AstralMail: { layout: { accent: 'rose' } } } : notLoaded()), load: async () => full({ AstralMail: { layout: { accent: 'rose', density: 'cozy' } } }), save: async (settings) => saved.push(settings), storage, ...secondTimers });
  assert.equal(second.get('layout.accent', 'blue'), 'teal', 'the unsaved choice shows before the settings load');
  assert.equal(secondTimers.count(), 0, 'nothing is sent before the settings are loaded');
  loaded = true;
  assert.equal(second.get('layout.accent', 'blue'), 'teal', 'and still beats the older server value');
  assert.equal(secondTimers.count(), 1, 'loading the settings schedules the pending save');
  await secondTimers.fire();
  assert.deepEqual(saved[0].AstralMail.layout, { accent: 'teal', density: 'cozy' });
  assert.equal(storage.getItem('astral-settings-unsynced'), null);
});

test('saves are serialised and each starts from freshly loaded settings', async () => {
  const timers = fakeTimers();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const calls = [];
  let server = full({ Mail: { v: 1 } });
  let loads = 0;
  const store = createAstralSettings({
    getSettings: () => server,
    load: async () => { loads += 1; return structuredClone(server); },
    save: async (settings) => {
      calls.push(settings.AstralMail.layout.density);
      if (calls.length === 1) await gate;
      server = settings;
    },
    storage: fakeStorage(),
    ...timers,
  });
  store.set('layout.density', 'cozy');
  await timers.fire();
  store.set('layout.density', 'compact');
  await timers.fire();
  assert.deepEqual(calls, ['cozy'], 'second save waits for the first');
  release();
  await store.flush();
  assert.deepEqual(calls, ['cozy', 'compact']);
  assert.equal(loads, 2);
  assert.equal(server.AstralMail.layout.density, 'compact');
  assert.deepEqual(server.Mail, { v: 1 });
});

test('a write made during a save is not lost or marked saved', async () => {
  const timers = fakeTimers();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const storage = fakeStorage();
  const store = createAstralSettings({
    getSettings: () => ({}),
    load: async () => full(),
    save: async () => { await gate; },
    storage,
    ...timers,
  });
  store.set('a', 1);
  await timers.fire();
  store.set('b', 2);
  release();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(JSON.parse(storage.getItem('astral-settings-unsynced')), { user: 'alice', operations: [{ path: ['b'], value: 2 }] });
});

test('a failed save is retried once, then dropped quietly but stays queued', async () => {
  const timers = fakeTimers();
  let attempts = 0;
  const storage = fakeStorage();
  const store = createAstralSettings({ getSettings: () => ({}), load: async () => full(), save: async () => { attempts += 1; throw new Error('offline'); }, storage, ...timers });
  store.set('a', 1);
  await timers.fire();
  assert.equal(attempts, 1);
  assert.equal(timers.count(), 1, 'one retry is scheduled');
  await timers.fire();
  assert.equal(attempts, 2);
  assert.equal(timers.count(), 0, 'no further retries');
  assert.ok(storage.getItem('astral-settings-unsynced'), 'the write is still remembered');
});

test('a retry that succeeds saves once and notifies listeners', async () => {
  const timers = fakeTimers();
  let attempts = 0;
  const saved = [];
  let notified = 0;
  const store = createAstralSettings({ getSettings: () => ({}), load: async () => full(), save: async (settings) => { attempts += 1; if (attempts === 1) throw new Error('offline'); saved.push(settings); }, storage: fakeStorage(), ...timers });
  store.onSaved(() => { notified += 1; });
  store.set('a', 1);
  await timers.fire();
  await timers.fire();
  assert.equal(saved.length, 1);
  assert.equal(notified, 1);
});

test('change listeners get the written path; unsubscribing stops them', () => {
  const timers = fakeTimers();
  const store = createAstralSettings({ getSettings: () => ({}), load: async () => full(), save: async () => undefined, storage: fakeStorage(), ...timers });
  const seen = [];
  const off = store.onChange((path) => seen.push(path.join('.')));
  store.set('layout.density', 'cozy');
  off();
  store.set('layout.pane', 'off');
  assert.deepEqual(seen, ['layout.density']);
});

test('values are stored as plain JSON and undefined removes a key', async () => {
  const timers = fakeTimers();
  const saved = [];
  const store = createAstralSettings({ getSettings: () => ({}), load: async () => full({ AstralMail: { old: 1, keep: 2 } }), save: async (settings) => saved.push(settings), storage: fakeStorage(), ...timers });
  const value = { when: new Date(0), nested: [1, { a: undefined }] };
  store.set('thing', value);
  value.nested.push('changed later');
  store.set('old', undefined);
  assert.deepEqual(store.get('thing'), { when: '1970-01-01T00:00:00.000Z', nested: [1, {}] });
  assert.equal(store.get('old', 'gone'), 'gone');
  await timers.fire();
  assert.deepEqual(saved[0].AstralMail, { keep: 2, thing: { when: '1970-01-01T00:00:00.000Z', nested: [1, {}] } });
});

test('broken or unavailable storage never breaks reads and writes', async () => {
  const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); }, removeItem: () => { throw new Error('denied'); } };
  const timers = fakeTimers();
  const store = createAstralSettings({ getSettings: () => ({ AstralMail: { a: 1 } }), load: async () => full(), save: async () => undefined, storage: broken, ...timers });
  assert.equal(store.get('a', 0), 1);
  assert.doesNotThrow(() => store.set('b', 2));
  assert.equal(store.get('b', 0), 2);
  const garbage = fakeStorage({ 'astral-display': '{nope', 'astral-settings-unsynced': '{"user":"alice","operations":[{"path":["__proto__"],"value":1},{"path":[],"value":2},5,{"path":["ok"],"value":3}]}' });
  const other = createAstralSettings({ getSettings: notLoaded, load: async () => full(), save: async () => undefined, storage: garbage, ...fakeTimers() });
  assert.equal(other.get('ok', 0), 3, 'valid remembered writes survive, invalid ones are dropped');
  assert.equal(other.get('missing', 'x'), 'x');
  const notArray = createAstralSettings({ getSettings: notLoaded, load: async () => full(), save: async () => undefined, storage: fakeStorage({ 'astral-settings-unsynced': '[1]' }), ...fakeTimers() });
  assert.equal(notArray.get('a', 'none'), 'none');
});

test('isSafeToSave needs a record with the Calendar, Contact and Mail modules', () => {
  assert.equal(isSafeToSave(full()), true);
  assert.equal(isSafeToSave(full({ Other: 1 })), true);
  for (const bad of [null, undefined, {}, [], 'x', { Calendar: {}, Contact: {} }, { Calendar: {}, Contact: {}, Mail: null }, { Calendar: {}, Contact: [], Mail: {} }, { Calendar: 1, Contact: {}, Mail: {} }]) {
    assert.equal(isSafeToSave(bad), false);
  }
});

test('an incomplete load is never saved over: the queue is kept and retried', async () => {
  for (const incomplete of [null, {}, { Calendar: {}, Contact: {} }, { Calendar: {}, Contact: {}, Mail: null }]) {
    const timers = fakeTimers();
    const storage = fakeStorage();
    let loads = 0;
    const saved = [];
    const store = createAstralSettings({ getSettings: () => ({}), load: async () => { loads += 1; return loads < 3 ? incomplete : full({ Mail: { keep: 1 } }); }, save: async (settings) => saved.push(settings), storage, ...timers });
    store.set('layout.density', 'compact');
    await timers.fire();
    assert.equal(saved.length, 0, 'nothing was written over an incomplete copy');
    assert.equal(timers.count(), 1, 'a retry is scheduled');
    assert.ok(storage.getItem('astral-settings-unsynced'), 'the write is still remembered');
    await timers.fire();
    assert.equal(saved.length, 0, 'the retry also saw an incomplete copy');
    store.set('layout.pane', 'off');
    await timers.fire();
    assert.equal(saved.length, 1, 'a later attempt with a complete copy saves everything queued');
    assert.deepEqual(saved[0], { Calendar: {}, Contact: {}, Mail: { keep: 1 }, AstralMail: { layout: { density: 'compact', pane: 'off' } } });
  }
});

test('a load that throws keeps the queue too', async () => {
  const timers = fakeTimers();
  const saved = [];
  let fail = true;
  const store = createAstralSettings({ getSettings: () => ({}), load: async () => { if (fail) throw new Error('offline'); return full(); }, save: async (settings) => saved.push(settings), storage: fakeStorage(), ...timers });
  store.set('a', 1);
  await timers.fire();
  fail = false;
  await timers.fire();
  assert.equal(saved.length, 1);
});

test('stored entries belong to one user: another account neither sees nor saves them', async () => {
  const storage = fakeStorage({
    'astral-display': JSON.stringify({ layout: { accent: 'rose' } }),
    'astral-settings-unsynced': JSON.stringify({ user: 'alice', operations: [{ path: ['layout', 'accent'], value: 'rose' }] }),
  });
  let user = null;
  const timers = fakeTimers();
  const saved = [];
  let loaded = false;
  const store = create({ getUser: () => user, getSettings: () => (loaded ? full() : notLoaded()), load: async () => full(), save: async (settings) => saved.push(settings), storage, ...timers });
  assert.equal(store.get('layout.accent', 'blue'), 'rose', 'before the session is known the display copy only decides how the page looks');
  assert.equal(timers.count(), 0);

  user = 'bob';
  loaded = true;
  assert.equal(store.get('layout.accent', 'blue'), 'blue', "bob does not get alice's choice");
  assert.equal(storage.getItem('astral-settings-unsynced'), null, "alice's unsaved writes are deleted");
  assert.equal(timers.count(), 0, 'nothing is queued for bob');
  await store.flush();
  assert.equal(saved.length, 0);

  store.set('layout.accent', 'teal');
  assert.equal(JSON.parse(storage.getItem('astral-settings-unsynced')).user, 'bob');
  assert.deepEqual(JSON.parse(storage.getItem('astral-display')), { layout: { accent: 'teal' } });
});

test('the same user keeps their remembered writes', async () => {
  const storage = fakeStorage({ 'astral-settings-unsynced': JSON.stringify({ user: 'alice', operations: [{ path: ['x'], value: 1 }] }) });
  const timers = fakeTimers();
  const store = create({ getUser: alice, getSettings: () => full(), load: async () => full(), save: async () => undefined, storage, ...timers });
  assert.equal(store.get('x', 0), 1);
  assert.equal(timers.count(), 1);
});

test('the sensitive namespaces are never written to localStorage, whether saved or waiting', async () => {
  const timers = fakeTimers();
  const storage = fakeStorage();
  let server = full();
  const store = createAstralSettings({ getSettings: () => server, load: async () => server, save: async (settings) => { server = settings; }, storage, ...timers });
  const secret = 'PRIVATE-TEXT-9f3a';
  store.set('layout.accent', 'teal');
  store.set('contactNotes', { 'a@example.test': { text: secret, updated: 'x' } });
  store.set(['pinned'], [{ subject: secret }]);
  store.set('snippets', [{ body: secret }]);
  for (const namespace of ['reminders', 'unsubscribed', 'trackerStats', 'savedSearches']) store.set(namespace, { text: secret });
  const everything = () => [...storage.store.values()].join('\n');
  assert.ok(!everything().includes(secret), 'nothing sensitive while the save is waiting');
  assert.deepEqual(JSON.parse(storage.getItem('astral-settings-unsynced')).operations.map((operation) => operation.path[0]), ['layout']);
  assert.equal(store.get('contactNotes')['a@example.test'].text, secret, 'it is still readable in this page');
  await timers.fire();
  assert.equal(server.AstralMail.snippets[0].body, secret, 'and it was saved to the server');
  assert.ok(!everything().includes(secret), 'nothing sensitive after the save either');
  assert.deepEqual(Object.keys(JSON.parse(storage.getItem('astral-display'))), ['layout']);
});

test('every namespace the app stores as sensitive is on the never-mirrored list', () => {
  for (const path of [NOTES_PATH, PINNED_PATH, REMINDERS_SETTINGS_PATH, SAVED_SEARCHES_PATH, STATS_PATH, UNSUBSCRIBED_PATH, 'snippets', 'signatures']) assert.ok(SENSITIVE_NAMESPACES.has(path), path);
  assert.equal(SENSITIVE_NAMESPACES.size, 8);
});

test('the clear copy an older version kept is deleted at startup', () => {
  const storage = fakeStorage({ 'astral-settings': JSON.stringify({ user: 'alice', AstralMail: { contactNotes: { 'a@example.test': { text: 'old' } } } }) });
  createAstralSettings({ getSettings: () => full(), load: async () => full(), save: async () => undefined, storage, ...fakeTimers() });
  assert.equal(storage.getItem('astral-settings'), null);
});

test('the display copy follows the loaded settings, so another account never inherits a look', () => {
  const storage = fakeStorage({ 'astral-display': JSON.stringify({ layout: { accent: 'rose' } }) });
  const store = create({ getUser: () => 'bob', getSettings: () => full({ AstralMail: {} }), load: async () => full(), save: async () => undefined, storage, ...fakeTimers() });
  assert.equal(store.get('layout.accent', 'blue'), 'blue');
  assert.equal(storage.getItem('astral-display'), null);
});

test('signing out saves what is waiting, then deletes every unsaved copy but keeps the display choices', async () => {
  const timers = fakeTimers();
  const storage = fakeStorage({ 'astral-settings': 'old' });
  const saved = [];
  let server = full();
  const store = createAstralSettings({ getSettings: () => server, load: async () => server, save: async (settings) => { saved.push(settings); server = settings; }, storage, ...timers });
  store.set('layout.accent', 'teal');
  store.set('contactNotes', { 'a@example.test': { text: 'n' } });
  await store.forget();
  assert.equal(saved.length, 1, 'the waiting write was saved first');
  assert.equal(storage.getItem('astral-settings-unsynced'), null);
  assert.equal(storage.getItem('astral-settings'), null);
  assert.ok(storage.getItem('astral-display'), 'the display choices stay');
  assert.equal(timers.count(), 0);
});

test('signing out deletes the unsaved writes even when the last save fails, and does not wait for it for long', async () => {
  const timers = fakeTimers();
  const storage = fakeStorage();
  const failing = createAstralSettings({ getSettings: () => full(), load: async () => full(), save: async () => { throw new Error('offline'); }, storage, ...timers });
  failing.set('layout.accent', 'teal');
  assert.ok(storage.getItem('astral-settings-unsynced'));
  await failing.forget();
  assert.equal(storage.getItem('astral-settings-unsynced'), null);
  assert.equal(timers.count(), 0, 'no retry is left behind');

  const hungTimers = fakeTimers();
  const hung = createAstralSettings({ getSettings: () => full(), load: async () => full(), save: () => new Promise(() => undefined), storage, ...hungTimers });
  hung.set('layout.accent', 'rose');
  const done = hung.forget();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await hungTimers.fire();
  await done;
  assert.equal(storage.getItem('astral-settings-unsynced'), null);
});
