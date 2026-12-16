/**
 * Reminders of the signed-in user: snoozed messages and follow-ups. Two places can keep them: this webmail's backend when it
 * has a store (scheduled send is on), where it can also do them with the stored app password, and otherwise the person's
 * SOGo settings (settings.AstralMail.reminders), where only this browser can. Either way the list is read from here, and
 * whatever the server cannot do on its own while the app is open is done here with the live session:
 *   a snoozed message that is due is moved back, a follow-up that is due gets its reply check, and follow-ups that are still
 *   waiting are checked now and then so a reply cancels them early.
 * Changes are announced through subscribeReminders(). The store is built by createReminderStore() from its dependencies, so
 * tests can drive it without a browser; the instance the app uses is made at the bottom.
 */
import { request } from '../../core/api.js';
import { getAlerts } from '../../core/alerts.js';
import { getAstralSetting, setAstralSetting } from '../../core/astral-settings.js';
import { getSession } from '../../core/session.js';
import { toast } from '../../core/ui.js';
import { ensureLoaded } from './store.js';
import { checkForReply, returnSnoozedMessage } from './reminders-sogo.js';
import {
  REMINDERS_SETTINGS_PATH,
  announcementText,
  clientWork,
  dueForCheck,
  localJobFrom,
  needsActionCount,
  normalizeLocalJobs,
  serverJobs,
  toStoredJob,
  unannounced,
} from './reminders-model.js';
import { rememberFailures } from './scheduled-model.js';
import { scheduledSendEnabled } from './scheduled-store.js';

const ENDPOINT = '/api/reminders';
const POLL_MS = 60_000;
const SEEN_KEY = 'astral-mail.reminders-announced';
const CHECKS_PER_PASS = 3;
export const NO_FOLDER_TEXT = 'The Snoozed folder no longer exists, so this message could not be brought back. Create the folder again and choose Try again.';
export const TRIED_TEXT = 'It could not be brought back just now. Choose Try again.';

