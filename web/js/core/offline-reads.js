/**
 * Offline reading, opt in and off by default. When it is on, the answers to a handful of read-only mail requests (the
 * message you open, the list snapshot, the folder tree and the preferences the mailbox needs to draw itself) are also
 * saved, encrypted, in this browser (core/offline-cache.js). When the server cannot be reached, those same requests are
 * answered from the saved copy. Nothing else is saved: not attachments, not images, not search results, not calendar or
 * contacts. The on/off switch, the message limit and the idle lock time are kept per person in this browser, not in the
 * mail server's settings, because they describe what this device keeps.
 *
 * The wiring is one call in core/api.js: request() asks slotFor() whether a request is one of these reads.
 */
import { isOffline } from './connectivity.js';
import { DEFAULT_MAX_MESSAGES, OfflineStore, idbBackend, normalizeMaxMessages, userIdFor } from './offline-cache.js';
import { onBeforeLogout, useOfflineSession } from './session.js';

const SETTINGS_KEY = 'astral.offline.v1';
const NETWORK_ERRORS = new Set(['offline', 'upstream_unavailable', 'upstream_timeout']);
const GATEWAY_STATUSES = new Set([502, 503, 504]);
const DIGITS = /^\d+$/;
/** The parts of the sign-in answer the page needs to start. The CSRF token is never saved: nothing can be changed offline. */
const SESSION_FIELDS = ['username', 'displayName', 'mailcowUiUrl', 'maxUploadBytes', 'scheduledSend', 'scheduleMaxHours', 'passkeys'];
/** Set while an erase is under way. Still set on the sign-in page means the last one did not finish, so it runs again. */
const WIPE_PENDING_KEY = 'astral.offline.wipe-pending';
/** Set by the idle lock. While set, the page does not start from the saved sign-in answer: a real sign-in clears it. */
const LOCKED_KEY = 'astral.offline.locked';
export const LOCK_MINUTE_CHOICES = [5, 15, 30, 60];
export const DEFAULT_LOCK_MINUTES = 15;
const LOCK_CHECK_MS = 15_000;
const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'];

/** JSON with sorted keys, so the same request body always gives the same key. */
export function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

const isFolderSegment = (segment) => segment.startsWith('folder');

/**
 * Whether a request to this app's SOGo proxy is one of the saved reads, and under which key. Only the signed-in user's
 * own data ("me") is ever saved. Searches and label filters are not.
 * @returns {{kind: string, key: string} | null}
 */
export function slotFor(url, method, json) {
  const [pathname = ''] = String(url).split('?');
  const prefix = '/api/sogo/me/';
  if (!pathname.startsWith(prefix)) return null;
  const segments = pathname.slice(prefix.length).split('/');
  if (method === 'GET') {
    if (segments.length === 1 && (segments[0] === 'jsonDefaults' || segments[0] === 'jsonSettings')) return { kind: 'boot', key: segments[0] };
    if (segments[0] !== 'Mail') return null;
    if (segments.length === 2 && segments[1] === 'mailAccounts') return { kind: 'boot', key: 'mailAccounts' };
    const last = segments.at(-1);
    if (segments.length === 3 && DIGITS.test(segments[1] ?? '') && (last === 'view' || last === 'viewAll')) return { kind: 'boot', key: `folders/${segments[1]}/${last}` };
    const folders = segments.slice(2, -2);
    if (last === 'view' && DIGITS.test(segments.at(-2) ?? '') && DIGITS.test(segments[1] ?? '') && folders.length > 0 && folders.every(isFolderSegment)) {
      return { kind: 'message', key: segments.slice(1, -1).join('/') };
    }
    return null;
  }
  if (method !== 'POST' || segments[0] !== 'Mail') return null;
  if (segments.length === 2 && segments[1] === 'unseenCount') return { kind: 'boot', key: `unseen:${stableJson(json)}` };
  const folders = segments.slice(2, -1);
  if (!DIGITS.test(segments[1] ?? '') || folders.length === 0 || !folders.every(isFolderSegment)) return null;
  const box = segments.slice(1, -1).join('/');
  if (segments.at(-1) === 'view') {
    if (json?.filters || json?.labels) return null;
    return { kind: 'list', key: `${box}:${stableJson(json)}` };
  }
  if (segments.at(-1) === 'headers' && Array.isArray(json?.uids)) return { kind: 'headers', key: `${box}:${json.uids.join(',')}` };
  return null;
}

