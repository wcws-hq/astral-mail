/**
 * New-mail alerts for the whole app: a quiet poll of the inbox, desktop notifications, a short chime and the unread
 * count in the tab title. SOGo has no push, so this polls (at the user's "Refresh view" interval, never faster than
 * 30 seconds) and shares one new-mail detector with the mail list, which feeds it whenever it has just fetched the inbox.
 *
 * The exported pure functions (option parsing, new-message detection, notification plans, title text, poll timing,
 * tone files) do not touch the DOM and are unit tested. Everything that does is created by startAlerts().
 */

export const FLOOR_MS = 30_000;
/** Check interval while alerts are on but the user's refresh setting is "manually". */
export const MANUAL_FALLBACK_MS = 120_000;
const MAX_BACKOFF_MS = 15 * 60_000;
const MAX_BACKOFF_STEPS = 4;
/** More new messages than this in one check become a single grouped notification. */
export const GROUP_AFTER = 3;
const LOAD_LIMIT = 10;
const OPTIONS_KEY = 'astral-alerts';
const TITLE_COUNT = /^\((?:\d+\+?)\) /;
const MAX_TITLE_COUNT = 99;
const TEXT_LIMIT = 120;

const SOUND_BASE = '/audio/';

/** The tones for new mail; the person picks one. Files are in web/audio. */
export const SOUNDS = [
  { id: 'tone-1', label: 'Tone 1' },
  { id: 'tone-2', label: 'Tone 2' },
  { id: 'tone-3', label: 'Tone 3' },
  { id: 'tone-4', label: 'Tone 4' },
];

/** Fixed tones for the other app events. */
const EVENT_TONES = Object.freeze({ calendar: 'tone-1', sent: 'tone-2', snooze: 'tone-4' });

export const ALERT_DEFAULTS = Object.freeze({ notify: false, sound: false, soundId: 'tone-3', volume: 0.5, whileOpen: false, titleCount: true });

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Valid options from stored JSON (text or object); anything missing or invalid falls back to the defaults. */
export function parseAlertOptions(raw) {
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      value = null;
    }
  }
  const source = isRecord(value) ? value : {};
  const flag = (key) => (typeof source[key] === 'boolean' ? source[key] : ALERT_DEFAULTS[key]);
  const volume = typeof source.volume === 'number' && Number.isFinite(source.volume) ? clamp(source.volume, 0, 1) : ALERT_DEFAULTS.volume;
  const soundId = SOUNDS.some((sound) => sound.id === source.soundId) ? source.soundId : ALERT_DEFAULTS.soundId;
  return { notify: flag('notify'), sound: flag('sound'), soundId, volume, whileOpen: flag('whileOpen'), titleCount: flag('titleCount') };
}

function loadAlertOptions(storage = globalThis.localStorage) {
  try {
    return parseAlertOptions(storage?.getItem(OPTIONS_KEY));
  } catch {
    return parseAlertOptions(null);
  }
}

function saveAlertOptions(options, storage = globalThis.localStorage) {
  try {
    storage?.setItem(OPTIONS_KEY, JSON.stringify(options));
  } catch {
    // storage unavailable (private mode): the choice still applies until the page is closed
  }
}

/**
 * Finds messages that arrived since the last check. IMAP uids only grow, so anything above the highest uid seen so
 * far is new. The first check (`known` null) only sets the baseline, and a drop in the highest uid (the mailbox was
 * rebuilt) silently resets it.
 * @param {number | null} known highest uid seen so far
 * @param {number[]} uids every uid now in the inbox
 * @returns {{maxUid: number, fresh: number[]}} fresh is sorted newest first
 */
export function detectNew(known, uids) {
  const valid = uids.filter((uid) => Number.isInteger(uid) && uid > 0);
  const maxUid = valid.reduce((max, uid) => Math.max(max, uid), 0);
  if (known === null || maxUid < known) return { maxUid, fresh: [] };
  return { maxUid, fresh: valid.filter((uid) => uid > known).sort((a, b) => b - a) };
}

