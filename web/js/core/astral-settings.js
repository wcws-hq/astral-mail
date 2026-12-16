/**
 * This app's own per-user settings, stored in SOGo's user settings under settings.AstralMail (a namespace of our
 * own, so the values follow the user to every device and SOGo never touches them).
 *
 *   getAstralSetting('layout.density', 'comfortable')   read a value; the fallback when nothing is stored
 *   setAstralSetting('folderColors', { ... })            store a JSON value (undefined removes the key)
 *
 * A write is applied locally at once and saved to SOGo shortly after, debounced and coalesced. Every save starts from
 * the LATEST settings loaded from SOGo and changes only the written paths, because SOGo replaces the whole settings
 * object on save: no other key, in our namespace or SOGo's own, is ever overwritten. Reads prefer, in order: this
 * browser's unsaved writes, the loaded SOGo settings, the display copy (before the settings are loaded).
 *
 * What this browser keeps in localStorage, and what it never does: the sensitive namespaces (SENSITIVE_NAMESPACES:
 * contact notes, pinned messages, reminders, the unsubscribed list, tracker statistics, snippets, signature designs, saved searches) are
 * never written to localStorage, not as a mirror and not in the list of unsaved writes. A reload before such a write
 * reached SOGo (under a second) loses it. Everything else that is waiting to be saved is remembered across a reload, and
 * the display choices (settings.AstralMail.layout: density, text size, accent and so on) are copied to a small key so the
 * page can paint its look before the settings load. Signing out saves what it can and then deletes the list of unsaved
 * writes, and the copy an older version kept of the whole namespace; the display copy stays.
 *
 * The path helpers and createAstralSettings() are DOM-free and unit tested; the exported functions use the shared
 * instance wired to core/prefs.js and core/session.js. The remembered unsaved writes are tagged with the signed-in
 * username and ignored (and deleted) for anyone else, and a save is refused unless the freshly loaded settings are
 * complete (isSafeToSave), because SOGo deletes every top-level key a save leaves out.
 */
import { getPreferences, loadPreferences, savePreferences } from './prefs.js';
import { getSession, onBeforeLogout } from './session.js';

const NAMESPACE = 'AstralMail';
/** The non-sensitive display choices (the layout subtree), for painting before the settings load. */
const DISPLAY_KEY = 'astral-display';
/** What older versions mirrored here: the whole namespace, in clear. It is deleted, never written. */
const LEGACY_MIRROR_KEY = 'astral-settings';
const UNSYNCED_KEY = 'astral-settings-unsynced';
const SAVE_DELAY_MS = 800;
const RETRY_DELAY_MS = 30_000;
/** How long signing out waits for a last save before it forgets the local copies anyway. */
const FORGET_WAIT_MS = 3_000;
const UNSAFE_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
/** Namespaces that hold what the user wrote or read: never copied to localStorage. */
export const SENSITIVE_NAMESPACES = new Set(['contactNotes', 'pinned', 'reminders', 'unsubscribed', 'trackerStats', 'snippets', 'savedSearches', 'signatures']);
/** Top-level settings SOGo always has for a user; a load without them is not a complete copy. */
const REQUIRED_MODULES = ['Calendar', 'Contact', 'Mail'];

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** 'a.b' or ['a', 'b'] as a list of keys. Empty paths and prototype keys are rejected. */
export function splitPath(path) {
  const segments = Array.isArray(path) ? path.map(String) : String(path).split('.');
  if (segments.length === 0 || segments.some((segment) => segment === '' || UNSAFE_SEGMENTS.has(segment))) {
    throw new Error(`Invalid settings path: ${String(path)}`);
  }
  return segments;
}

/** The value at `segments` in `root`, or `fallback` when any step is missing. */
export function getAtPath(root, segments, fallback) {
  let value = root;
  for (const segment of segments) {
    if (!isRecord(value) || !Object.hasOwn(value, segment)) return fallback;
    value = value[segment];
  }
  return value === undefined ? fallback : value;
}

/** Copy of `root` with `value` at `segments`. Siblings are carried over; a non-object on the way is replaced. */
export function setAtPath(root, segments, value) {
  const base = isRecord(root) ? root : {};
  const [head, ...rest] = segments;
  if (rest.length > 0) return { ...base, [head]: setAtPath(base[head], rest, value) };
  if (value !== undefined) return { ...base, [head]: value };
  const others = { ...base };
  delete others[head];
  return others;
}

