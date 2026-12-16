/** Pure scheduling for reminders: which alarms are due, and how long to wait for the next one. */

/** Snooze choices in minutes. SOGo's reminder toast offers a similar list; the exact values are not in the source we could read. */
export const SNOOZE_MINUTES = [5, 10, 15, 30, 60];
/** setTimeout cannot wait longer than 2^31 - 1 ms. */
const MAX_TIMER_MS = 2_147_483_647;
const MS_PER_SECOND = 1000;
/** How often the list of alarms is fetched again, to pick up changes made elsewhere. */
export const RECHECK_MS = 5 * 60 * 1000;

/**
 * Splits alarms into those due now and the next one to wait for.
 * @param {Array<{at: number}>} alarms sorted by time, `at` in epoch seconds
 * @param {number} nowSeconds
 */
export function splitDue(alarms, nowSeconds) {
  const due = alarms.filter((alarm) => alarm.at <= nowSeconds);
  const next = alarms.find((alarm) => alarm.at > nowSeconds) ?? null;
  return { due, next };
}

/** Milliseconds to wait for an alarm, at least 0 and at most what a timer allows. */
export function waitMs(alarm, nowSeconds) {
  return Math.min(Math.max((alarm.at - nowSeconds) * MS_PER_SECOND, 0), MAX_TIMER_MS);
}
