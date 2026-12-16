/**
 * Pure logic for snoozing a message: the quick times (in the user's time zone, built on the Schedule send helpers), which
 * messages can be snoozed, the reminder a snooze registers, and how a message is found again in the Snoozed folder.
 * DOM-free.
 */
import { zonedParts } from '../../core/format.js';
import { addDays, zonedTimeToEpoch } from './compose-schedule.js';

/** The folder snoozed messages wait in. It is created on first use. */
export const SNOOZED_FOLDER = 'Snoozed';
/** Farthest a snooze may be set. */
export const MAX_SNOOZE_DAYS = 365;
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const MORNING_HOUR = 8;
/** The first of these that is at least an hour away is "Later today". */
const LATER_TODAY_HOURS = [17, 20];
const SUNDAY = 0;
const MONDAY = 1;
const SATURDAY = 6;
const MIN_LEAD_MS = MINUTE_MS;
const MAX_TEXT = 200;
const NOT_SNOOZABLE_TYPES = new Set(['draft']);

/**
 * "Later today", "Tomorrow morning", "This weekend" (Saturday morning) and "Next week" (Monday morning), in `timeZone`.
 * A choice that would be the same moment as an earlier one, or that does not exist today (the weekend on a weekend),
 * is left out.
 * @param {number} now epoch ms
 * @param {string} timeZone IANA zone
 * @returns {{id: string, label: string, at: number}[]}
 */
export function snoozeChoices(now, timeZone) {
  const today = zonedParts(new Date(now), timeZone);
  const morning = (days) => zonedTimeToEpoch({ ...addDays(today, days), hour: MORNING_HOUR, minute: 0 }, timeZone);
  const choices = [];
  for (const hour of LATER_TODAY_HOURS) {
    const at = zonedTimeToEpoch({ ...today, hour, minute: 0 }, timeZone);
    if (at !== null && at - now >= HOUR_MS) {
      choices.push({ id: 'later', label: 'Later today', at });
      break;
    }
  }
  choices.push({ id: 'tomorrow', label: 'Tomorrow morning', at: morning(1) });
  if (today.weekday !== SATURDAY && today.weekday !== SUNDAY) choices.push({ id: 'weekend', label: 'This weekend', at: morning((SATURDAY - today.weekday + 7) % 7) });
  choices.push({ id: 'nextweek', label: 'Next week', at: morning(((MONDAY - today.weekday + 7) % 7) || 7) });
  const seen = new Set();
  return choices.filter((choice) => {
    if (choice.at === null || seen.has(choice.at)) return false;
    seen.add(choice.at);
    return true;
  });
}

/** An error message when `at` is not a usable snooze time, otherwise null. */
export function validateSnoozeTime(at, now) {
  if (!Number.isFinite(at)) return 'Choose a date and a time.';
  if (at < now + MIN_LEAD_MS) return 'Choose a time at least a minute from now.';
  if (at > now + MAX_SNOOZE_DAYS * DAY_MS) return 'Choose a time within the next year.';
  return null;
}

/** Whether a message in `folder` (a folder node) can be snoozed: the main mailbox only, not a draft, not the Snoozed folder itself. */
export function isSnoozable(folder, snoozedPath = SNOOZED_FOLDER) {
  return folder.accountId === '0' && !NOT_SNOOZABLE_TYPES.has(folder.type) && folder.path.toLowerCase() !== snoozedPath.toLowerCase();
}

const clip = (value) => String(value ?? '').trim().slice(0, MAX_TEXT);

/**
 * The snooze as the server and the settings store keep it (see server/mailbox-jobs.ts snoozeBody): the Message-ID, a
 * shortened subject and sender, where the message returns to and where it waits. Never a body.
 * @param {{subject: string, from: string, folder: string, snoozedPath: string, uid?: number, messageId?: string, flag?: boolean, at: number}} input
 */
export function snoozeRequest({ subject, from, folder, snoozedPath, uid, messageId, flag = false, at }) {
  return {
    kind: 'snooze',
    dueAt: new Date(at).toISOString(),
    subject: clip(subject),
    from: clip(from),
    folder,
    snoozed: { path: snoozedPath, ...(Number.isInteger(uid) && uid > 0 ? { uid } : {}) },
    ...(messageId ? { messageId } : {}),
    flag,
  };
}

/** Uids above `baseline`, newest first: the messages that arrived in a folder since it held `baseline` as its highest uid. */
export function uidsAbove(uids, baseline) {
  return uids.filter((uid) => uid > baseline).sort((a, b) => b - a);
}

/**
 * Which of `candidates` ({uid, messageId, subject}) is the snoozed message: the one with its Message-ID, else (no Message-ID
 * known) the only candidate with the same subject. Null when it cannot be told.
 */
export function matchSnoozed(candidates, { messageId, subject }) {
  const wanted = String(messageId ?? '').toLowerCase();
  if (wanted !== '') return candidates.find((candidate) => String(candidate.messageId ?? '').toLowerCase() === wanted) ?? null;
  const same = candidates.filter((candidate) => candidate.subject === subject);
  return same.length === 1 ? same[0] : null;
}