/** `settings` with every operation ({path: string[], value}) applied, in order, inside our namespace. */
export function applyOperations(settings, operations) {
  const base = isRecord(settings) ? settings : {};
  let namespace = isRecord(base[NAMESPACE]) ? base[NAMESPACE] : {};
  for (const { path, value } of operations) namespace = setAtPath(namespace, path, value);
  return { ...base, [NAMESPACE]: namespace };
}

const startsWith = (path, prefix) => prefix.length <= path.length && prefix.every((segment, index) => segment === path[index]);

/** `operations` plus `next`, with the earlier operations that `next` makes irrelevant (same path or below it) dropped. */
export function queueOperation(operations, next) {
  return [...operations.filter((operation) => !startsWith(operation.path, next.path)), next];
}

function parseOperations(operations) {
  if (!Array.isArray(operations)) return [];
  return operations
    .filter((item) => isRecord(item) && Array.isArray(item.path) && item.path.length > 0 && item.path.every((segment) => typeof segment === 'string' && segment !== '' && !UNSAFE_SEGMENTS.has(segment)))
    .map((item) => ({ path: item.path, value: item.value }));
}

/**
 * SOGo rebuilds the stored settings from the object it is sent and deletes every top-level key that is missing, so a
 * save must start from a complete copy. Anything that lacks the modules SOGo always keeps is not trusted.
 */
export function isSafeToSave(settings) {
  return isRecord(settings) && REQUIRED_MODULES.every((module) => isRecord(settings[module]));
}