const newId = () => `l${globalThis.crypto?.randomUUID?.().replaceAll('-', '') ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`}`;

/**
 * @param {{
 *   request: (url: string, options?: object) => Promise<any>,
 *   onServer: () => boolean,
 *   getSetting: (path: string, fallback: any) => any,
 *   setSetting: (path: string, value: any) => void,
 *   sogo: {returnSnoozedMessage: (job: object) => Promise<string>, checkForReply: (job: object) => Promise<{kind: string, from?: string}>},
 *   ensureLoaded: () => Promise<void>,
 *   toast: (message: string) => void,
 *   playSound: () => void,
 *   mailChanged: () => void,
 *   storage: {getItem: (key: string) => string | null, setItem: (key: string, value: string) => void} | undefined,
 *   user: () => string,
 *   now?: () => number,
 * }} deps
 */
export function createReminderStore(deps) {
  const now = deps.now ?? Date.now;
  const listeners = new Set();
  const state = {
    jobs: [],
    background: null,
    loaded: false,
    running: false,
    /** Job id -> when a reply check was last started, so a check is not repeated more often than REPLY_CHECK_MS. */
    checked: new Map(),
    /** Job id -> what went wrong in this browser (not kept: the next visit tries again). */
    problems: new Map(),
    busy: new Set(),
    announcedOnce: false,
  };

  const emit = () => {
    for (const listener of listeners) listener();
  };
  const localJobs = () => normalizeLocalJobs(deps.getSetting(REMINDERS_SETTINGS_PATH, []));
  const writeLocal = (jobs) => deps.setSetting(REMINDERS_SETTINGS_PATH, jobs.map(toStoredJob));
  const readLocal = () => {
    state.jobs = localJobs();
    emit();
  };
  const replaceJob = (job) => {
    state.jobs = state.jobs.map((entry) => (entry.id === job.id ? job : entry));
    emit();
  };
  const patchServer = async (job, json) => replaceJob({ ...(await deps.request(`${ENDPOINT}/${encodeURIComponent(job.id)}`, { method: 'PATCH', json })), origin: 'server' });

  function seenIds() {
    try {
      const stored = JSON.parse(deps.storage?.getItem(`${SEEN_KEY}.${deps.user()}`) ?? '[]');
      return new Set(Array.isArray(stored) ? stored.filter((id) => typeof id === 'string') : []);
    } catch {
      return new Set();
    }
  }

  function saveSeenIds(ids) {
    try {
      deps.storage?.setItem(`${SEEN_KEY}.${deps.user()}`, JSON.stringify(ids));
    } catch {
      // private mode or a full store: the person may then be told twice, which is harmless
    }
  }

  const api = {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** Whether this webmail's backend keeps the reminders (scheduled send is on). Otherwise they are kept in the person's settings. */
    onServer: () => deps.onServer(),

    /** What the server said about background access ({reason, ready}), or null for a server without a store and before the first answer. */
    background: () => state.background,

    /** The reminders, with failures of this browser's own attempts shown as needing attention. */
    jobs: () => state.jobs.map((job) => (state.problems.has(job.id) ? { ...job, status: 'attention', error: state.problems.get(job.id) } : job)),

    loaded: () => state.loaded,

    /** Reloads the list (and, from the server, what it says about background access). */
    async refresh() {
      if (deps.onServer()) {
        const payload = await deps.request(ENDPOINT);
        state.jobs = serverJobs(payload?.jobs);
        state.background = payload?.background ?? null;
        state.loaded = true;
        emit();
      } else {
        state.background = null;
        state.loaded = true;
        readLocal();
      }
      return state.jobs;
    },

    /**
     * Registers a reminder (a body from snooze-model.js snoozeRequest or followup-model.js followUpRequest).
     * @returns {Promise<object>} the job
     */
    async add(body) {
      if (deps.onServer()) {
        const job = { ...(await deps.request(ENDPOINT, { method: 'POST', json: body })), origin: 'server' };
        state.jobs = [...state.jobs.filter((entry) => entry.id !== job.id), job];
        emit();
        return job;
      }
      const job = localJobFrom(body, newId(), now());
      const jobs = [...localJobs(), job];
      if (normalizeLocalJobs(jobs.map(toStoredJob)).length < jobs.length) throw new Error('You have too many reminders. Remove some first.');
      writeLocal(jobs);
      readLocal();
      return job;
    },

    /** Changes when a reminder is due (snooze again, change the time, try again). Puts it back to waiting. */
    async reschedule(job, dueAt) {
      state.problems.delete(job.id);
      state.checked.delete(job.id);
      if (job.origin === 'server') return patchServer(job, { action: 'reschedule', dueAt: new Date(dueAt).toISOString() });
      writeLocal(localJobs().map((entry) => {
        if (entry.id !== job.id) return entry;
        const next = { ...entry, status: 'waiting', dueAt: new Date(dueAt).toISOString() };
        delete next.error;
        delete next.possibleReplyFrom;
        return next;
      }));
      return readLocal();
    },

    /** Records the uid a snoozed message has in the Snoozed folder. */
    async locate(job, uid) {
      if (job.origin === 'server') return patchServer(job, { action: 'locate', uid });
      writeLocal(localJobs().map((entry) => (entry.id === job.id && entry.kind === 'snooze' ? { ...entry, snoozed: { ...entry.snoozed, uid } } : entry)));
      return readLocal();
    },

    /** Removes a reminder: cancels it, dismisses it or forgets one that is finished. A snoozed message stays where it is. */
    async remove(job) {
      state.problems.delete(job.id);
      state.checked.delete(job.id);
      if (job.origin === 'server') await deps.request(`${ENDPOINT}/${encodeURIComponent(job.id)}`, { method: 'DELETE' });
      else writeLocal(localJobs().filter((entry) => entry.id !== job.id));
      state.jobs = state.jobs.filter((entry) => entry.id !== job.id);
      emit();
    },

    /** Brings a snoozed message back now, with the live session, and forgets the reminder. Resolves to 'moved' or 'missing'. */
    async unsnoozeNow(job) {
      const result = await deps.sogo.returnSnoozedMessage(job);
      if (result === 'no_folder') throw new Error(NO_FOLDER_TEXT);
      await api.remove(job);
      return result;
    },

    /**
     * One pass of the work this browser does when the server cannot (see the top of the file). Never runs twice at once.
     * Failures of the mail server or of SOGo leave jobs as they are for the next pass.
     */
    async runWork() {
      if (state.running) return;
      state.running = true;
      try {
        await deps.ensureLoaded();
        await api.refresh();
        await work();
        state.announcedOnce = true;
      } catch {
        // SOGo or the backend did not answer: the next pass tries again
      } finally {
        state.running = false;
      }
    },
  };

  /** `possibleReplyFrom`: the address of a message that only looks like a reply. It is noted on the job, which is still listed for the person to look at. */
  async function markDue(job, possibleReplyFrom) {
    const note = possibleReplyFrom === undefined ? {} : { possibleReplyFrom };
    if (job.origin === 'server') return patchServer(job, { action: 'mark_due', ...note });
    writeLocal(localJobs().map((entry) => (entry.id === job.id ? { ...entry, status: 'due', ...note } : entry)));
    return readLocal();
  }

  async function bringBack(job) {
    try {
      const result = await deps.sogo.returnSnoozedMessage(job);
      if (result === 'no_folder') {
        state.problems.set(job.id, NO_FOLDER_TEXT);
        emit();
        return null;
      }
      await api.remove(job);
      return result === 'moved' ? job : null;
    } catch {
      state.problems.set(job.id, TRIED_TEXT);
      emit();
      return null;
    }
  }

  /**
   * Looks for a reply. Only a message that answers the sent one through its headers cancels the follow-up. A message that
   * merely looks like a reply (a recipient's address and the same subject, which anyone can forge) is reported, never acted on here.
   * @returns {Promise<{kind: 'replied' | 'possible' | 'none' | 'failed', from?: string}>}
   */
  async function lookForReply(job, at) {
    state.checked.set(job.id, at);
    try {
      const found = await deps.sogo.checkForReply(job);
      if (found.kind === 'thread') {
        await api.remove(job);
        return { kind: 'replied' };
      }
      return found;
    } catch {
      return { kind: 'failed' };
    }
  }

  /** Tells the person once about reminders that came due or returned, and cleans up what the server kept only for that. */
  async function announce() {
    const seen = seenIds();
    const fresh = unannounced(state.jobs, seen);
    if (fresh.length === 0) return;
    const message = announcementText(fresh);
    if (message !== null) deps.toast(message);
    // A sound for what happens while the app is open, not for what happened while it was closed.
    if (state.announcedOnce) deps.playSound();
    saveSeenIds(rememberFailures(seen, fresh.map((job) => job.id), state.jobs.map((job) => job.id)));
    const returned = fresh.filter((job) => job.kind === 'snooze');
    if (returned.length > 0) deps.mailChanged();
    for (const job of returned) await api.remove(job).catch(() => undefined);
  }

  async function work() {
    const at = now();
    const plan = clientWork(api.jobs().filter((job) => !state.problems.has(job.id)), state.background, at);
    const back = [];
    for (const job of plan.returns) {
      if (state.busy.has(job.id)) continue;
      state.busy.add(job.id);
      try {
        const done = await bringBack(job);
        if (done) back.push(done);
      } finally {
        state.busy.delete(job.id);
      }
    }
    const checks = [...dueForCheck(plan.replyChecksDue, state.checked, at), ...dueForCheck(plan.replyChecksEarly, state.checked, at)].slice(0, CHECKS_PER_PASS);
    for (const job of checks) {
      const outcome = await lookForReply(job, at);
      // Only at its time: before that, a look-alike changes nothing and the follow-up keeps waiting.
      if ((outcome.kind === 'none' || outcome.kind === 'possible') && Date.parse(job.dueAt) <= at) await markDue(job, outcome.kind === 'possible' ? outcome.from : undefined).catch(() => undefined);
    }
    if (back.length > 0) {
      deps.toast(announcementText(back.map((job) => ({ ...job, status: 'returned' }))));
      if (state.announcedOnce) deps.playSound();
    }
    await announce();
  }

  return api;
}

const store = createReminderStore({
  request,
  onServer: scheduledSendEnabled,
  getSetting: getAstralSetting,
  setSetting: setAstralSetting,
  sogo: { returnSnoozedMessage, checkForReply },
  ensureLoaded,
  toast: (message) => toast(message),
  playSound: () => getAlerts()?.playEvent('snooze'),
  mailChanged: () => window.dispatchEvent(new CustomEvent('mail:changed')),
  storage: globalThis.localStorage,
  user: () => getSession()?.username ?? '',
});

export const subscribeReminders = store.subscribe;
export const remindersOnServer = store.onServer;
export const reminderBackground = store.background;
export const reminderJobs = store.jobs;
export const remindersLoaded = store.loaded;
export const refreshReminders = store.refresh;
export const addReminder = store.add;
export const rescheduleReminder = store.reschedule;
export const locateReminder = store.locate;
export const removeReminder = store.remove;
export const unsnoozeNow = store.unsnoozeNow;
export const runReminderWork = store.runWork;
/** Reminders that need the person's attention, for the sidebar count. */
export const reminderCount = () => needsActionCount(store.jobs());

let timer = 0;

function onVisible() {
  if (!document.hidden) void store.runWork();
}

/** Runs the work now and then every minute while the app is open (and again whenever the tab comes back into view). */
export function startReminderWork() {
  stopReminderWork();
  void store.runWork();
  timer = window.setInterval(() => {
    if (!document.hidden) void store.runWork();
  }, POLL_MS);
  document.addEventListener('visibilitychange', onVisible);
}

export function stopReminderWork() {
  window.clearInterval(timer);
  timer = 0;
  document.removeEventListener('visibilitychange', onVisible);
}
