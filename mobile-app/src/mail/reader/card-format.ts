/**
 * Dates, money and repeat rules of email cards as text (port of web/js/views/mail/cards/format.js and recurrence.js).
 * Card dates come in four shapes: an instant with an offset or Z, a floating wall clock, and a whole day. Instants are shown
 * in the reader's time zone; floating times and whole days are shown as written. Everything takes its locale, zone and
 * "now" so it can be tested. Hermes has no Intl.ListFormat or Intl.RelativeTimeFormat, so lists and "In 3 days" are worded here.
 */
import { zonedParts } from '../format';

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const HINT_DAYS = 14;
const DAY_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(Z|[+-]\d\d:\d\d)?$/;
const NO_SECONDS = /^\d{4}-\d\d-\d\dT\d\d:\d\d(?=Z|[+-]|$)/;

/** Intl puts narrow no-break spaces in times; plain spaces wrap and compare better. */
const tidy = (text: string): string => text.replace(/[\u00a0\u202f]/g, ' ');

export interface FormatContext {
  locale: string;
  timeZone: string;
  now: Date;
}

export interface ParsedDate {
  kind: 'day' | 'floating' | 'instant';
  /** Milliseconds of the instant; set for kind 'instant'. */
  ms: number | null;
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  /** The wall clock read as UTC milliseconds. */
  wall: number;
}

/** True when the runtime knows `zone` as an IANA time zone. */
export function isTimeZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || zone === '') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** SOGo's time zone when it is a real zone, else the phone's. */
export function readerTimeZone(sogoZone: unknown): string {
  return isTimeZone(sogoZone) ? sogoZone : new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Reads one card date; null for anything that is not a real date. */
export function parseCardDate(text: unknown): ParsedDate | null {
  const input = typeof text === 'string' ? text : '';
  const full = NO_SECONDS.test(input) ? `${input.slice(0, 16)}:00${input.slice(16)}` : input;
  const match = DAY_ONLY.exec(full) ?? DATE_TIME.exec(full);
  if (!match) return null;
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = match
    .slice(1, 7)
    .map((part: string | undefined) => (part === undefined ? undefined : Number(part)));
  const wall = Date.UTC(year, month - 1, day, hour, minute, second);
  if (month < 1 || month > 12 || new Date(wall).getUTCDate() !== day || hour > 23 || minute > 59 || second > 59)
    return null;
  if (match[4] === undefined) return { kind: 'day', ms: null, year, month, day, hour: 0, minute: 0, wall };
  if (match[7] === undefined) return { kind: 'floating', ms: null, year, month, day, hour, minute, wall };
  const ms = Date.parse(full);
  return Number.isNaN(ms) ? null : { kind: 'instant', ms, year, month, day, hour, minute, wall };
}

/** The clock a reader in `timeZone` sees: instants are converted, the other kinds stay as written. */
export function wallOf(parsed: ParsedDate, timeZone: string): ParsedDate {
  if (parsed.kind !== 'instant' || parsed.ms === null) return parsed;
  const parts = zonedParts(new Date(parsed.ms), timeZone);
  return {
    ...parsed,
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
    wall: Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute),
  };
}

/** Wall clock milliseconds of "now" for a reader in `timeZone`. */
export function wallNow(now: Date, timeZone: string): number {
  const parts = zonedParts(now, timeZone);
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
}

function formatWall(wall: number, locale: string, options: Intl.DateTimeFormatOptions): string {
  return tidy(new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(new Date(wall)));
}

const TIME: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };

function zoneName(ms: number, locale: string, timeZone: string): string {
  try {
    return (
      new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: 'short' })
        .formatToParts(new Date(ms))
        .find((part) => part.type === 'timeZoneName')?.value ?? ''
    );
  } catch {
    return '';
  }
}

const sameDay = (a: ParsedDate, b: ParsedDate): boolean => a.year === b.year && a.month === b.month && a.day === b.day;

