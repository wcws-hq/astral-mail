/**
 * Scheduled sends of the signed-in user, kept by this app's backend (SOGo has no scheduled send), and the status of the
 * app password they are sent with. The sidebar count, the Scheduled list, the schedule dialog and the Settings card all read
 * from here; changes are announced through subscribeScheduled().
 */
import { request } from '../../core/api.js';
import { getSession } from '../../core/session.js';
import { toast } from '../../core/ui.js';
import { BACKGROUND_ON_TEXT, failureToast, rememberFailures, unseenFailures } from './scheduled-model.js';

const ENDPOINT = '/api/scheduled';
const POLL_MS = 60_000;
/** While the server sets background access up after sign-in, look again this often (a few times), instead of waiting for the next poll. */
const SETUP_FOLLOW_MS = 3_000;
const SETUP_FOLLOW_MAX = 20;
const SEEN_KEY = 'astral-mail.scheduled-failures-seen';

const listeners = new Set();
const state = { jobs: [], credential: null, autoSetup: null, timer: 0, followTimer: 0, followed: 0 };

function emit() {
  for (const listener of listeners) listener();
}

/** Whether the server offers scheduled sending (SCHEDULED_SEND_ENABLED). */
export const scheduledSendEnabled = () => getSession()?.scheduledSend === true;

/** How far ahead a send may be scheduled, in hours. */
export const scheduleMaxHours = () => Number(getSession()?.scheduleMaxHours) || 168;

export const scheduledJobs = () => state.jobs;

/** What the server reported about the app password, or null before the first answer. Never contains the password. */
export const scheduleCredential = () => state.credential;

/** What the server reported about automatic app password setup, or null when the server has no mailcow API key. */
export const scheduleAutoSetup = () => state.autoSetup;

/** What the server reported about setting the app password up at sign-in, or null when it does not do that. */
export const scheduleAutomatic = () => state.autoSetup?.automatic ?? null;

/** Jobs that have not been sent yet. */
export const pendingScheduledCount = () => state.jobs.filter((job) => job.status === 'pending' || job.status === 'sending').length;

