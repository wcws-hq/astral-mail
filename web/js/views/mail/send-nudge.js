/**
 * "Send later" suggestion, pure logic. When a message is sent in the person's quiet hours (late evening, early morning or
 * a weekend) the composer offers to schedule it for the next working morning instead. Everything here works on instants
 * (epoch ms) and an IANA time zone, so it is DST safe and has no DOM or settings access; the composer wires it up in
 * send-nudge-prompt.js and the Settings card in settings/sections/send-nudge.js.
 */
import { zonedParts } from '../../core/format.js';
import { addDays, validateSendTime, zonedTimeToEpoch } from './compose-schedule.js';

const MINUTES_PER_HOUR = 60;
const DAY_MS = 86_400_000;
const STEP_MINUTES = 30;
const SUNDAY = 0;
const SATURDAY = 6;
export const MORNING_MINUTE = 8 * MINUTES_PER_HOUR;
const WEEKDAY_LOOKAHEAD = 8;

/** Settings path under settings.AstralMail. */
export const NUDGE_PATH = 'sendNudge';

/** Before 07:00, from 21:00 and on weekends. Times are minutes after midnight in the user's time zone. */
export const DEFAULT_NUDGE = Object.freeze({ enabled: true, quietStart: 21 * MINUTES_PER_HOUR, quietEnd: 7 * MINUTES_PER_HOUR, weekends: true });

/** Half-hour times that can be chosen as the start of quiet hours (17:00 to 23:30) or its end (04:00 to 11:30), in minutes. */
export const START_CHOICES = Object.freeze(Array.from({ length: 14 }, (_, index) => (17 * MINUTES_PER_HOUR) + (index * STEP_MINUTES)));
export const END_CHOICES = Object.freeze(Array.from({ length: 16 }, (_, index) => (4 * MINUTES_PER_HOUR) + (index * STEP_MINUTES)));

/**
 * A complete, valid configuration from whatever is stored (anything may be missing or wrong). Quiet hours run over midnight,
 * from one of START_CHOICES to one of END_CHOICES; a value that is not one of them falls back to its default on its own.
 */
export function normalizeNudge(stored) {
  const raw = typeof stored === 'object' && stored !== null && !Array.isArray(stored) ? stored : {};
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_NUDGE.enabled,
    quietStart: START_CHOICES.includes(raw.quietStart) ? raw.quietStart : DEFAULT_NUDGE.quietStart,
    quietEnd: END_CHOICES.includes(raw.quietEnd) ? raw.quietEnd : DEFAULT_NUDGE.quietEnd,
    weekends: typeof raw.weekends === 'boolean' ? raw.weekends : DEFAULT_NUDGE.weekends,
  };
}

/** "9:00 PM" for a minutes-after-midnight value, in the given language (no time zone is involved). */
export function minuteLabel(minutes, language = 'en') {
  const date = new Date(Date.UTC(2000, 0, 1, Math.floor(minutes / MINUTES_PER_HOUR), minutes % MINUTES_PER_HOUR));
  return new Intl.DateTimeFormat(language, { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' }).format(date);
}

const isWeekend = (weekday) => weekday === SUNDAY || weekday === SATURDAY;

/**
 * Why `now` is outside the person's working time, or null when it is not.
 * @param {number} now epoch ms
 * @param {string} timeZone IANA zone
 * @param {{quietStart: number, quietEnd: number, weekends: boolean}} config normalized settings
 * @returns {'weekend' | 'late' | 'early' | null}
 */
export function quietReason(now, timeZone, config) {
  const parts = zonedParts(new Date(now), timeZone);
  if (config.weekends && isWeekend(parts.weekday)) return 'weekend';
  const minute = parts.hour * MINUTES_PER_HOUR + parts.minute;
  if (minute >= config.quietStart) return 'late';
  if (minute < config.quietEnd) return 'early';
  return null;
}

/** The minute of the day to send at: 08:00, or the end of quiet hours when that is later. */
const morningMinute = (config) => Math.max(MORNING_MINUTE, config.quietEnd);

/**
 * The next working morning after `now`: the first day that is not a quiet weekend whose morning time is still ahead. Early
 * on a weekday that is today; late in the evening, tomorrow; on Friday night or at the weekend, Monday.
 * @returns {number | null} epoch ms
 */
export function nextWorkingMorning(now, timeZone, config) {
  const today = zonedParts(new Date(now), timeZone);
  const minute = morningMinute(config);
  for (let days = 0; days < WEEKDAY_LOOKAHEAD; days += 1) {
    if (config.weekends && isWeekend((today.weekday + days) % 7)) continue;
    const at = zonedTimeToEpoch({ ...addDays(today, days), hour: Math.floor(minute / MINUTES_PER_HOUR), minute: minute % MINUTES_PER_HOUR }, timeZone);
    if (at !== null && at > now) return at;
  }
  return null;
}

/**
 * What to offer when a message is sent at `now`, or null for nothing: the suggestion is off, it is not a quiet time, or the
 * next working morning is further away than scheduled send allows.
 * @param {{now: number, timeZone: string, config: object, maxHours: number}} input `config` as stored; it is normalized here
 * @returns {{reason: 'weekend' | 'late' | 'early', at: number} | null}
 */
export function suggestSendLater({ now, timeZone, config, maxHours }) {
  const settings = normalizeNudge(config);
  if (!settings.enabled) return null;
  const reason = quietReason(now, timeZone, settings);
  if (reason === null) return null;
  const at = nextWorkingMorning(now, timeZone, settings);
  if (at === null || validateSendTime(at, now, maxHours) !== null) return null;
  return { reason, at };
}

const LEADS = { late: 'It is late.', early: 'It is early.', weekend: 'It is the weekend.' };

/** Whole calendar days from the date of `from` to the date of `to`, as seen in a zone. */
function calendarDaysBetween(from, to, timeZone) {
  const a = zonedParts(new Date(from), timeZone);
  const b = zonedParts(new Date(to), timeZone);
  return Math.round((Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / DAY_MS);
}

/**
 * The words of the prompt: "It is late. Send tomorrow at 8:00 AM instead?" and the label of the schedule button.
 * @param {{reason: 'weekend' | 'late' | 'early', at: number}} suggestion
 * @param {{now: number, timeZone: string, language: string, time: (date: Date) => string}} context `time` formats a clock time
 * @returns {{message: string, actionLabel: string}}
 */
export function describeNudge(suggestion, { now, timeZone, language, time }) {
  const days = calendarDaysBetween(now, suggestion.at, timeZone);
  const day = days === 0 ? 'today' : days === 1 ? 'tomorrow' : `on ${new Intl.DateTimeFormat(language, { timeZone, weekday: 'long' }).format(new Date(suggestion.at))}`;
  const clock = time(new Date(suggestion.at));
  return { message: `${LEADS[suggestion.reason]} Send ${day} at ${clock} instead?`, actionLabel: `Schedule for ${clock}` };
}
