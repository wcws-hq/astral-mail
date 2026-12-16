/** Changes to a repeat rule made by the custom repeat sheet. Pure; the rule itself is described in ../recurrence.ts. */
import { WEEKDAY_CODES, addMonths, isoDay } from '../dates';
import { defaultRepeat, type RepeatModel } from '../recurrence';

export type RepeatUnit = 'daily' | 'weekly' | 'monthly' | 'yearly';

export const REPEAT_UNITS: readonly { value: RepeatUnit; label: string; noun: string }[] = [
  { value: 'daily', label: 'Days', noun: 'day' },
  { value: 'weekly', label: 'Weeks', noun: 'week' },
  { value: 'monthly', label: 'Months', noun: 'month' },
  { value: 'yearly', label: 'Years', noun: 'year' },
];

export const REPEAT_END_OPTIONS = [
  { value: 'never', label: 'Never' },
  { value: 'count', label: 'After' },
  { value: 'until', label: 'On a date' },
] as const;

export const MONTH_MODE_OPTIONS = [
  { value: 'same', label: 'Same day number' },
  { value: 'byday', label: 'Same weekday' },
] as const;

export const MAX_INTERVAL = 99;
export const MAX_COUNT = 999;
const DAYS_PER_WEEK = 7;
const LAST_OCCURRENCE = '-1';

/** The weekday code (MO, TU ...) of a civil day. */
export function weekdayCode(day: Date): string {
  return WEEKDAY_CODES[day.getUTCDay()] ?? 'MO';
}

/** The rule the custom sheet starts from: the current one when it is a plain rule, else every week on the event's weekday. */
export function startCustom(repeat: RepeatModel, startDay: Date): RepeatModel {
  if (repeat.frequency === 'never' || repeat.frequency === 'custom') {
    return { ...defaultRepeat(), frequency: 'weekly', days: [weekdayCode(startDay)] };
  }
  return setUnit(repeat, repeat.frequency, startDay);
}

/** Which weekday of the month the start falls on: 'the second Tuesday', or 'the last Friday' in the last week. */
export function monthWeekdayChoice(day: Date): { occurrence: string; day: string } {
  const date = day.getUTCDate();
  const daysInMonth = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + 1, 0)).getUTCDate();
  const occurrence = date + DAYS_PER_WEEK > daysInMonth ? LAST_OCCURRENCE : String(Math.ceil(date / DAYS_PER_WEEK));
  return { occurrence, day: weekdayCode(day) };
}

export function setUnit(repeat: RepeatModel, unit: RepeatUnit, startDay: Date): RepeatModel {
  const next: RepeatModel = { ...repeat, frequency: unit };
  if (unit === 'weekly' && next.days.length === 0) next.days = [weekdayCode(startDay)];
  return next;
}

export function setEvery(repeat: RepeatModel, interval: number): RepeatModel {
  return { ...repeat, interval: Math.min(Math.max(Math.round(interval), 1), MAX_INTERVAL) };
}

export function toggleWeekday(repeat: RepeatModel, code: string): RepeatModel {
  const days = repeat.days.includes(code) ? repeat.days.filter((item) => item !== code) : [...repeat.days, code];
  return { ...repeat, days: WEEKDAY_CODES.filter((item) => days.includes(item)) };
}

export function setMonthMode(repeat: RepeatModel, mode: 'same' | 'byday', startDay: Date): RepeatModel {
  if (mode === 'same') return { ...repeat, monthMode: 'same' };
  const choice = monthWeekdayChoice(startDay);
  return { ...repeat, monthMode: 'byday', monthOccurrence: choice.occurrence, monthDay: choice.day };
}

export function setEnd(repeat: RepeatModel, end: RepeatModel['end'], startDay: Date): RepeatModel {
  if (end === 'until' && repeat.until === '') return { ...repeat, end, until: isoDay(addMonths(startDay, 1)) };
  return { ...repeat, end };
}

export function setCount(repeat: RepeatModel, count: number): RepeatModel {
  return { ...repeat, count: Math.min(Math.max(Math.round(count), 1), MAX_COUNT) };
}