/** Removes control characters, collapses white space and shortens long text. The result is plain text. */
export function cleanText(value, limit = TEXT_LIMIT) {
  // eslint-disable-next-line no-control-regex
  const text = String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}\u2026` : text;
}

function senderLabel(message) {
  const first = message.from?.[0];
  return cleanText(first?.name || first?.email || 'Unknown sender', 60);
}

/**
 * Notifications to show for new unread messages. Up to GROUP_AFTER messages get one notification each; more
 * become a single grouped one that opens the inbox. `total` counts messages whose headers were not loaded too.
 * @param {{uid: number, subject: string, from: {name: string, email: string}[]}[]} messages loaded unread messages, newest first
 * @param {number} [total] how many new unread messages there are in all
 */
export function planNotifications(messages, total = messages.length) {
  if (total === 0) return [];
  if (total <= GROUP_AFTER && messages.length === total) {
    return messages.map((message) => ({ title: senderLabel(message), body: cleanText(message.subject) || '(no subject)', uid: message.uid, tag: `astral-mail-${message.uid}` }));
  }
  const senders = [...new Set(messages.map(senderLabel))];
  const shown = senders.slice(0, GROUP_AFTER);
  const rest = Math.max(0, senders.length - shown.length);
  const natural = shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : (shown[0] ?? '');
  const more = rest > 0 ? `${shown.join(', ')} and ${rest} more` : natural;
  return [{ title: `${total} new messages`, body: more ? `From ${more}` : 'Open your inbox to read them', uid: null, tag: 'astral-mail-group' }];
}

/** Short in-page text for the new-mail toast. */
export function toastText(plans) {
  const [only] = plans;
  if (plans.length === 1 && only?.uid !== null && only) return `New message from ${only.title}: ${only.body}`;
  const count = plans.length === 1 ? Number.parseInt(only?.title ?? '', 10) : plans.length;
  return `${Number.isFinite(count) ? count : plans.length} new messages`;
}

/**
 * Whether a desktop notification or sound is allowed right now. By default alerts only fire when the person is not
 * looking at the app (tab hidden or window not focused); "also while this tab is open" removes that condition.
 */
export function shouldAlert({ hidden, focused, whileOpen }) {
  return whileOpen || hidden || !focused;
}

/** "(3) Inbox | Astral Mail" for 3 unread; unchanged for none. Counts above 99 show as 99+. */
export function buildTitle(title, unread) {
  const base = stripTitleCount(title);
  const count = Number.isFinite(unread) ? Math.floor(unread) : 0;
  if (count <= 0) return base;
  return `(${count > MAX_TITLE_COUNT ? `${MAX_TITLE_COUNT}+` : count}) ${base}`;
}

export function stripTitleCount(title) {
  return String(title).replace(TITLE_COUNT, '');
}

/** The refresh interval to poll at: never below the floor, `fallbackMs` when the user chose "manually" (0 means do not poll). */
export function pollInterval(refreshMs, fallbackMs = 0) {
  const ms = refreshMs > 0 ? refreshMs : fallbackMs;
  return ms > 0 ? Math.max(FLOOR_MS, ms) : 0;
}

/** Wait before the next check: the interval, doubled after each failure up to a quarter hour. */
export function pollDelay(intervalMs, failures) {
  const base = Math.max(FLOOR_MS, intervalMs);
  return Math.min(Math.max(base, MAX_BACKOFF_MS), base * 2 ** Math.min(failures, MAX_BACKOFF_STEPS));
}

/** "every 30 seconds", "every minute", "every 5 minutes" or "manually" for an interval in milliseconds. */
export function describeInterval(ms) {
  if (!(ms > 0)) return 'manually';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `every ${seconds} seconds`;
  const minutes = Math.round(seconds / 60);
  if (minutes === 1) return 'every minute';
  if (minutes < 60) return `every ${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  return hours === 1 ? 'every hour' : `every ${hours} hours`;
}