export function subscribeScheduled(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function seenFailures() {
  try {
    const stored = JSON.parse(globalThis.localStorage?.getItem(`${SEEN_KEY}.${getSession()?.username ?? ''}`) ?? '[]');
    return new Set(Array.isArray(stored) ? stored.filter((id) => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

function saveSeenFailures(ids) {
  try {
    globalThis.localStorage?.setItem(`${SEEN_KEY}.${getSession()?.username ?? ''}`, JSON.stringify(ids));
  } catch {
    // private mode or a full store: the person may then be told about a failure twice, which is harmless
  }
}

/** Marks every failed message as seen, for example while the Scheduled list is on screen. */
export function acknowledgeScheduledFailures() {
  const failed = state.jobs.filter((job) => job.status === 'failed' || job.status === 'attention').map((job) => job.id);
  saveSeenFailures(rememberFailures(seenFailures(), failed, state.jobs.map((job) => job.id)));
}

/** Tells the person once about messages that failed since they last looked, which covers failures while they were away. */
function announceFailures() {
  const seen = seenFailures();
  const fresh = unseenFailures(state.jobs, seen);
  const message = failureToast(fresh);
  if (message === null) return;
  toast(message, 'error');
  saveSeenFailures(rememberFailures(seen, fresh.map((job) => job.id), state.jobs.map((job) => job.id)));
}

/** While the server is still setting background access up after sign-in, asks again soon; the server says once when it is done. */
function followSetup() {
  window.clearTimeout(state.followTimer);
  state.followTimer = 0;
  if (scheduleAutomatic()?.state !== 'setting_up') {
    state.followed = 0;
    return;
  }
  if (state.followed >= SETUP_FOLLOW_MAX) return;
  state.followed += 1;
  state.followTimer = window.setTimeout(() => {
    void refreshScheduled().catch(() => undefined);
  }, SETUP_FOLLOW_MS);
}

/** Reloads the list and the app password status from the server. */
export async function refreshScheduled() {
  const payload = await request(ENDPOINT);
  state.jobs = Array.isArray(payload?.jobs) ? payload.jobs : [];
  state.credential = payload?.credential ?? null;
  state.autoSetup = payload?.autoSetup ?? null;
  emit();
  announceFailures();
  if (scheduleAutomatic()?.justCreated === true) toast(BACKGROUND_ON_TEXT);
  followSetup();
  return state.jobs;
}

/**
 * Stores a scheduled send. `body` comes from compose-schedule.js scheduleRequest().
 * @returns {Promise<object>} the stored job
 */
export async function createScheduled(body) {
  const job = await request(ENDPOINT, { method: 'POST', json: body });
  state.jobs = [...state.jobs.filter((entry) => entry.id !== job.id), job];
  emit();
  return job;
}

/** Cancels a pending job or dismisses a finished one. The draft stays in Drafts. */
export async function removeScheduled(id) {
  await request(`${ENDPOINT}/${encodeURIComponent(id)}`, { method: 'DELETE' });
  state.jobs = state.jobs.filter((entry) => entry.id !== id);
  emit();
}

function setCredential(credential) {
  state.credential = credential;
  emit();
  return credential;
}

/** Checks the app password against the mail server and stores it (encrypted on the server). */
export async function saveScheduleCredential(password) {
  const credential = setCredential(await request(`${ENDPOINT}/credential`, { method: 'POST', json: { password } }));
  // A pasted password can replace one this server created in mailcow, which the server then deletes there.
  await refreshScheduled().catch(() => undefined);
  return credential;
}

/**
 * Has the server create the app password in mailcow and store it (replacing a stored one). Needs the mailbox password, and the
 * verification code when the account uses one; neither is kept. Answers `{status: 'totp_required'}` when the code is needed.
 * The new app password is never sent to the browser.
 */
export async function setUpAppPassword(password, verificationCode) {
  const result = await request(`${ENDPOINT}/app-password`, { method: 'POST', json: { password, ...(verificationCode ? { verificationCode } : {}) } });
  if (result?.status === 'ready') await refreshScheduled();
  return result;
}

/** Turns the automatic setup at sign-in on or off for this account (kept on the server, so it applies on every device). */
export async function setScheduleAutomatic(enabled) {
  await request(`${ENDPOINT}/auto-setup`, { method: 'PUT', json: { enabled } });
  await refreshScheduled();
}

/** Tries again to delete app passwords in mailcow that could not be deleted before. */
export async function retryAppPasswordRemoval() {
  const result = await request(`${ENDPOINT}/app-password/retry`, { method: 'POST' });
  await refreshScheduled();
  return result;
}

/** Logs in again with the stored app password to see whether it still works. */
export async function testScheduleCredential() {
  try {
    return setCredential(await request(`${ENDPOINT}/credential/test`, { method: 'POST' }));
  } catch (error) {
    await refreshScheduled().catch(() => undefined);
    throw error;
  }
}

/** Removes the app password; messages queued with it are cancelled by the server. */
export async function removeScheduleCredential() {
  const result = await request(`${ENDPOINT}/credential`, { method: 'DELETE' });
  await refreshScheduled();
  return result;
}

/** Turns "keep a copy in my inbox" on or off. */
export async function setScheduleCopyToSelf(enabled) {
  return setCredential(await request(`${ENDPOINT}/settings`, { method: 'PUT', json: { copyToSelf: enabled } }));
}

/** Keeps the list current while the mail area is open (every minute, and whenever a job is created or removed here). */
export function startScheduledPolling() {
  stopScheduledPolling();
  if (!scheduledSendEnabled()) return;
  void refreshScheduled().catch(() => undefined);
  state.timer = window.setInterval(() => {
    if (!document.hidden) void refreshScheduled().catch(() => undefined);
  }, POLL_MS);
}

export function stopScheduledPolling() {
  window.clearInterval(state.timer);
  state.timer = 0;
  window.clearTimeout(state.followTimer);
  state.followTimer = 0;
  state.followed = 0;
}
