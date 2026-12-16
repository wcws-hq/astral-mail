/**
 * The one list of mail import jobs, shared by the Import page and the sidebar watcher so they never ask the server twice.
 * Anyone who wants fresh data calls watchJobs() with how often; the store polls at the fastest rate asked for, only while a
 * job is active and the page is visible, and stops when nobody watches.
 */
import { request } from '../../core/api.js';
import { isActive } from './job-model.js';

const JOBS_URL = '/api/import/mail/jobs';
const START_URL = '/api/import/mail/start';

let jobs = [];
let loaded = false;
let receivedAt = Date.now();
let timer = 0;
let inFlight = null;
const listeners = new Set();
const watchers = new Map();

export const getJobs = () => jobs;
export const jobsLoaded = () => loaded;
/** When the list last arrived, so a running clock can add the time since then. */
export const getReceivedAt = () => receivedAt;

/** Calls `listener(jobs)` after every change. Returns the function that stops it. */
export function subscribeJobs(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function publish(next) {
  jobs = next;
  loaded = true;
  receivedAt = Date.now();
  for (const listener of [...listeners]) listener(jobs);
  schedule();
}

/** Asks the server for the list. Overlapping calls share one request. */
export function refreshJobs() {
  inFlight ??= request(JOBS_URL)
    .then((answer) => {
      publish(answer.jobs);
      return jobs;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

function interval() {
  return Math.min(...watchers.values());
}

function schedule() {
  window.clearTimeout(timer);
  if (watchers.size === 0 || document.hidden || !jobs.some(isActive)) return;
  timer = window.setTimeout(() => {
    refreshJobs().catch(schedule);
  }, interval());
}

function onVisibility() {
  if (document.hidden) {
    window.clearTimeout(timer);
    return;
  }
  if (loaded) refreshJobs().catch(schedule);
}

/** Starts keeping the list fresh every `ms`. Returns the function that stops it. */
export function watchJobs(ms) {
  const key = Symbol('watcher');
  if (watchers.size === 0) document.addEventListener('visibilitychange', onVisibility);
  watchers.set(key, ms);
  schedule();
  return () => {
    watchers.delete(key);
    if (watchers.size === 0) {
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearTimeout(timer);
    } else {
      schedule();
    }
  };
}

/** Starts an import and puts the new job in the list at once. */
export async function startImport(payload) {
  const { job } = await request(START_URL, { method: 'POST', json: payload });
  publish([job, ...jobs.filter((entry) => entry.id !== job.id)]);
  return job;
}

/** Cancels a waiting or running import. On an ended one the same call only removes the saved connection from mailcow and the entry stays. */
export async function cancelJob(id) {
  const { job } = await request(`${JOBS_URL}/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
  publish(jobs.map((entry) => (entry.id === job.id ? job : entry)));
}

/** Removes a finished, failed or cancelled entry, and the saved connection if mailcow still holds one. */
export async function deleteJob(id) {
  await request(`${JOBS_URL}/${encodeURIComponent(id)}`, { method: 'DELETE' });
  publish(jobs.filter((entry) => entry.id !== id));
}