function readText(storage, key) {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeText(storage, key, text) {
  try {
    if (text === null) storage?.removeItem(key);
    else storage?.setItem(key, text);
  } catch {
    // storage unavailable (private mode): the value still applies for this page view
  }
}

/**
 * A stored record for `user`. Entries are tagged with the signed-in username so nothing one account left behind in a
 * shared browser is ever shown to or saved for another: an entry of someone else is deleted. While the user is not
 * known yet (null, very early at startup) any entry may be read, which only affects how the page looks.
 */
function readOwned(storage, key, user) {
  try {
    const parsed = JSON.parse(readText(storage, key) ?? 'null');
    if (!isRecord(parsed)) return null;
    if (user !== null && parsed.user !== user) {
      writeText(storage, key, null);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * @param {{getSettings: () => object, load: () => Promise<object>, save: (settings: object) => Promise<unknown>,
 *   getUser: () => string | null, storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>, delayMs?: number,
 *   retryDelayMs?: number, setTimer?: typeof setTimeout, clearTimer?: typeof clearTimeout}} options
 *   `getSettings` returns the loaded SOGo settings synchronously (and throws when they are not loaded yet);
 *   `load` resolves to the latest settings from SOGo; `save` stores a complete settings object; `getUser` is the
 *   signed-in username, or null before the session is known.
 */
export function createAstralSettings({ getSettings, load, save, getUser, storage = globalThis.localStorage, delayMs = SAVE_DELAY_MS, retryDelayMs = RETRY_DELAY_MS, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let queued = [];
  let queueUser = null;
  let timer = null;
  let running = false;
  let again = false;
  let retried = false;
  let started = false;
  const changeListeners = new Set();
  const savedListeners = new Set();
  // A browser that ran an older version still holds the clear copy of the whole namespace: it is deleted at startup.
  writeText(storage, LEGACY_MIRROR_KEY, null);

  /** Picks up the unsaved writes this browser holds for the signed-in user, once the user is known. */
  function adopt() {
    const user = getUser();
    if (user === null || user === queueUser) return;
    queueUser = user;
    queued = parseOperations(readOwned(storage, UNSYNCED_KEY, user)?.operations);
    started = false;
  }

  const persistQueue = () => {
    const local = queued.filter((operation) => !SENSITIVE_NAMESPACES.has(operation.path[0]));
    writeText(storage, UNSYNCED_KEY, local.length > 0 ? JSON.stringify({ user: queueUser, operations: local }) : null);
  };

  function loadedNamespace() {
    try {
      const namespace = getSettings()?.[NAMESPACE];
      return { loaded: true, namespace: isRecord(namespace) ? namespace : {} };
    } catch {
      const layout = displayCopy();
      return { loaded: false, namespace: layout === null ? {} : { layout } };
    }
  }

  function displayCopy() {
    try {
      const layout = JSON.parse(readText(storage, DISPLAY_KEY) ?? 'null')?.layout;
      return isRecord(layout) ? layout : null;
    } catch {
      return null;
    }
  }

  /** Our namespace as this person sees it: the loaded (or mirrored) values with unsaved writes on top. */
  function view() {
    adopt();
    const { loaded, namespace } = loadedNamespace();
    if (loaded) start();
    return applyOperations({ [NAMESPACE]: namespace }, queued)[NAMESPACE];
  }

  const mirror = () => {
    const layout = view().layout;
    writeText(storage, DISPLAY_KEY, isRecord(layout) ? JSON.stringify({ layout }) : null);
  };

  function schedule() {
    retried = false;
    if (timer !== null) clearTimer(timer);
    timer = setTimer(() => {
      timer = null;
      void run();
    }, delayMs);
  }

  /** Once the settings are loaded: anything left unsaved by an earlier page view is saved now. */
  function start() {
    if (started) return;
    started = true;
    // The loaded settings are the truth: the display copy follows them, so it never shows another account's look.
    mirror();
    if (queued.length > 0) schedule();
  }

  async function run() {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        const batch = queued;
        if (batch.length === 0) break;
        try {
          const latest = await load();
          if (!isSafeToSave(latest)) throw new Error('The settings did not load completely, so nothing is saved over them.');
          await save(applyOperations(latest, batch));
          retried = false;
          queued = queued.filter((operation) => !batch.includes(operation));
          persistQueue();
          mirror();
          for (const listener of savedListeners) listener();
        } catch {
          if (!retried) {
            retried = true;
            timer = setTimer(() => {
              timer = null;
              void run();
            }, retryDelayMs);
          }
        }
      } while (again);
    } finally {
      running = false;
    }
  }

  async function flush() {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
      await run();
    }
    while (running) await new Promise((resolve) => setTimeout(resolve, 0));
  }

  return {
    get(path, fallback) {
      return getAtPath(view(), splitPath(path), fallback);
    },
    set(path, value) {
      const segments = splitPath(path);
      const clean = value === undefined ? undefined : JSON.parse(JSON.stringify(value));
      adopt();
      started = true;
      queued = queueOperation(queued, { path: segments, value: clean });
      persistQueue();
      mirror();
      schedule();
      for (const listener of changeListeners) listener(segments);
    },
    /** Calls `listener(pathSegments)` after every write made through this instance. Returns an unsubscribe function. */
    onChange(listener) {
      changeListeners.add(listener);
      return () => changeListeners.delete(listener);
    },
    /** Calls `listener()` after a save reached SOGo. Returns an unsubscribe function. */
    onSaved(listener) {
      savedListeners.add(listener);
      return () => savedListeners.delete(listener);
    },
    /** Resolves once nothing is queued or running (used by tests and when leaving a screen). */
    flush,
    /**
     * Sign-out: tries to save what is waiting (for at most FORGET_WAIT_MS), then deletes the list of unsaved writes and
     * the old whole-namespace copy from localStorage and drops them from memory. The display copy stays.
     */
    async forget() {
      let giveUp = null;
      const wait = new Promise((resolve) => {
        giveUp = setTimer(resolve, FORGET_WAIT_MS);
      });
      await Promise.race([flush().catch(() => undefined), wait]);
      clearTimer(giveUp);
      if (timer !== null) clearTimer(timer);
      timer = null;
      queued = [];
      queueUser = null;
      started = false;
      writeText(storage, UNSYNCED_KEY, null);
      writeText(storage, LEGACY_MIRROR_KEY, null);
    },
  };
}

const shared = createAstralSettings({
  getSettings: () => getPreferences().settings,
  getUser: () => getSession()?.username ?? null,
  load: async () => (await loadPreferences(true)).settings,
  // SOGo's save handles "settings" on its own (UIxPreferences.m saveAction), so defaults are left alone.
  save: (settings) => savePreferences({ settings }),
});

export const getAstralSetting = shared.get;
export const setAstralSetting = shared.set;
export const onAstralSettingChange = shared.onChange;
export const onAstralSettingsSaved = shared.onSaved;
export const flushAstralSettings = shared.flush;

onBeforeLogout(shared.forget);