/** Notification support and permission: 'unsupported', 'default', 'granted' or 'denied'. */
export function notificationPermission(env = globalThis) {
  return typeof env.Notification === 'undefined' ? 'unsupported' : env.Notification.permission;
}

/** Asks for notification permission. Call it only from a click. Resolves to the resulting permission state. */
export async function requestNotificationPermission(env = globalThis) {
  if (typeof env.Notification === 'undefined') return 'unsupported';
  try {
    return await env.Notification.requestPermission();
  } catch {
    return env.Notification.permission;
  }
}

function browserEnv() {
  return {
    setTimer: (fn, ms) => window.setTimeout(fn, ms),
    clearTimer: (id) => window.clearTimeout(id),
    hidden: () => document.hidden,
    onVisible(callback) {
      const listener = () => {
        if (!document.hidden) callback();
      };
      document.addEventListener('visibilitychange', listener);
      return () => document.removeEventListener('visibilitychange', listener);
    },
  };
}

/**
 * Repeating check. It waits `getIntervalMs()` between runs (0 pauses it), backs off after errors, pauses while the
 * tab is hidden unless `runHidden`, and runs at once when the tab becomes visible again.
 * @param {{task: () => Promise<unknown>, getIntervalMs: () => number, runHidden?: boolean, env?: ReturnType<typeof browserEnv>}} options
 */
export function createPoller({ task, getIntervalMs, runHidden = false, env = browserEnv() }) {
  let timer = null;
  let failures = 0;
  let running = false;
  let stopped = true;
  let unwatch = null;

  function schedule() {
    if (timer !== null) env.clearTimer(timer);
    timer = null;
    const interval = getIntervalMs();
    if (stopped || interval <= 0) return;
    timer = env.setTimer(() => {
      timer = null;
      if (!runHidden && env.hidden()) return;
      void run();
    }, pollDelay(interval, failures));
  }

  async function run() {
    if (running || stopped) return;
    running = true;
    try {
      await task();
      failures = 0;
    } catch {
      failures += 1;
    } finally {
      running = false;
      schedule();
    }
  }

  return {
    /** Starts checking; `immediate` makes the first run happen now instead of after one interval. */
    start({ immediate = false } = {}) {
      if (!stopped) return;
      stopped = false;
      unwatch = env.onVisible(() => {
        if (timer !== null) env.clearTimer(timer);
        timer = null;
        void run();
      });
      if (immediate) void run();
      else schedule();
    },
    stop() {
      stopped = true;
      if (timer !== null) env.clearTimer(timer);
      timer = null;
      unwatch?.();
      unwatch = null;
    },
    /** Runs a check now (when none is already running). */
    nudge: () => run(),
    /** Re-reads the interval, for example after the refresh setting changed. */
    reschedule: schedule,
  };
}

let controller = null;

/** The running alerts controller, or null before startAlerts(). */
export const getAlerts = () => controller;

/**
 * Starts the app-wide alerts. One instance lives for the page.
 * @param {{
 *   fetchSnapshot: () => Promise<{uids: number[], messages: Map<number, object>, unseen?: number} | null>,
 *   loadMessages: (uids: number[]) => Promise<object[]>,
 *   getRefreshMs: () => number,
 *   onOpen: (uid: number | null) => void,
 *   toast: (message: string) => void,
 * }} deps fetchSnapshot returns null when nothing changed
 */