function allDayRange(first: ParsedDate, last: ParsedDate | null, locale: string, thisYear: number): string {
  const withYear = (date: ParsedDate): Intl.DateTimeFormatOptions => ({
    month: 'short',
    day: 'numeric',
    ...(date.year === thisYear ? {} : { year: 'numeric' }),
  });
  if (!last || sameDay(first, last)) return formatWall(first.wall, locale, { weekday: 'short', ...withYear(first) });
  if (first.year === last.year && first.month === last.month)
    return `${formatWall(first.wall, locale, withYear(first))} to ${formatWall(last.wall, locale, { day: 'numeric' })}`;
  const years = (date: ParsedDate): Intl.DateTimeFormatOptions =>
    first.year === last.year ? withYear(date) : { month: 'short', day: 'numeric', year: 'numeric' };
  return `${formatWall(first.wall, locale, years(first))} to ${formatWall(last.wall, locale, years(last))}`;
}

/**
 * The time of a card as one line: "Fri, Nov 20, 3:00 PM to 4:00 PM (CET)", "Fri, Nov 20" or "Nov 20 to 22" for whole days.
 * The zone is named only for instants, which were converted. The year appears when it is not the current one.
 */
export function formatDateRange(
  dates: { start?: string | undefined; end?: string | undefined; allDay?: boolean },
  context: FormatContext,
): string {
  const { locale, timeZone, now } = context;
  const parsedStart = parseCardDate(dates.start);
  if (!parsedStart) return '';
  const parsedEnd = dates.end ? parseCardDate(dates.end) : null;
  const first = wallOf(parsedStart, timeZone);
  const last = parsedEnd ? wallOf(parsedEnd, timeZone) : null;
  const thisYear = zonedParts(now, timeZone).year;
  if (dates.allDay === true || parsedStart.kind === 'day') return allDayRange(first, last, locale, thisYear);
  const dated: Intl.DateTimeFormatOptions = {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(first.year === thisYear && (!last || last.year === thisYear) ? {} : { year: 'numeric' }),
  };
  let text = formatWall(first.wall, locale, { ...dated, ...TIME });
  if (last && last.wall !== first.wall) {
    text += sameDay(first, last)
      ? ` to ${formatWall(last.wall, locale, TIME)}`
      : ` to ${formatWall(last.wall, locale, { ...dated, ...TIME })}`;
  }
  const zone =
    parsedStart.kind === 'instant' && parsedStart.ms !== null ? zoneName(parsedStart.ms, locale, timeZone) : '';
  return zone ? `${text} (${zone})` : text;
}

/** "Today", "Tomorrow", "In 3 days", "Yesterday", "3 days ago" by calendar day, or null when the date is more than two weeks away. */
export function relativeHint(date: string, context: FormatContext): string | null {
  const parsed = parseCardDate(date);
  if (!parsed) return null;
  const { timeZone, now } = context;
  const days = Math.round(
    (Math.floor(wallOf(parsed, timeZone).wall / DAY_MS) * DAY_MS -
      Math.floor(wallNow(now, timeZone) / DAY_MS) * DAY_MS) /
      DAY_MS,
  );
  if (Math.abs(days) > HINT_DAYS) return null;
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days === -1) return 'Yesterday';
  return days > 0 ? `In ${days} days` : `${-days} days ago`;
}

/** "$24.99". A currency code Intl does not accept is written as plain text ("24.99 ZZZZ"); this never throws. */
export function formatMoney(amount: unknown, currency: unknown, locale: string): string {
  const value = typeof amount === 'string' && amount.trim() !== '' ? Number(amount) : amount;
  if (typeof value !== 'number' || !Number.isFinite(value)) return '';
  const code = typeof currency === 'string' ? currency.trim().toUpperCase() : '';
  try {
    if (/^[A-Z]{3}$/.test(code))
      return tidy(new Intl.NumberFormat(locale, { style: 'currency', currency: code }).format(value));
    const plain = tidy(new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value));
    return code ? `${plain} ${code}` : plain;
  } catch {
    return code ? `${value} ${code}` : String(value);
  }
}

