/**
 * The scan behind "Shared by me". SOGo has no call that lists everything the user shares, so each folder is asked in
 * turn: its acls list, then the rights of each person in it (UIxAclEditor acls, UIxUserRightsEditor userRights). The scan
 * is sequential, pauses between requests, stops when a request budget is spent or many requests fail in a row, and can be
 * cancelled. It never runs on its own. DOM-free: the requests are passed in as `loaders`.
 */
import { normalizeAclUsers } from '../../dav/acl-model.js';
import { buildRecord } from './sharing.js';

/** One folder costs one acls request plus one rights request per entry (Any Authenticated User counts, it is always listed). */
export const SCAN_LIMITS = { maxRequests: 400, pauseMs: 60, maxFailuresInRow: 4 };

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function describeFailure(error) {
  return error instanceof Error && error.message ? error.message : 'The request failed.';
}

function skipped(target) {
  return { ...target, state: 'skipped', error: '', entries: [] };
}

/**
 * Asks about one folder. Returns a record whose state is ok, error (the acls request failed) or skipped (cancelled or out of budget).
 * Individual rights that could not be read stay in the record with their error.
 */
async function scanTarget(target, loaders, budget) {
  const spend = async () => {
    if (budget.signal?.aborted || budget.used >= budget.max) return false;
    if (budget.used > 0) await budget.sleep(budget.pauseMs);
    if (budget.signal?.aborted) return false;
    budget.used += 1;
    return true;
  };
  if (!(await spend())) return skipped(target);
  let users;
  try {
    users = normalizeAclUsers(await loaders.acls(target));
  } catch (error) {
    return { ...target, state: 'error', error: describeFailure(error), entries: [] };
  }
  const fetched = new Map();
  for (const user of users) {
    if (user.inactive) continue;
    if (!(await spend())) {
      if (budget.signal?.aborted) return skipped(target);
      fetched.set(user.uid, { error: 'Not checked: the request limit for one scan was reached.' });
      continue;
    }
    try {
      fetched.set(user.uid, { rights: await loaders.rights(target, user.uid) });
    } catch (error) {
      fetched.set(user.uid, { error: describeFailure(error) });
    }
  }
  return buildRecord(target, users, fetched);
}

/**
 * @param {{
 *   targets: {key: string, kind: 'mail' | 'calendar' | 'contact', name: string}[],
 *   loaders: {acls: (target: object) => Promise<unknown>, rights: (target: object, uid: string) => Promise<unknown>},
 *   onProgress?: (progress: {done: number, total: number, requests: number, name: string}) => void,
 *   signal?: AbortSignal,
 *   limits?: typeof SCAN_LIMITS,
 *   sleep?: (ms: number) => Promise<void>,
 * }} options
 * @returns {Promise<{records: object[], stopped: '' | 'cancelled' | 'limit' | 'errors', requests: number}>}
 */
export async function runScan({ targets, loaders, onProgress = () => undefined, signal, limits = SCAN_LIMITS, sleep = delay }) {
  const budget = { used: 0, max: limits.maxRequests, pauseMs: limits.pauseMs, sleep, signal };
  const records = [];
  let failuresInRow = 0;
  let stopped = '';
  for (const [index, target] of targets.entries()) {
    if (stopped !== '') {
      records.push(skipped(target));
      continue;
    }
    onProgress({ done: index, total: targets.length, requests: budget.used, name: target.name });
    const record = await scanTarget(target, loaders, budget);
    records.push(record);
    if (record.state === 'error') failuresInRow += 1;
    else if (record.state === 'ok') failuresInRow = 0;
    const more = index < targets.length - 1;
    if (signal?.aborted) stopped = 'cancelled';
    else if (record.state === 'skipped' || (budget.used >= budget.max && more)) stopped = 'limit';
    else if (failuresInRow >= limits.maxFailuresInRow) stopped = 'errors';
  }
  onProgress({ done: records.filter((record) => record.state !== 'skipped').length, total: targets.length, requests: budget.used, name: '' });
  return { records, stopped, requests: budget.used };
}
