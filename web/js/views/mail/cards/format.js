/**
 * Dates and money as text for email cards, all through Intl. Card dates come in four shapes (docs/email-cards.md):
 * an instant with an offset or a Z, a floating wall clock, and a whole day. Instants are shown in the reader's
 * time zone; floating times and whole days are shown exactly as written. Every function takes its locale, zone and
 * "now" as options so it can be tested; the defaults are the reader's.
 */
import { zonedParts } from '../../../core/format.js';
import { getPreferences } from '../../../core/prefs.js';

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const HINT_DAYS = 14;
const DAY_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(Z|[+-]\d\d:\d\d)?$/;
const NO_SECONDS = /^\d{4}-\d\d-\d\dT\d\d:\d\d(?=Z|[+-]|$)/;

/** Intl puts narrow no-break spaces in times; plain spaces wrap and compare better. */
const tidy = (text) => text.replace(/[\u00a0\u202f]/g, ' ');

/** Whether `zone` is an IANA time zone this browser knows. */
export function isTimeZone(zone) {
  if (typeof zone !== 'string' || zone === '') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The reader's time zone: SOGo's setting when it is a real zone, else the browser's. */
export function userTimeZone() {
  let preferred = '';
  try {
    preferred = getPreferences().defaults?.SOGoTimeZone;
  } catch {
    // preferences are not loaded: the browser's zone is the next best thing
  }
  return isTimeZone(preferred) ? preferred : new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** The reader's language as a valid locale tag. */
export function userLocale() {
  try {
    return Intl.getCanonicalLocales(globalThis.navigator?.language)[0] ?? 'en-US';
  } catch {
    return 'en-US';
  }
}

/**
 * Reads one card date. `kind` is 'instant' (has an offset or Z; `ms` is the instant), 'floating' (a wall clock) or
 * 'day' (a whole day). Returns null for anything that is not a real date.
 */
export function parseCardDate(text) {
  const input = typeof text === 'string' ? text : '';
  const full = NO_SECONDS.test(input) ? `${input.slice(0, 16)}:00${input.slice(16)}` : input;
  const match = DAY_ONLY.exec(full) ?? DATE_TIME.exec(full);
  if (!match) return null;
  const [year, month, day, hour = 0, minute = 0, second = 0] = match.slice(1, 7).map((part) => (part === undefined ? undefined : Number(part)));
  const wall = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(wall);
  if (month < 1 || month > 12 || check.getUTCDate() !== day || hour > 23 || minute > 59 || second > 59) return null;
  if (match[4] === undefined) return { kind: 'day', year, month, day, hour: 0, minute: 0, wall };
  if (match[7] === undefined) return { kind: 'floating', year, month, day, hour, minute, wall };
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? null : { kind: 'instant', ms, year, month, day, hour, minute, wall };
}

/** The clock a reader in `timeZone` sees for a parsed date: instants are converted, the other kinds stay as written. */
export function wallOf(parsed, timeZone) {
  if (parsed.kind !== 'instant') return parsed;
  const parts = zonedParts(new Date(parsed.ms), timeZone);
  return { ...parsed, year: parts.year, month: parts.month, day: parts.day, hour: parts.hour, minute: parts.minute, wall: Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) };
}

/** Wall clock milliseconds of "now" for a reader in `timeZone`. */
export function wallNow(now, timeZone) {
  const parts = zonedParts(now, timeZone);
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
}

/** Formats a wall clock (milliseconds read as UTC) with Intl options. */
function formatWallMs(wall, locale, options) {
  return tidy(new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(new Date(wall)));
}

const TIME = { hour: 'numeric', minute: '2-digit' };

/** A wall-clock time in minutes since the epoch (the calendar's own unit) as a time of day, for example "3:00 PM". */
export function formatWallMinutes(minutes, { locale = userLocale() } = {}) {
  return formatWallMs(minutes * MINUTE_MS, locale, TIME);
}

function zoneName(ms, locale, timeZone) {
  try {
    return new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: 'short' }).formatToParts(new Date(ms)).find((part) => part.type === 'timeZoneName')?.value ?? '';
  } catch {
    return '';
  }
}

const sameDay = (a, b) => a.year === b.year && a.month === b.month && a.day === b.day;