/** "Nov 20, 2026" */
export function formatDate(date: string, context: Pick<FormatContext, 'locale' | 'timeZone'>): string {
  const parsed = parseCardDate(date);
  return parsed
    ? formatWall(wallOf(parsed, context.timeZone).wall, context.locale, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
    : '';
}

/** "Nov 20, 2026, 3:00 PM" (just the date for a whole day). */
export function formatDateTime(date: string, context: Pick<FormatContext, 'locale' | 'timeZone'>): string {
  const parsed = parseCardDate(date);
  if (!parsed) return '';
  if (parsed.kind === 'day') return formatDate(date, context);
  return formatWall(wallOf(parsed, context.timeZone).wall, context.locale, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    ...TIME,
  });
}

/** A time of day from minutes since the epoch, wall clock (the calendar's own unit), "3:00 PM". */
export const formatWallMinutes = (minutes: number, locale: string): string =>
  formatWall(minutes * MINUTE_MS, locale, TIME);

// ---- repeat rules ----

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const WORK_WEEK = ['MO', 'TU', 'WE', 'TH', 'FR'];
const ORDINALS = new Map([
  [1, 'first'],
  [2, 'second'],
  [3, 'third'],
  [4, 'fourth'],
  [5, 'fifth'],
  [-1, 'last'],
]);
const UNITS: Record<string, readonly [string, string]> = {
  DAILY: ['day', 'days'],
  WEEKLY: ['week', 'weeks'],
  MONTHLY: ['month', 'months'],
  YEARLY: ['year', 'years'],
};
const FREQUENCY_WORDS: Record<string, string> = {
  SECONDLY: 'every second',
  MINUTELY: 'every minute',
  HOURLY: 'hourly',
  DAILY: 'daily',
  WEEKLY: 'weekly',
  MONTHLY: 'monthly',
  YEARLY: 'yearly',
};
const BYDAY = /^([+-]?\d{0,2})(SU|MO|TU|WE|TH|FR|SA)$/;

/** The repeat rule the server sends, parsed from the RRULE. */
export interface RecurrenceRule {
  freq?: unknown;
  interval?: unknown;
  byDay?: unknown;
  byMonthDay?: unknown;
  byMonth?: unknown;
  count?: unknown;
  until?: unknown;
  complex?: unknown;
}

const numbers = (value: unknown): number[] =>
  Array.isArray(value) ? (value as unknown[]).filter((entry): entry is number => Number.isInteger(entry)) : [];

function weekdayName(code: string, locale: string): string {
  // 2024-01-07 is a Sunday.
  return new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(
    new Date(Date.UTC(2024, 0, 7 + WEEKDAYS.indexOf(code))),
  );
}

const monthName = (month: number, locale: string): string =>
  new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, month - 1, 1)));