// ---------- This browser's choice ----------

function readSettings(storage = globalThis.localStorage) {
  try {
    const parsed = JSON.parse(storage.getItem(SETTINGS_KEY) ?? '{}');
    return { last: typeof parsed.last === 'string' ? parsed.last : null, users: parsed.users && typeof parsed.users === 'object' ? parsed.users : {} };
  } catch {
    return { last: null, users: {} };
  }
}

function writeSettings(settings, storage = globalThis.localStorage) {
  try {
    storage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // storage is full or blocked: the choice lasts until the page closes
  }
}

function readFlag(key, storage = globalThis.localStorage) {
  try {
    return storage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function writeFlag(key, on, storage = globalThis.localStorage) {
  try {
    if (on) storage.setItem(key, '1');
    else storage.removeItem(key);
  } catch {
    // storage is blocked: nothing could be saved in it in the first place
  }
}

/** Saved mail that was not refreshed for this long is removed when the page starts. */
const MAX_SAVED_AGE_MS = 30 * 24 * 3_600_000;

let active = null;

// Signing out erases saved mail, whichever way the page started (online, or from the saved sign-in answer), unless "Open mail faster"
// is on: then the mail stays for the next sign-in here and only the saved sign-in answer goes.
onBeforeLogout(endSavedSession);

const activeStore = () => (active?.enabled ? active.store : null);

function openFor(userId, choice, backend) {
  return { userId, backend, enabled: choice?.enabled === true, store: new OfflineStore({ backend, userId, maxMessages: choice?.maxMessages ?? DEFAULT_MAX_MESSAGES }) };
}

/** Whether the browser can keep encrypted data (WebCrypto and IndexedDB). */
export function offlineSupported() {
  return Boolean(globalThis.crypto?.subtle && globalThis.indexedDB);
}

/**
 * Sets up offline reading for the person who just signed in. When it is on, the sign-in answer is saved for offline starts.
 * When the server asks for it (`session.offlineAuto`) and this person has never chosen in this browser, offline reading and
 * "Open mail faster" are turned on for them; a choice they made, off included, is never overridden.
 * @returns {Promise<{autoEnabled: boolean} | undefined>} undefined when this browser cannot keep encrypted data
 */
export async function startOffline(session, backend = idbBackend()) {
  if (!offlineSupported()) return undefined;
  writeFlag(LOCKED_KEY, false);
  const userId = await userIdFor(session.username);
  let settings = readSettings();
  const autoEnabled = session.offlineAuto === true && settings.users[userId]?.enabled === undefined;
  if (autoEnabled) {
    settings = { ...settings, users: { ...settings.users, [userId]: { ...settings.users[userId], enabled: true, fast: true } } };
    writeSettings(settings);
  }
  active = openFor(userId, settings.users[userId], backend);
  if (active.enabled) {
    writeSettings({ ...settings, last: userId });
    await saveSession(session);
    // Saved mail that was not refreshed for this long is not kept, so a device that is no longer used does not hold mail for ever.
    void active.store.purgeOlderThan(MAX_SAVED_AGE_MS).catch(() => 0);
  }
  return { autoEnabled };
}

/**
 * Sign-out. With "Open mail faster" off, everything saved is erased. With it on, the mail stays encrypted for the next sign-in
 * of the same account, and only what lets the page start without signing in (the saved sign-in answer) is forgotten.
 */
async function endSavedSession() {
  if (!offlineFast()) return wipeOfflineData();
  const store = active.store;
  active.enabled = false;
  writeSettings({ ...readSettings(), last: null });
  await store.remove('session', 'session');
}

async function saveSession(session) {
  const snapshot = Object.fromEntries(SESSION_FIELDS.filter((field) => field in session).map((field) => [field, session[field]]));
  await active.store.put('session', 'session', snapshot).catch(() => false);
}

/**
 * For a page that cannot reach the server: the saved sign-in answer of the person who last used offline reading here,
 * or null. It carries no CSRF token, so nothing can be changed with it.
 */
export async function restoreOfflineSession(backend = idbBackend()) {
  if (!offlineSupported() || offlineLocked()) return null;
  const settings = readSettings();
  if (!settings.last || settings.users[settings.last]?.enabled !== true) return null;
  active = openFor(settings.last, settings.users[settings.last], backend);
  try {
    const saved = await active.store.get('session', 'session');
    if (!saved || typeof saved.username !== 'string') return null;
    const session = { ...saved, csrfToken: '', signInAlert: null, offline: true };
    useOfflineSession(session);
    return session;
  } catch {
    return null;
  }
}

export const offlineEnabled = () => active?.enabled === true;

export const offlineMaxMessages = () => normalizeMaxMessages(readSettings().users[active?.userId]?.maxMessages);

export function normalizeLockMinutes(value) {
  const minutes = Number(value);
  return LOCK_MINUTE_CHOICES.includes(minutes) ? minutes : DEFAULT_LOCK_MINUTES;
}

export const offlineLockMinutes = () => normalizeLockMinutes(readSettings().users[active?.userId]?.lockMinutes);

export function setOfflineLockMinutes(value) {
  saveChoice({ lockMinutes: normalizeLockMinutes(value) });
}

/**
 * "Open mail faster": use the saved copy first while the server is reached. Only with offline reading on, since it is the same
 * saved copy with the same limits. A folder list is drawn from its saved snapshot at once and then replaced by the real answer
 * (readThrough's onSaved); a message that was opened before is answered from the saved copy while a fresh one is fetched and
 * saved for next time. Nothing else is answered early: the folder tree, unread counts and settings change when you change them
 * and are always asked for.
 */
export const offlineFast = () => active?.enabled === true && readSettings().users[active.userId]?.fast === true;

export function setOfflineFast(on) {
  saveChoice({ fast: on === true });
}

/** Whether the idle lock has closed the saved copy until the next real sign-in. */
export const offlineLocked = () => readFlag(LOCKED_KEY);

/**
 * For a page that started from the saved sign-in answer: after `minutes` without a click, key press, scroll or touch the
 * saved copy locks, `onLock` runs (the app reloads), and the page will not start from the saved copy again until the
 * person signs in with the server. This is a courtesy against someone walking up to an unattended screen; it is not
 * encryption, because whoever has the browser profile can read the saved copy another way. Returns a function that stops it.
 */
export function startIdleLock(onLock, { minutes = offlineLockMinutes(), target = globalThis.document, now = Date.now, setTimer = setInterval, clearTimer = clearInterval } = {}) {
  let lastActive = now();
  const touch = () => {
    lastActive = now();
  };
  for (const type of ACTIVITY_EVENTS) target.addEventListener(type, touch, { passive: true, capture: true });
  const stop = () => {
    clearTimer(timer);
    for (const type of ACTIVITY_EVENTS) target.removeEventListener(type, touch, { capture: true });
  };
  const timer = setTimer(() => {
    if (now() - lastActive < minutes * 60_000) return;
    stop();
    writeFlag(LOCKED_KEY, true);
    onLock();
  }, LOCK_CHECK_MS);
  return stop;
}

function saveChoice(change) {
  const settings = readSettings();
  const previous = settings.users[active.userId] ?? {};
  writeSettings({ last: active.enabled ? active.userId : settings.last, users: { ...settings.users, [active.userId]: { ...previous, ...change } } });
}

/** Turns offline reading on or off. Turning it off erases what was saved. */
export async function setOfflineEnabled(enabled, session) {
  if (!active) throw new Error('Offline reading is not available in this browser.');
  if (enabled) {
    active.enabled = true;
    saveChoice({ enabled: true });
    await saveSession(session);
    return;
  }
  active.enabled = false;
  saveChoice({ enabled: false, fast: undefined });
  await wipeOfflineData();
}

export async function setOfflineMaxMessages(value) {
  const maxMessages = normalizeMaxMessages(value);
  saveChoice({ maxMessages });
  await active.store.setMaxMessages(maxMessages);
}

/** What is saved now, or null when offline reading is not set up. */
export async function offlineUsage() {
  return active ? active.store.stats() : null;
}

/**
 * Erases all saved data in this browser (all accounts) and the key that sealed it. Run on sign-out and by "Clear offline
 * data". The saved copy is closed first and the sign-in answer is forgotten at once, so a read that finishes during the
 * erase cannot save into the emptied store and a failed erase still leaves nothing to start from. A pending mark stays
 * until the erase completed; the sign-in page erases again when it finds it (finishPendingWipe).
 */
export async function wipeOfflineData() {
  if (active) active.enabled = false;
  writeSettings({ ...readSettings(), last: null });
  writeFlag(WIPE_PENDING_KEY, true);
  await (active?.store ?? new OfflineStore({ backend: idbBackend(), userId: '' })).clear();
  writeFlag(WIPE_PENDING_KEY, false);
}

/**
 * For the sign-in page: erases again when the last sign-out could not finish.
 * @returns {Promise<'none' | 'done' | 'failed'>} 'failed' means saved mail may still be in this browser.
 */
export async function finishPendingWipe() {
  if (!readFlag(WIPE_PENDING_KEY)) return 'none';
  if (!offlineSupported()) {
    writeFlag(WIPE_PENDING_KEY, false);
    return 'none';
  }
  try {
    await wipeOfflineData();
    return 'done';
  } catch {
    return 'failed';
  }
}

/** The "Clear offline data" button: erases everything, and when offline reading stays on, starts again with the sign-in answer. */
export async function clearOfflineData(session) {
  const previous = active;
  await wipeOfflineData();
  if (!previous) return;
  // A new store: a read that started before the erase holds the old one and cannot save into this one.
  active = openFor(previous.userId, readSettings().users[previous.userId], previous.backend);
  if (active.enabled) {
    saveChoice({});
    await saveSession(session);
  }
}

// ---------- Reading through the saved copy ----------

function isNetworkFailure(error) {
  return NETWORK_ERRORS.has(error?.code) || GATEWAY_STATUSES.has(error?.status);
}

const recall = (store, slot) => store.get(slot.kind, slot.key).catch(() => undefined);

/** Saves an answer unless signing out, switching off or clearing closed this store while the request was running. */
function save(store, slot, value) {
  if (activeStore() === store) void store.put(slot.kind, slot.key, value).catch(() => false);
}

/**
 * Saves a message ahead of time so opening it later is quick ("Open mail faster" only). Does nothing when the message is
 * already saved, when the page is offline, or when the request fails; resolves to nothing. It never answers a screen.
 */
export async function warmThrough(slot, fetcher) {
  const store = activeStore();
  if (!store || !offlineFast() || isOffline() || slot.kind !== 'message') return;
  if ((await recall(store, slot)) !== undefined) return;
  try {
    save(store, slot, await fetcher());
  } catch {
    // a warm-up that fails is simply not saved; opening the message later asks the server as usual
  }
}

/**
 * Runs the real request and saves its answer; when the server cannot be reached, answers from the saved copy if there is
 * one. While the page already knows it is offline the saved copy is tried first.
 *
 * With "Open mail faster" on (offlineFast), a saved message is the answer and the real request only refreshes the saved copy,
 * and for a folder list `onSaved(snapshot)` is called with the saved snapshot if it arrives before the real answer. The real
 * answer is still what this resolves to.
 */
export async function readThrough(slot, fetcher, { onSaved } = {}) {
  const store = activeStore();
  if (!store) return fetcher();
  if (isOffline()) {
    const saved = await recall(store, slot);
    if (saved !== undefined) return saved;
  }
  const fast = offlineFast() && !isOffline();
  if (fast && slot.kind === 'message') {
    const saved = await recall(store, slot);
    if (saved !== undefined) {
      void fetcher().then((value) => save(store, slot, value), () => undefined);
      return saved;
    }
  }
  let answered = false;
  if (fast && (slot.kind === 'list' || slot.kind === 'headers') && onSaved) {
    void recall(store, slot).then((saved) => {
      if (answered || saved === undefined || activeStore() !== store) return;
      onSaved(saved);
    });
  }
  try {
    const value = await fetcher();
    save(store, slot, value);
    return value;
  } catch (error) {
    if (!isNetworkFailure(error)) throw error;
    const saved = await recall(store, slot);
    if (saved === undefined) throw error;
    return saved;
  } finally {
    answered = true;
  }
}