function allDayRange(first, last, locale, thisYear) {
  const withYear = (wall) => ({ month: 'short', day: 'numeric', ...(wall.year === thisYear ? {} : { year: 'numeric' }) });
  if (!last || sameDay(first, last)) return formatWallMs(first.wall, locale, { weekday: 'short', ...withYear(first) });
  if (first.year === last.year && first.month === last.month) return `${formatWallMs(first.wall, locale, withYear(first))} to ${formatWallMs(last.wall, locale, { day: 'numeric' })}`;
  const years = first.year === last.year ? withYear : () => ({ month: 'short', day: 'numeric', year: 'numeric' });
  return `${formatWallMs(first.wall, locale, years(first))} to ${formatWallMs(last.wall, locale, years(last))}`;
}

/**
 * The time of a card as one line: "Fri, Nov 20, 3:00 PM to 4:00 PM (CET)", "Fri, Nov 20, 3:00 PM to Sat, Nov 21, 10:00 AM (CET)",
 * "Fri, Nov 20" or "Nov 20 to 22" for whole days. The zone is named only for instants, which were converted.
 * The year appears when it is not the current one.
 * @param {{start?: string, end?: string, allDay?: boolean}} dates
 */
export function formatDateRange({ start, end, allDay = false }, { locale = userLocale(), timeZone = userTimeZone(), now = new Date() } = {}) {
  const parsedStart = parseCardDate(start);
  if (!parsedStart) return '';
  const parsedEnd = end ? parseCardDate(end) : null;
  const first = wallOf(parsedStart, timeZone);
  const last = parsedEnd ? wallOf(parsedEnd, timeZone) : null;
  const thisYear = zonedParts(now, timeZone).year;
  if (allDay || parsedStart.kind === 'day') return allDayRange(first, last, locale, thisYear);
  const dated = { weekday: 'short', month: 'short', day: 'numeric', ...(first.year === thisYear && (!last || last.year === thisYear) ? {} : { year: 'numeric' }) };
  let text = formatWallMs(first.wall, locale, { ...dated, ...TIME });
  if (last && last.wall !== first.wall) {
    text += sameDay(first, last) ? ` to ${formatWallMs(last.wall, locale, TIME)}` : ` to ${formatWallMs(last.wall, locale, { ...dated, ...TIME })}`;
  }
  const zone = parsedStart.kind === 'instant' ? zoneName(parsedStart.ms, locale, timeZone) : '';
  return zone ? `${text} (${zone})` : text;
}

/**
 * "Today", "Tomorrow", "In 3 days", "Yesterday", "3 days ago" by calendar day in the reader's zone, or null when the
 * date is more than two weeks away (a hint is only useful when it is near).
 */
export function relativeHint(date, now = new Date(), { locale = userLocale(), timeZone = userTimeZone() } = {}) {
  const parsed = parseCardDate(date);
  if (!parsed) return null;
  const days = Math.round((Math.floor(wallOf(parsed, timeZone).wall / DAY_MS) * DAY_MS - Math.floor(wallNow(now, timeZone) / DAY_MS) * DAY_MS) / DAY_MS);
  if (Math.abs(days) > HINT_DAYS) return null;
  const text = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(days, 'day');
  return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
}

/** "$24.99". A currency code Intl does not accept is written as plain text ("24.99 ZZZZ"); this never throws. */
export function formatMoney(amount, currency, locale = userLocale()) {
  const value = typeof amount === 'string' && amount.trim() !== '' ? Number(amount) : amount;
  if (typeof value !== 'number' || !Number.isFinite(value)) return '';
  const code = typeof currency === 'string' ? currency.trim().toUpperCase() : '';
  try {
    if (/^[A-Z]{3}$/.test(code)) return tidy(new Intl.NumberFormat(locale, { style: 'currency', currency: code }).format(value));
    const plain = tidy(new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value));
    return code ? `${plain} ${code}` : plain;
  } catch {
    return code ? `${value} ${code}` : String(value);
  }
}

/** "Nov 20, 2026" */
export function formatDate(date, { locale = userLocale(), timeZone = userTimeZone() } = {}) {
  const parsed = parseCardDate(date);
  return parsed ? formatWallMs(wallOf(parsed, timeZone).wall, locale, { month: 'short', day: 'numeric', year: 'numeric' }) : '';
}

/** "Nov 20, 2026, 3:00 PM" (just the date for a whole day). */
export function formatDateTime(date, { locale = userLocale(), timeZone = userTimeZone() } = {}) {
  const parsed = parseCardDate(date);
  if (!parsed) return '';
  if (parsed.kind === 'day') return formatDate(date, { locale, timeZone });
  return formatWallMs(wallOf(parsed, timeZone).wall, locale, { month: 'short', day: 'numeric', year: 'numeric', ...TIME });
}