export function startAlerts(deps) {
  let options = loadAlertOptions();
  let maxUid = null;
  let unread = 0;
  let lastObserved = 0;
  let titleWatcher = null;

  const alertsOn = () => options.notify || options.sound;
  const intervalMs = () => pollInterval(deps.getRefreshMs(), alertsOn() ? MANUAL_FALLBACK_MS : 0);

  function applyTitle() {
    const wanted = options.titleCount ? buildTitle(document.title, unread) : stripTitleCount(document.title);
    if (document.title !== wanted) document.title = wanted;
  }

  function showNotification(plan) {
    if (notificationPermission() !== 'granted') return;
    try {
      const note = new Notification(plan.title, { body: plan.body, tag: plan.tag, silent: true });
      note.addEventListener('click', () => {
        window.focus();
        note.close();
        deps.onOpen(plan.uid);
      });
    } catch {
      // some mobile browsers only allow notifications from a service worker
    }
  }

  function playTone(soundId, volume) {
    if (!SOUNDS.some((sound) => sound.id === soundId)) return;
    try {
      const audio = new Audio(`${SOUND_BASE}${soundId}.mp3`);
      audio.volume = clamp(volume, 0, 1);
      // Browsers refuse audio before the first click or key press on the page; then the alert stays silent.
      audio.play().catch(() => undefined);
    } catch {
      // audio is unsupported: alerts stay silent
    }
  }

  function announce(plans) {
    if (plans.length === 0) return;
    if (!document.hidden) deps.toast(toastText(plans));
    if (!shouldAlert({ hidden: document.hidden, focused: document.hasFocus(), whileOpen: options.whileOpen })) return;
    if (options.notify) for (const plan of plans) showNotification(plan);
    if (options.sound) playTone(options.soundId, options.volume);
  }

  async function observe(snapshot) {
    lastObserved = Date.now();
    if (!snapshot) return;
    const { maxUid: next, fresh } = detectNew(maxUid, snapshot.uids);
    maxUid = next;
    if (fresh.length === 0) return;
    const wanted = fresh.slice(0, LOAD_LIMIT);
    const missing = wanted.filter((uid) => !snapshot.messages.has(uid));
    const loaded = missing.length > 0 ? await deps.loadMessages(missing) : [];
    const byUid = new Map([...snapshot.messages, ...loaded.map((message) => [message.uid, message])]);
    const unreadLoaded = wanted.map((uid) => byUid.get(uid)).filter((message) => message && !message.read);
    announce(planNotifications(unreadLoaded, unreadLoaded.length + (fresh.length - wanted.length)));
  }

  async function tick() {
    // While the mail list is on screen and refreshing the inbox itself, it feeds observe(); do not ask twice.
    if (!document.hidden && Date.now() - lastObserved < intervalMs() * 1.5) return;
    await observe(await deps.fetchSnapshot());
  }

  const poller = createPoller({ task: tick, getIntervalMs: intervalMs, runHidden: true });

  titleWatcher = new MutationObserver(applyTitle);
  const titleNode = document.querySelector('title');
  if (titleNode) titleWatcher.observe(titleNode, { childList: true, characterData: true, subtree: true });

  controller = {
    get options() {
      return { ...options };
    },
    /** Feeds the detector with what the mail list has just fetched (null when it checked and nothing changed). */
    observe,
    setUnread(count) {
      unread = Number.isFinite(count) ? count : 0;
      applyTitle();
    },
    setOptions(patch) {
      options = parseAlertOptions({ ...options, ...patch });
      saveAlertOptions(options);
      applyTitle();
      poller.reschedule();
      return { ...options };
    },
    /** Plays the chosen new-mail tone now. Call it from a click so the browser allows audio. */
    testSound() {
      playTone(options.soundId, options.volume);
    },
    /** Plays the fixed tone of an app event ('calendar', 'sent' or 'snooze') when sounds are on. */
    playEvent(event) {
      if (options.sound) playTone(EVENT_TONES[event], options.volume);
    },
    /** Interval in ms between inbox checks right now, 0 when nothing is polled. */
    intervalMs,
    stop() {
      poller.stop();
      titleWatcher?.disconnect();
      controller = null;
    },
  };
  poller.start({ immediate: true });
  return controller;
}