/** "Monday, Tuesday and Friday". */
export function joinWords(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

function weekdayRules(byDay: unknown): { ordinal: number; code: string }[] | null {
  const rules: { ordinal: number; code: string }[] = [];
  for (const value of Array.isArray(byDay) ? (byDay as unknown[]) : []) {
    const match = BYDAY.exec(typeof value === 'string' ? value.toUpperCase() : '');
    if (!match) return null;
    const ordinal = match[1] === '' ? 0 : Number(match[1]);
    if (Number.isNaN(ordinal)) return null;
    rules.push({ ordinal, code: match[2] ?? '' });
  }
  return rules;
}

function ending(rule: RecurrenceRule, locale: string): string {
  if (typeof rule.count === 'number' && Number.isInteger(rule.count) && rule.count > 0)
    return rule.count === 1 ? ', once' : `, ${rule.count} times`;
  const until =
    typeof rule.until === 'string' && parseCardDate(rule.until)
      ? formatDate(rule.until, { locale, timeZone: 'UTC' })
      : '';
  return until ? `, until ${until}` : '';
}

function every(interval: number, freq: string): string {
  const [one, many] = UNITS[freq] ?? ['', ''];
  return interval === 1 ? `Every ${one}` : `Every ${interval} ${many}`;
}

function describeBase(rule: RecurrenceRule, locale: string, startDate: string | undefined): string | null {
  const freq = typeof rule.freq === 'string' ? rule.freq.toUpperCase() : '';
  if (!(freq in UNITS)) return null;
  const interval =
    typeof rule.interval === 'number' && Number.isInteger(rule.interval) && rule.interval > 0 ? rule.interval : 1;
  const days = weekdayRules(rule.byDay);
  const monthDays = numbers(rule.byMonthDay);
  const months = numbers(rule.byMonth).filter((month) => month >= 1 && month <= 12);
  const start = startDate ? parseCardDate(startDate) : null;
  const plain = days?.every((entry) => entry.ordinal === 0) ? days.map((entry) => entry.code) : null;
  const weekdaySet = new Set(plain ?? []);

  if (freq === 'DAILY' || freq === 'WEEKLY') {
    if (!days || monthDays.length > 0 || months.length > 0 || (days.length > 0 && !plain)) return null;
    if (interval === 1 && plain?.length === 7) return 'Every day';
    if (interval === 1 && plain?.length === 5 && WORK_WEEK.every((code) => weekdaySet.has(code))) return 'Weekdays';
    if (freq === 'DAILY') return plain && plain.length > 0 ? null : every(interval, freq);
    if (plain && plain.length > 0) {
      const ordered = WEEKDAYS.filter((code) => weekdaySet.has(code));
      return `${every(interval, freq)} on ${joinWords(ordered.map((code) => weekdayName(code, locale)))}`;
    }
    return start
      ? `${every(interval, freq)} on ${weekdayName(WEEKDAYS[new Date(start.wall).getUTCDay()] ?? 'SU', locale)}`
      : every(interval, freq);
  }
  if (freq === 'MONTHLY') {
    if (months.length > 0 || !days) return null;
    const only = days[0];
    if (days.length === 1 && only && only.ordinal !== 0 && monthDays.length === 0) {
      const ordinal = ORDINALS.get(only.ordinal);
      return ordinal ? `${every(interval, freq)} on the ${ordinal} ${weekdayName(only.code, locale)}` : null;
    }
    if (days.length > 0) return null;
    if (monthDays.length > 0) {
      const named = monthDays.map((day) => (day < 0 ? 'the last day' : `day ${day}`));
      return `${every(interval, freq)} on ${joinWords(named)}`;
    }
    return start ? `${every(interval, freq)} on day ${start.day}` : every(interval, freq);
  }
  if (!days || days.length > 0 || monthDays.length > 1 || months.length > 1) return null;
  const month = months[0] ?? start?.month;
  const day = monthDays[0] ?? start?.day;
  if (month === undefined || day === undefined || day < 1) return every(interval, freq);
  return `${every(interval, freq)} on ${monthName(month, locale)} ${day}`;
}

/** A repeat rule in plain words, for example "Every 2 weeks on Monday and Wednesday". Rules it does not understand become "Repeats weekly". */
export function describeRecurrence(rule: unknown, locale: string, startDate?: string): string {
  try {
    if (rule === null || typeof rule !== 'object') return 'Repeats';
    const parsed = rule as RecurrenceRule;
    const base = parsed.complex === true ? null : describeBase(parsed, locale, startDate);
    if (base === null) {
      const word = typeof parsed.freq === 'string' ? FREQUENCY_WORDS[parsed.freq.toUpperCase()] : undefined;
      return word ? `Repeats ${word}` : 'Repeats';
    }
    return base + ending(parsed, locale);
  } catch {
    return 'Repeats';
  }
}
