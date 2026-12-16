/**
 * Date helpers for the calendar. A "civil date" is a Date at UTC midnight that stands for a calendar
 * day without a time zone, so day arithmetic never shifts with daylight saving time. Times of day are
 * handled as "wall minutes": minutes since 1970-01-01 on the clock of the user's SOGo time zone.
 */
import { zonedParts } from '../../core/format.js';

export const MINUTES_PER_DAY = 1440;
const WEEK_LENGTH = 7;
export const WEEKDAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const MS_PER_DAY = 86_400_000;
const MS_PER_MINUTE = 60_000;
const SECONDS_TO_MS = 1000;
const FOUR_DAY_WEEK_LIMIT = 4;

function pad2(value) {
  return String(value).padStart(2, '0');
}

function pad4(value) {
  return String(value).padStart(4, '0');
}

/**
 * Builds a civil date. Month is 1 to 12. The year is taken as written: Date.UTC would turn the years 0 to 99 into
 * 1900 to 1999, and a date field reports exactly such years while a year is being typed ("0002", "0020", "0202", "2026").
 */
export function civil(year, month, day) {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date;
}

/** "20261113" from a civil date, the format SOGo uses for sd, ed and day parameters. */
export function dayKey(date) {
  return `${pad4(date.getUTCFullYear())}${pad2(date.getUTCMonth() + 1)}${pad2(date.getUTCDate())}`;
}

