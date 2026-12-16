/**
 * Time handling of calendar sync. The server side speaks wall clock strings in the person's SOGo time zone
 * ('YYYY-MM-DDTHH:mm' for timed events, 'YYYY-MM-DD' for all-day events with the LAST day inclusive). The phone stores
 * instants (timed events) or, for all-day events, a convention that differs by operating system. Everything here is
 * pure, so it is tested for several zones and for both conventions without a phone.
 */
import { addDays, isoDay, parseDay, todayIn } from '@/calendar/dates';
import { zonedTimeToEpoch } from '@/mail/compose-schedule';
import { zonedParts } from '@/mail/format';

export type Platform = 'ios' | 'android';

/** Days before today the sync reaches back, and days ahead it reaches. */
const WINDOW_PAST_DAYS = 30;
const WINDOW_FUTURE_DAYS = 365;

const MS_PER_SECOND = 1000;
const WALL = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/;

/** The days the sync covers, as civil dates (inclusive) and as the instants they start and end at in the SOGo zone. */
export interface SyncWindow {
  first: Date;
  last: Date;
  from: Date;
  /** The start of the day after `last`. */
  to: Date;
}

interface Wall {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

/** Reads 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:mm'. A date without a time is midnight. Null when it is not a real date or time. */
function parseWall(text: string): Wall | null {
  const match = WALL.exec(text);
  if (!match) return null;
  const [, y = '', mo = '', d = '', h = '0', mi = '0'] = match;
  if (parseDay(`${y}-${mo}-${d}`) === null) return null;
  const [year, month, day, hour, minute] = [y, mo, d, h, mi].map(Number) as [number, number, number, number, number];
  if (hour > 23 || minute > 59) return null;
  return { year, month, day, hour, minute };
}

/**
 * The instant of a wall clock time in a zone, in epoch milliseconds. A time that does not exist because the clocks jump
 * forward lands on the same clock reading after the jump (02:30 becomes 03:30), a time that happens twice is the
 * first one. Throws for text that is not a wall time: callers hand in what the server or the phone produced.
 */
export function wallToEpoch(text: string, timeZone: string): number {
  const wall = parseWall(text);
  if (wall === null) throw new Error(`"${text}" is not a date and time.`);
  const exact = zonedTimeToEpoch(wall, timeZone);
  if (exact !== null) return exact;
  const shifted = zonedTimeToEpoch({ ...wall, hour: wall.hour + 1 }, timeZone);
  if (shifted === null) throw new Error(`"${text}" does not exist in ${timeZone}.`);
  return shifted;
}

const pad = (value: number, width = 2): string => String(value).padStart(width, '0');

/** 'YYYY-MM-DDTHH:mm' on the clock of a zone. Seconds are dropped. */
export function epochToWall(epoch: number, timeZone: string): string {
  const parts = zonedParts(new Date(epoch), timeZone);
  return `${pad(parts.year, 4)}-${pad(parts.month)}-${pad(parts.day)}T${pad(parts.hour)}:${pad(parts.minute)}`;
}

/** 'YYYY-MM-DD' of the day an instant falls on in a zone. */
export function epochToDay(epoch: number, timeZone: string): string {
  return epochToWall(epoch, timeZone).slice(0, 10);
}

/** The weekday (0 = Sunday) of a 'YYYY-MM-DD' or wall string. */
export function weekdayOf(text: string): number {
  const day = parseDay(text);
  if (day === null) throw new Error(`"${text}" is not a date.`);
  return day.getUTCDay();
}

/** The day `delta` days after a 'YYYY-MM-DD' day. */
export function shiftDay(day: string, delta: number): string {
  const parsed = parseDay(day);
  if (parsed === null) throw new Error(`"${day}" is not a date.`);
  return isoDay(addDays(parsed, delta));
}

export function syncWindow(now: Date, timeZone: string): SyncWindow {
  const today = todayIn(timeZone, now);
  const first = addDays(today, -WINDOW_PAST_DAYS);
  const last = addDays(today, WINDOW_FUTURE_DAYS);
  return {
    first,
    last,
    from: new Date(wallToEpoch(isoDay(first), timeZone)),
    to: new Date(wallToEpoch(isoDay(addDays(last, 1)), timeZone)),
  };
}

/** Where a native event stands: its times and the zone they were written in (null: the phone's own, floating). */
interface NativeSpan {
  start: Date;
  end: Date;
  timeZone: string | null;
}

/** A timed event is stored as the instants and carries the SOGo zone, so the phone shows it right when travelling. */
export function timedToNative(start: string, end: string, timeZone: string): NativeSpan {
  return { start: new Date(wallToEpoch(start, timeZone)), end: new Date(wallToEpoch(end, timeZone)), timeZone };
}

export function timedFromNative(start: Date, end: Date, timeZone: string): { start: string; end: string } {
  return { start: epochToWall(start.getTime(), timeZone), end: epochToWall(end.getTime(), timeZone) };
}

/**
 * All-day events, which the two systems store differently.
 *
 * iOS (EventKit): a floating event, no zone, from midnight of the first day on the phone's clock to the last second of
 * the last day (23:59:59), the way the Calendar app itself stores them.
 * Android: UTC midnight of the first day to UTC midnight of the day after the last (an exclusive end) in the zone
 * 'UTC', as the calendar provider requires for all-day events.
 */
export function allDayToNative(start: string, end: string, platform: Platform, deviceZone: string): NativeSpan {
  if (platform === 'android') {
    return {
      start: new Date(Date.UTC(...utcFields(start))),
      end: new Date(Date.UTC(...utcFields(shiftDay(end, 1)))),
      timeZone: 'UTC',
    };
  }
  return {
    start: new Date(wallToEpoch(start, deviceZone)),
    end: new Date(wallToEpoch(shiftDay(end, 1), deviceZone) - MS_PER_SECOND),
    timeZone: null,
  };
}

function utcFields(day: string): [number, number, number] {
  const parsed = parseDay(day);
  if (parsed === null) throw new Error(`"${day}" is not a date.`);
  return [parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()];
}

/**
 * Reads an all-day event back to whole days, whichever way the phone ended it: on the last second of the last day, on
 * midnight of the day after (an exclusive end) or on midnight of the last day itself. The end never lies before the start.
 */
export function allDayFromNative(
  start: Date,
  end: Date,
  platform: Platform,
  deviceZone: string,
): { start: string; end: string } {
  const zone = platform === 'android' ? 'UTC' : deviceZone;
  const first = epochToDay(start.getTime(), zone);
  const exclusiveEnd = end.getTime() > start.getTime() && epochToWall(end.getTime(), zone).endsWith('T00:00');
  const last = exclusiveEnd ? shiftDay(epochToDay(end.getTime(), zone), -1) : epochToDay(end.getTime(), zone);
  return { start: first, end: last < first ? first : last };
}
