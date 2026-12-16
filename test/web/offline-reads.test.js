import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { isOffline, noteNetworkResult, onConnectivityChange } from '../../web/js/core/connectivity.js';
import {
  DEFAULT_LOCK_MINUTES,
  clearOfflineData,
  finishPendingWipe,
  normalizeLockMinutes,
  offlineEnabled,
  offlineFast,
  offlineLockMinutes,
  offlineLocked,
  offlineMaxMessages,
  offlineUsage,
  readThrough,
  restoreOfflineSession,
  setOfflineEnabled,
  setOfflineFast,
  setOfflineLockMinutes,
  setOfflineMaxMessages,
  slotFor,
  stableJson,
  startIdleLock,
  startOffline,
  warmThrough,
  wipeOfflineData,
} from '../../web/js/core/offline-reads.js';
import { getSession, loadSession, logout } from '../../web/js/core/session.js';
import { memoryBackend } from './memory-backend.js';

const BASE = '/api/sogo/me';
/** Saving after a read is not awaited by the caller; give it time to finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 40));

describe('slotFor', () => {
  const view = { sortingAttributes: { sort: 'date', asc: 0, match: 'AND' } };

  it('picks out the few reads that may be saved', () => {
    assert.deepEqual(slotFor(`${BASE}/jsonDefaults`, 'GET'), { kind: 'boot', key: 'jsonDefaults' });
    assert.deepEqual(slotFor(`${BASE}/jsonSettings`, 'GET'), { kind: 'boot', key: 'jsonSettings' });
    assert.deepEqual(slotFor(`${BASE}/Mail/mailAccounts`, 'GET'), { kind: 'boot', key: 'mailAccounts' });
    assert.deepEqual(slotFor(`${BASE}/Mail/0/view`, 'GET'), { kind: 'boot', key: 'folders/0/view' });
    assert.deepEqual(slotFor(`${BASE}/Mail/1/viewAll`, 'GET'), { kind: 'boot', key: 'folders/1/viewAll' });
    assert.deepEqual(slotFor(`${BASE}/Mail/0/folderINBOX/12/view`, 'GET'), { kind: 'message', key: '0/folderINBOX/12' });
    assert.deepEqual(slotFor(`${BASE}/Mail/0/folderINBOX/folderSub/7/view`, 'GET'), { kind: 'message', key: '0/folderINBOX/folderSub/7' });
    assert.equal(slotFor(`${BASE}/Mail/0/folderINBOX/view`, 'POST', view)?.kind, 'list');
    assert.deepEqual(slotFor(`${BASE}/Mail/0/folderINBOX/headers`, 'POST', { uids: [3, 2, 1] }), { kind: 'headers', key: '0/folderINBOX:3,2,1' });
    assert.equal(slotFor(`${BASE}/Mail/unseenCount`, 'POST', { mailboxes: ['0/folderINBOX'] })?.kind, 'boot');
  });

  it('gives the same list key for the same request, whatever the key order', () => {
    const a = slotFor(`${BASE}/Mail/0/folderINBOX/view`, 'POST', { sortingAttributes: { sort: 'date', asc: 0 }, unseenOnly: 1 });
    const b = slotFor(`${BASE}/Mail/0/folderINBOX/view`, 'POST', { unseenOnly: 1, sortingAttributes: { asc: 0, sort: 'date' } });
    assert.deepEqual(a, b);
    assert.notDeepEqual(a, slotFor(`${BASE}/Mail/0/folderINBOX/view`, 'POST', { sortingAttributes: { sort: 'date', asc: 1 } }));
  });

  it('does not save searches or label filters, or anything that changes data', () => {
    assert.equal(slotFor(`${BASE}/Mail/0/folderINBOX/view`, 'POST', { ...view, filters: [{ searchBy: 'subject', searchInput: 'tax' }] }), null);
    assert.equal(slotFor(`${BASE}/Mail/0/folderINBOX/view`, 'POST', { ...view, labels: ['$label1'] }), null);
    for (const action of ['batchDelete', 'moveMessages', 'addOrRemoveLabel', 'markRead', 'expunge', 'save', 'changes']) {
      assert.equal(slotFor(`${BASE}/Mail/0/folderINBOX/${action}`, 'POST', { uids: [1] }), null, action);
    }
    assert.equal(slotFor(`${BASE}/Mail/0/folderINBOX/12/markMessageRead`, 'GET'), null);
    assert.equal(slotFor(`${BASE}/Mail/0/folderINBOX/12/view`, 'POST', {}), null, 'view of a message is a GET');
    assert.equal(slotFor(`${BASE}/Mail/0/folderINBOX/12/viewsource`, 'GET'), null);
    assert.equal(slotFor(`${BASE}/Mail/0/folderINBOX/12/1/photo.png`, 'GET'), null, 'attachments are not saved');
    assert.equal(slotFor(`${BASE}/Mail/0/folderINBOX/12/view`, 'DELETE'), null);
    assert.equal(slotFor(`${BASE}/Calendar/Personal/view`, 'GET'), null);
    assert.equal(slotFor(`${BASE}/Contacts/personal/view`, 'POST', view), null);
    assert.equal(slotFor(`${BASE}/Preferences/save`, 'POST', {}), null);
  });

  it('only ever looks at the signed-in user\'s own data and the SOGo proxy', () => {
    assert.equal(slotFor('/api/sogo/bob%40example.test/Mail/0/folderINBOX/12/view', 'GET'), null);
    assert.equal(slotFor('/api/auth/session', 'GET'), null);
    assert.equal(slotFor('/api/security/sessions', 'GET'), null);
    assert.equal(slotFor('/api/scheduled', 'GET'), null);
    assert.equal(slotFor('/Mail/0/folderINBOX/12/view', 'GET'), null);
    assert.equal(slotFor(`${BASE}/Mail/x/folderINBOX/12/view`, 'GET'), null);
    assert.equal(slotFor(`${BASE}/Mail/0/INBOX/12/view`, 'GET'), null, 'a folder segment is required');
  });

  it('ignores the query string', () => {
    assert.deepEqual(slotFor(`${BASE}/Mail/0/folderINBOX/12/view?x=1`, 'GET'), { kind: 'message', key: '0/folderINBOX/12' });
  });
});

describe('stableJson', () => {
  it('sorts keys at every depth and keeps arrays in order', () => {
    assert.equal(stableJson({ b: 1, a: { d: [3, 2], c: null } }), '{"a":{"c":null,"d":[3,2]},"b":1}');
    assert.equal(stableJson(undefined), 'null');
    assert.equal(stableJson('x'), '"x"');
  });
});

function memoryStorage() {
  const values = new Map();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), removeItem: (key) => values.delete(key) };
}

const SESSION = { username: 'alice@example.test', displayName: 'Alice', csrfToken: 'SECRET-CSRF', mailcowUiUrl: 'https://mail.example.test', maxUploadBytes: 1, scheduledSend: true, scheduleMaxHours: 168, passkeys: false, build: 'b1', signInAlert: { browser: 'x' } };
const networkError = () => Object.assign(new Error('You are offline.'), { code: 'offline', status: 0 });

describe('offline reading', () => {
  let backend;
  beforeEach(() => {
    globalThis.localStorage = memoryStorage();
    globalThis.indexedDB = {};
    backend = memoryBackend();
    noteNetworkResult(true);
  });

  it('turns offline reading and Open mail faster on for someone who never chose, only when the server asks for it', async () => {
    assert.deepEqual(await startOffline(SESSION, backend), { autoEnabled: false });
    assert.equal(offlineEnabled(), false, 'the server did not ask');

    assert.deepEqual(await startOffline({ ...SESSION, offlineAuto: true }, backend), { autoEnabled: true });
    assert.equal(offlineEnabled(), true);
    assert.equal(offlineFast(), true);
    assert.deepEqual(await startOffline({ ...SESSION, offlineAuto: true }, backend), { autoEnabled: false }, 'only the first time');
    assert.equal(offlineEnabled(), true);
  });

  it('never overrides a choice the person made, off included', async () => {
    await startOffline(SESSION, backend);
    await setOfflineEnabled(true, SESSION);
    await setOfflineEnabled(false);
    assert.deepEqual(await startOffline({ ...SESSION, offlineAuto: true }, backend), { autoEnabled: false });
    assert.equal(offlineEnabled(), false);
    assert.equal(offlineFast(), false);
  });

  it('is off until the person turns it on, and then saves nothing', async () => {
    await startOffline(SESSION, backend);
    assert.equal(offlineEnabled(), false);
    const value = await readThrough({ kind: 'message', key: 'a' }, async () => ({ subject: 'Hi' }));
    assert.deepEqual(value, { subject: 'Hi' });
    assert.equal(backend.records.size, 0);
    assert.equal(backend.keys.size, 0, 'no key is even created');
  });

  it('saves what it reads once on, and answers from the saved copy when the server cannot be reached', async () => {
    await startOffline(SESSION, backend);
    await setOfflineEnabled(true, SESSION);
    assert.equal(offlineEnabled(), true);
    const slot = { kind: 'message', key: '0/folderINBOX/9' };
    assert.deepEqual(await readThrough(slot, async () => ({ subject: 'Saved' })), { subject: 'Saved' });
    await settle();
    assert.deepEqual(await readThrough(slot, async () => { throw networkError(); }), { subject: 'Saved' });
    assert.deepEqual(await readThrough(slot, async () => { throw Object.assign(new Error('bad gateway'), { status: 502, code: 'request_failed' }); }), { subject: 'Saved' });
    assert.deepEqual(await readThrough(slot, async () => { throw Object.assign(new Error('x'), { code: 'upstream_unavailable' }); }), { subject: 'Saved' });
  });

  it('does not hide errors that are not about the connection, nor invent mail that was never saved', async () => {
    await startOffline(SESSION, backend);
    await setOfflineEnabled(true, SESSION);
    const slot = { kind: 'message', key: 'x' };
    await readThrough(slot, async () => ({ subject: 'Saved' }));
    await settle();
    const denied = Object.assign(new Error('gone'), { status: 404, code: 'request_failed' });
    await assert.rejects(readThrough(slot, async () => { throw denied; }), denied, 'a real answer from the server is passed on');
    const offline = networkError();
    await assert.rejects(readThrough({ kind: 'message', key: 'never-saved' }, async () => { throw offline; }), offline);
  });

  it('uses the saved copy first while the page already knows it is offline', async () => {
    await startOffline(SESSION, backend);
    await setOfflineEnabled(true, SESSION);
    const slot = { kind: 'list', key: 'inbox' };
    await readThrough(slot, async () => ({ uids: [1, 2] }));
    await settle();
    noteNetworkResult(false);
    assert.equal(isOffline(), true);
    let asked = 0;
    assert.deepEqual(await readThrough(slot, async () => { asked += 1; return { uids: [] }; }), { uids: [1, 2] });
    assert.equal(asked, 0);
    assert.deepEqual(await readThrough({ kind: 'list', key: 'unsaved' }, async () => { asked += 1; return { uids: [9] }; }), { uids: [9] }, 'what is not saved still goes to the network');
    assert.equal(asked, 1);
  });

  describe('open mail faster', () => {
    const listSlot = { kind: 'list', key: 'inbox' };
    const messageSlot = { kind: 'message', key: '0/folderINBOX/9' };

    async function startFast() {
      await startOffline(SESSION, backend);
      await setOfflineEnabled(true, SESSION);
      setOfflineFast(true);
      await readThrough(listSlot, async () => ({ uids: ['old'] }));
      await readThrough(messageSlot, async () => ({ subject: 'Old copy' }));
      await settle();
    }

    it('is off by default, needs offline reading, and is switched off with it', async () => {
      await startOffline(SESSION, backend);
      assert.equal(offlineFast(), false);
      setOfflineFast(true);
      assert.equal(offlineFast(), false, 'offline reading is still off');
      await setOfflineEnabled(true, SESSION);
      setOfflineFast(true);
      assert.equal(offlineFast(), true);
      await setOfflineEnabled(false);
      await setOfflineEnabled(true, SESSION);
      assert.equal(offlineFast(), false, 'switching offline reading off forgot the choice');
    });

    it('hands over the saved list first and still answers with the real one', async () => {
      await startFast();
      const seen = [];
      let release;
      const real = readThrough(listSlot, () => new Promise((resolve) => { release = () => resolve({ uids: ['new'] }); }), { onSaved: (saved) => seen.push(saved) });
      await settle();
      assert.deepEqual(seen, [{ uids: ['old'] }], 'drawn from the saved copy while the server is still answering');
      release();
      assert.deepEqual(await real, { uids: ['new'] });
      await settle();
      assert.deepEqual(await readThrough(listSlot, async () => { throw networkError(); }), { uids: ['new'] }, 'the real answer was saved');
    });

    it('does not hand over a saved list that arrives after the real answer, nor when the switch is off', async () => {
      await startFast();
      const late = [];
      assert.deepEqual(await readThrough(listSlot, async () => ({ uids: ['new'] }), { onSaved: (saved) => late.push(saved) }), { uids: ['new'] });
      await settle();
      assert.deepEqual(late, [], 'the real answer was first');
      setOfflineFast(false);
      const off = [];
      await readThrough(listSlot, async () => ({ uids: ['newer'] }), { onSaved: (saved) => off.push(saved) });
      await settle();
      assert.deepEqual(off, []);
    });

    it('answers an opened message from the saved copy and refreshes the copy in the background', async () => {
      await startFast();
      let asked = 0;
      const answer = await readThrough(messageSlot, async () => { asked += 1; return { subject: 'Fresh copy' }; });
      assert.deepEqual(answer, { subject: 'Old copy' });
      await settle();
      assert.equal(asked, 1, 'the server is still asked once, so nothing it does on opening is skipped');
      assert.deepEqual(await readThrough(messageSlot, async () => { throw networkError(); }), { subject: 'Fresh copy' });
    });

    it('hands over saved header rows for a scrolled page first, like a folder list', async () => {
      await startFast();
      const slot = { kind: 'headers', key: '0/folderINBOX:3,2,1' };
      await readThrough(slot, async () => [{ uid: 3, subject: 'Old' }]);
      await settle();
      const seen = [];
      let release;
      const real = readThrough(slot, () => new Promise((resolve) => { release = () => resolve([{ uid: 3, subject: 'New' }]); }), { onSaved: (saved) => seen.push(saved) });
      await settle();
      assert.deepEqual(seen, [[{ uid: 3, subject: 'Old' }]]);
      release();
      assert.deepEqual(await real, [{ uid: 3, subject: 'New' }]);
    });

    it('saves a message ahead of time once, never when it is already saved, and never when the switch is off', async () => {
      await startFast();
      let asked = 0;
      const fetcher = async () => { asked += 1; return { subject: 'Warmed' }; };
      const warm = { kind: 'message', key: '0/folderINBOX/77' };
      await warmThrough(warm, fetcher);
      await settle();
      assert.equal(asked, 1);
      await warmThrough(warm, fetcher);
      assert.equal(asked, 1, 'already saved: the server is not asked again');
      assert.deepEqual(await readThrough(warm, async () => { throw networkError(); }), { subject: 'Warmed' }, 'and it opens from the saved copy');

      await warmThrough({ kind: 'message', key: 'fails' }, async () => { throw networkError(); });
      assert.deepEqual(await readThrough({ kind: 'message', key: 'fails' }, async () => ({ subject: 'Later' })), { subject: 'Later' }, 'a failed warm-up saved nothing');

      setOfflineFast(false);
      await warmThrough({ kind: 'message', key: 'off' }, fetcher);
      assert.equal(asked, 1, 'switch off: nothing is fetched ahead');
    });

    it('goes to the server for a message that was never saved, and for anything else it does not answer early', async () => {
      await startFast();
      assert.deepEqual(await readThrough({ kind: 'message', key: 'new' }, async () => ({ subject: 'Net' })), { subject: 'Net' });
      const boot = { kind: 'boot', key: 'folders/0/view' };
      await readThrough(boot, async () => ({ tree: 1 }));
      await settle();
      assert.deepEqual(await readThrough(boot, async () => ({ tree: 2 })), { tree: 2 }, 'the folder tree is always asked for');
    });
  });

  it('keeps the CSRF token and alerts out of what it saves for starting offline', async () => {
    await startOffline(SESSION, backend);
    await setOfflineEnabled(true, SESSION);
    const restored = await restoreOfflineSession(backend);
    assert.equal(restored.username, 'alice@example.test');
    assert.equal(restored.csrfToken, '', 'nothing can be changed with a restored session');
    assert.equal(restored.signInAlert, null);
    assert.equal(restored.offline, true);
    assert.equal(getSession(), restored);
    for (const record of backend.records.values()) assert.ok(!Buffer.from(record.data).toString('latin1').includes('SECRET-CSRF'));
  });

  it('starts offline from nothing when it is off, when nobody used it, and after a wipe', async () => {
    assert.equal(await restoreOfflineSession(backend), null, 'nobody turned it on here');
    await startOffline(SESSION, backend);
    assert.equal(await restoreOfflineSession(backend), null, 'off for this person');
    await setOfflineEnabled(true, SESSION);
    assert.notEqual(await restoreOfflineSession(backend), null);
    await wipeOfflineData();
    assert.equal(await restoreOfflineSession(backend), null);
  });

  it('keeps the choice per person in this browser', async () => {
    await startOffline(SESSION, backend);
    await setOfflineEnabled(true, SESSION);
    await setOfflineMaxMessages(120);
    assert.equal(offlineMaxMessages(), 120);
    await startOffline({ ...SESSION, username: 'bob@example.test' }, backend);
    assert.equal(offlineEnabled(), false, 'bob has not turned it on');
    await startOffline(SESSION, backend);
    assert.equal(offlineEnabled(), true);
    assert.equal(offlineMaxMessages(), 120);
  });

  it('turning it off erases what was saved', async () => {
    await startOffline(SESSION, backend);
    await setOfflineEnabled(true, SESSION);
    await readThrough({ kind: 'message', key: 'a' }, async () => ({ subject: 'x' }));
    await settle();
    assert.ok(backend.records.size > 0);
    await setOfflineEnabled(false);
    assert.equal(offlineEnabled(), false);
    assert.equal(backend.records.size, 0);
    assert.equal(backend.keys.size, 0);
    assert.equal(await restoreOfflineSession(backend), null);
  });

  it('"Clear offline data" empties it and starts again when it stays on', async () => {
    await startOffline(SESSION, backend);
    await setOfflineEnabled(true, SESSION);
    await readThrough({ kind: 'message', key: 'a' }, async () => ({ subject: 'x' }));
    await settle();
    assert.equal((await offlineUsage()).messages, 1);
    await clearOfflineData(SESSION);
    assert.equal((await offlineUsage()).messages, 0);
    assert.equal(offlineEnabled(), true);
    assert.notEqual(await restoreOfflineSession(backend), null, 'the sign-in answer is saved again');
  });

  it('signing out erases it, before the server is even asked', async () => {
    await startOffline(SESSION, backend);
    await setOfflineEnabled(true, SESSION);
    await readThrough({ kind: 'message', key: 'a' }, async () => ({ subject: 'x' }));
    await settle();
    assert.ok(backend.records.size > 0);

    const seen = [];
    const redirects = [];
    globalThis.window = { location: { replace: (target) => redirects.push(target) } };
    globalThis.fetch = async (url) => {
      seen.push({ url, saved: backend.records.size });
      throw new TypeError('offline');
    };
    await logout().catch(() => undefined);
    assert.deepEqual(seen.map((entry) => entry.saved), [0], 'everything was gone when the sign-out request went out');
    assert.deepEqual(redirects, ['/login']);
    assert.equal(backend.keys.size, 0);
    assert.equal(await restoreOfflineSession(backend), null);
    delete globalThis.window;
  });

  it('with Open mail faster on, signing out keeps the saved mail for the next sign-in but forgets the saved sign-in answer', async () => {
    await startOffline(SESSION, backend);
    await setOfflineEnabled(true, SESSION);
    setOfflineFast(true);
    const slot = { kind: 'message', key: '0/folderINBOX/5' };
    await readThrough(slot, async () => ({ subject: 'Kept' }));
    await settle();
    globalThis.window = { location: { replace: () => undefined } };
    globalThis.fetch = async () => { throw new TypeError('offline'); };
    await logout().catch(() => undefined);
    delete globalThis.window;
    assert.equal(await restoreOfflineSession(backend), null, 'the page cannot start from the saved sign-in answer');
    assert.equal(backend.keys.size, 1, 'the key stays with the data');

    // The same person signs in again: the saved message is there, and nothing was fetched to get it.
    await startOffline(SESSION, backend);
    assert.equal(offlineFast(), true);
    assert.deepEqual(await readThrough(slot, async () => { throw networkError(); }), { subject: 'Kept' });
  });

  it('does not save a read that finishes after a wipe closed the store', async () => {
    await startOffline(SESSION, backend);
    await setOfflineEnabled(true, SESSION);
    let finish;
    const pending = readThrough({ kind: 'message', key: 'late' }, () => new Promise((resolve) => { finish = resolve; }));
    await wipeOfflineData();
    finish({ subject: 'late' });
    assert.deepEqual(await pending, { subject: 'late' }, 'the person still gets the answer');
    await settle();
    assert.equal(backend.records.size, 0, 'but nothing was saved after the wipe');
    assert.equal(backend.keys.size, 0, 'and no new key was made');
    assert.equal(offlineEnabled(), false);
  });

  it('"Clear offline data" is not undone by a read that was already running', async () => {
    await startOffline(SESSION, backend);
    await setOfflineEnabled(true, SESSION);
    let finish;
    const pending = readThrough({ kind: 'message', key: 'late' }, () => new Promise((resolve) => { finish = resolve; }));
    await clearOfflineData(SESSION);
    finish({ subject: 'late' });
    await pending;
    await settle();
    assert.equal((await offlineUsage()).messages, 0);
    assert.equal(offlineEnabled(), true, 'it stays on');
  });

  it('a wipe that fails is not silent: the sign-in answer is forgotten at once and the sign-in page erases again', async () => {
    let failing = true;
    const flaky = { ...backend, clearAll: () => (failing ? Promise.reject(new Error('blocked')) : backend.clearAll()) };
    await startOffline(SESSION, flaky);
    await setOfflineEnabled(true, SESSION);
    await assert.rejects(wipeOfflineData(), /blocked/);
    assert.ok(backend.records.size > 0, 'the erase really failed');
    assert.equal(await restoreOfflineSession(flaky), null, 'nothing can be started from what is left');
    assert.equal(await finishPendingWipe(), 'failed', 'a second failure is reported to the sign-in page');
    failing = false;
    assert.equal(await finishPendingWipe(), 'done');
    assert.equal(backend.records.size, 0);
    assert.equal(backend.keys.size, 0);
    assert.equal(await finishPendingWipe(), 'none', 'nothing is pending any more');
  });

  it('does not erase on the sign-in page when no sign-out is unfinished (an expired session keeps its saved copy)', async () => {
    await startOffline(SESSION, backend);
    await setOfflineEnabled(true, SESSION);
    assert.equal(await finishPendingWipe(), 'none');
    assert.notEqual(await restoreOfflineSession(backend), null);
  });

  it('locks after the idle time and stays locked until a real sign-in', async () => {
    await startOffline(SESSION, backend);
    await setOfflineEnabled(true, SESSION);
    const listeners = new Map();
    const target = { addEventListener: (type, listener) => listeners.set(type, listener), removeEventListener: (type) => listeners.delete(type) };
    let clock = 0;
    let tick;
    let stopped = false;
    let locked = 0;
    startIdleLock(() => { locked += 1; }, { minutes: 15, target, now: () => clock, setTimer: (callback) => { tick = callback; return 1; }, clearTimer: () => { stopped = true; } });
    clock = 14 * 60_000;
    tick();
    assert.equal(locked, 0, 'not yet');
    listeners.get('keydown')();
    clock += 14 * 60_000;
    tick();
    assert.equal(locked, 0, 'activity restarts the wait');
    clock += 2 * 60_000;
    tick();
    assert.equal(locked, 1);
    assert.equal(stopped, true);
    assert.equal(listeners.size, 0, 'listeners are removed');
    assert.equal(offlineLocked(), true);
    assert.equal(await restoreOfflineSession(backend), null, 'the page no longer starts from the saved copy');
    await startOffline(SESSION, backend);
    assert.equal(offlineLocked(), false, 'signing in with the server unlocks it');
    assert.notEqual(await restoreOfflineSession(backend), null);
  });

  it('keeps the idle time per person, with 15 minutes as the default', async () => {
    await startOffline(SESSION, backend);
    assert.equal(offlineLockMinutes(), DEFAULT_LOCK_MINUTES);
    setOfflineLockMinutes(30);
    assert.equal(offlineLockMinutes(), 30);
    setOfflineLockMinutes(7);
    assert.equal(offlineLockMinutes(), DEFAULT_LOCK_MINUTES, 'an unknown choice falls back');
    assert.deepEqual([normalizeLockMinutes('60'), normalizeLockMinutes(undefined), normalizeLockMinutes(-1)], [60, DEFAULT_LOCK_MINUTES, DEFAULT_LOCK_MINUTES]);
    await startOffline({ ...SESSION, username: 'bob@example.test' }, backend);
    assert.equal(offlineLockMinutes(), DEFAULT_LOCK_MINUTES);
  });
});

describe('loadSession', () => {
  const answer = (status, body = {}) => async () => new Response(JSON.stringify(body), { status });

  it('reports offline only when the request got no answer at all', async () => {
    globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
    await assert.rejects(loadSession(), (error) => error.code === 'offline');
  });

  it('does not treat an answer from the server, even an error, as offline', async () => {
    for (const status of [403, 429, 500, 502, 503, 504]) {
      globalThis.fetch = answer(status);
      await assert.rejects(loadSession(), (error) => error.code === 'session_check_failed' && error.status === status, String(status));
    }
  });

  it('answers null when signed out, and the session when signed in', async () => {
    globalThis.fetch = answer(401);
    assert.equal(await loadSession(), null);
    globalThis.fetch = answer(200, { username: 'alice@example.test' });
    assert.equal((await loadSession()).username, 'alice@example.test');
  });
});

describe('connectivity', () => {
  beforeEach(() => noteNetworkResult(true));

  it('is offline after a request got no answer, and back online after one that did', () => {
    const states = [];
    const stop = onConnectivityChange((offline) => states.push(offline));
    assert.equal(isOffline(), false);
    noteNetworkResult(false);
    noteNetworkResult(false);
    assert.equal(isOffline(), true);
    noteNetworkResult(true);
    assert.equal(isOffline(), false);
    assert.deepEqual(states, [true, false], 'listeners hear changes only');
    stop();
    noteNetworkResult(false);
    assert.deepEqual(states, [true, false]);
  });
});