/** "2026-11-13" from a civil date, the format SOGo uses in save payloads. */
export function isoDay(date) {
  return `${pad4(date.getUTCFullYear())}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

/** Parses "20261113" or "2026-11-13" (also the date part of "2026-11-13T10:00+00:00"). Returns null when invalid. */
export function parseDay(text) {
  const match = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(String(text ?? ''));
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = civil(year, month, day);
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date : null;
}

export function addDays(date, days) {
  return new Date(date.getTime() + days * MS_PER_DAY);
}

export function addMonths(date, months) {
  const target = civil(date.getUTCFullYear(), date.getUTCMonth() + 1 + months, 1);
  const lastDay = daysInMonth(target.getUTCFullYear(), target.getUTCMonth() + 1);
  return civil(target.getUTCFullYear(), target.getUTCMonth() + 1, Math.min(date.getUTCDate(), lastDay));
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Whole days from a to b (positive when b is later). */
export function diffDays(a, b) {
  return Math.round((b.getTime() - a.getTime()) / MS_PER_DAY);
}

export function sameDay(a, b) {
  return a.getTime() === b.getTime();
}

/** Today's civil date as seen in a time zone. */
export function todayIn(timeZone, now = new Date()) {
  const parts = zonedParts(now, timeZone);
  return civil(parts.year, parts.month, parts.day);
}

/** First day of the week containing the date; firstDayOfWeek is 0 (Sunday) to 6. */
export function beginOfWeek(date, firstDayOfWeek) {
  const offset = (date.getUTCDay() - firstDayOfWeek + WEEK_LENGTH) % WEEK_LENGTH;
  return addDays(date, -offset);
}

/** The seven days of the week containing the date. */
export function weekDays(date, firstDayOfWeek) {
  const start = beginOfWeek(date, firstDayOfWeek);
  return Array.from({ length: WEEK_LENGTH }, (_, index) => addDays(start, index));
}

/**
 * Weeks to draw for a month: every week that touches the month, as arrays of seven civil dates.
 * @returns {Date[][]}
 */
export function monthGrid(date, firstDayOfWeek) {
  const first = civil(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  const last = civil(date.getUTCFullYear(), date.getUTCMonth() + 1, daysInMonth(date.getUTCFullYear(), date.getUTCMonth() + 1));
  const start = beginOfWeek(first, firstDayOfWeek);
  const end = addDays(beginOfWeek(last, firstDayOfWeek), WEEK_LENGTH - 1);
  const total = diffDays(start, end) + 1;
  return Array.from({ length: total / WEEK_LENGTH }, (_, week) =>
    Array.from({ length: WEEK_LENGTH }, (_, day) => addDays(start, week * WEEK_LENGTH + day)),
  );
}

/**
 * Weekday numbers (0 = Sunday) to display, in display order. SOGo's "calendar weekdays" preference
 * hides the other days (SOGoCalendarWeekdays, a list of SU..SA codes); an empty list shows all seven.
 */
export function visibleWeekdays(codes, firstDayOfWeek) {
  const enabled = new Set((codes ?? []).map((code) => WEEKDAY_CODES.indexOf(code)).filter((index) => index >= 0));
  const ordered = Array.from({ length: WEEK_LENGTH }, (_, index) => (firstDayOfWeek + index) % WEEK_LENGTH);
  return enabled.size === 0 ? ordered : ordered.filter((weekday) => enabled.has(weekday));
}

/** First day of the first week of the year (SOGo's SOGoFirstWeekOfYear rules: January1, First4DayWeek, FirstFullWeek). */
function firstWeekOfYear(date, { firstDayOfWeek, firstWeekOfYear: rule }) {
  const januaryFirst = civil(date.getUTCFullYear(), 1, 1);
  const dayOfWeek = (januaryFirst.getUTCDay() - firstDayOfWeek + WEEK_LENGTH) % WEEK_LENGTH;
  if (rule === 'First4DayWeek') {
    return dayOfWeek < FOUR_DAY_WEEK_LIMIT
      ? beginOfWeek(januaryFirst, firstDayOfWeek)
      : beginOfWeek(addDays(januaryFirst, WEEK_LENGTH), firstDayOfWeek);
  }
  if (rule === 'FirstFullWeek') {
    return dayOfWeek === 0 ? beginOfWeek(januaryFirst, firstDayOfWeek) : beginOfWeek(addDays(januaryFirst, WEEK_LENGTH), firstDayOfWeek);
  }
  return beginOfWeek(januaryFirst, firstDayOfWeek);
}

/**
 * Week number of the week that starts on `weekStart`. Ported from SOGo's Date.getWeek in
 * js/Common/utils.js (see also [SOGoUser weekNumberForDate:]).
 * @param {Date} weekStart civil date of the first day of the week
 * @param {{firstDayOfWeek: number, firstWeekOfYear: string}} rules
 */
export function weekNumber(weekStart, rules) {
  const probe = addDays(weekStart, WEEK_LENGTH - 1);
  const firstWeek = firstWeekOfYear(probe, rules);
  if (firstWeek.getTime() < probe.getTime()) {
    return 1 + Math.floor((probe.getTime() - firstWeek.getTime()) / (MS_PER_DAY * WEEK_LENGTH));
  }
  const previous = addDays(probe, -WEEK_LENGTH);
  const previousFirst = firstWeekOfYear(previous, rules);
  return 2 + Math.floor((previous.getTime() - previousFirst.getTime()) / (MS_PER_DAY * WEEK_LENGTH));
}

/** Minutes since the epoch on the wall clock of a time zone, for an epoch given in seconds. */
export function wallMinutes(epochSeconds, timeZone) {
  const parts = zonedParts(new Date(epochSeconds * SECONDS_TO_MS), timeZone);
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) / MS_PER_MINUTE;
}

/** Wall minutes at the start of a civil date. */
export function dayStartMinutes(date) {
  return date.getTime() / MS_PER_MINUTE;
}

/** Civil date of the day a wall-minute value falls on. */
export function dayOfWall(wall) {
  return new Date(Math.floor(wall / MINUTES_PER_DAY) * MS_PER_DAY);
}

/** Minutes after midnight for a wall-minute value. */
export function minuteOfDay(wall) {
  return ((wall % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
}

/** Wall minutes for a civil date plus an "HH:MM" time. */
export function wallFromParts(date, time) {
  const [hour, minute] = parseTime(time) ?? [0, 0];
  return dayStartMinutes(date) + hour * 60 + minute;
}

/** Parses "9:30" or "09:30" into [hour, minute]; null when invalid. */
export function parseTime(text) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(text ?? '').trim());
  if (!match) return null;
  const [hour, minute] = [Number(match[1]), Number(match[2])];
  return hour < 24 && minute < 60 ? [hour, minute] : null;
}

function formatClock(minutes) {
  const total = ((Math.round(minutes) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  return `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`;
}

/**
 * Parses SOGo's ISO 8601 strings such as "2026-11-13T10:00+00:00". The time is already in the user's
 * time zone, so the offset is ignored. Date-only strings give a time of 00:00.
 * @returns {{date: Date, time: string}|null}
 */
export function parseViewDate(text) {
  const date = parseDay(text);
  if (!date) return null;
  const time = /T(\d{2}:\d{2})/.exec(String(text));
  return { date, time: time ? time[1] : '00:00' };
}

/** Converts wall minutes back to {date, time}. */
export function partsFromWall(wall) {
  return { date: dayOfWall(wall), time: formatClock(minuteOfDay(wall)) };
}
