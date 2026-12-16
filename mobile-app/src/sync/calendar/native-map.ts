/**
 * Mapping between the phone's events (store.ts types) and the canonical event. Pure; the zone and platform conventions
 * it needs come in as a context.
 */
import { WEEKDAY_CODES } from '@/calendar/dates';
import { stableStringify } from '../core/canon';
import type { CanonEvent, CanonRepeat } from './canon';
import type { StoreAlarm, StoreEvent, StoreEventData, StoreEventPatch, StoreRecurrence } from './store';
import {
  allDayFromNative,
  allDayToNative,
  epochToDay,
  timedFromNative,
  timedToNative,
  wallToEpoch,
  weekdayOf,
  type Platform,
} from './time';

export interface MapContext {
  /** The SOGo time zone. */
  zone: string;
  platform: Platform;
  /** The phone's own time zone, which all-day events on iOS follow. */
  deviceZone: string;
}

const isBeforeStart = (alarm: StoreAlarm): boolean => alarm.offset !== null && alarm.offset <= 0;

/** Minutes before the start of the first alarm that is a plain offset before the start, else null. */
export function alarmMinutesOfStore(alarms: readonly StoreAlarm[]): number | null {
  const first = alarms.find(isBeforeStart);
  return first?.offset === undefined || first.offset === null ? null : Math.abs(Math.round(first.offset));
}

/**
 * The alarms of an event after its first plain "before the start" alarm became `minutes` (null removes it). The other
 * alarms, plain or not, stay as they are.
 */
export function storeAlarmsFor(existing: readonly StoreAlarm[], minutes: number | null): StoreAlarm[] {
  const index = existing.findIndex(isBeforeStart);
  if (minutes === null) return existing.filter((_, position) => position !== index);
  const next: StoreAlarm = { offset: -minutes };
  if (index < 0) return [next, ...existing];
  return existing.map((alarm, position) =>
    position === index && alarmMinutesOfStore([alarm]) !== minutes ? next : alarm,
  );
}

const sortedUnique = (values: readonly number[]): number[] => [...new Set(values)].sort((a, b) => a - b);

/**
 * The canonical repeat of a phone rule, or null when it is more than the sync can carry (nth weekdays, several months,
 * days counted from the end, week or day of the year). `firstDay` is the day of the first event in the SOGo zone.
 */
export function repeatFromRecurrence(rule: StoreRecurrence, firstDay: string, zone: string): CanonRepeat | null {
  if (rule.other) return null;
  const first = Number(firstDay.slice(8, 10));
  const month = Number(firstDay.slice(5, 7));
  const repeat: CanonRepeat = {
    frequency: rule.frequency,
    interval: Math.max(1, Math.round(rule.interval)),
    days: [],
    monthDays: [],
    count: rule.until === null && rule.count !== null && rule.count > 0 ? rule.count : null,
    until: rule.until === null ? null : epochToDay(rule.until.getTime(), zone),
  };
  const weekdays = rule.daysOfWeek;
  if (weekdays.some((entry) => entry.weekNumber !== 0)) return null;
  if (rule.frequency === 'weekly') {
    if (rule.daysOfMonth.length > 0 || rule.monthsOfYear.length > 0) return null;
    const days = sortedUnique(weekdays.map((entry) => entry.weekday));
    repeat.days = (days.length > 0 ? days : [weekdayOf(firstDay)]).map((weekday) => WEEKDAY_CODES[weekday] ?? '');
    return repeat;
  }
  if (weekdays.length > 0) return null;
  if (rule.frequency === 'monthly') {
    if (rule.monthsOfYear.length > 0 || rule.daysOfMonth.some((day) => day < 1)) return null;
    const days = sortedUnique(rule.daysOfMonth);
    repeat.monthDays = days.length === 1 && days[0] === first ? [] : days;
    return repeat;
  }
  const monthOk = rule.monthsOfYear.length === 0 || (rule.monthsOfYear.length === 1 && rule.monthsOfYear[0] === month);
  const dayOk = rule.daysOfMonth.length === 0 || (rule.daysOfMonth.length === 1 && rule.daysOfMonth[0] === first);
  if (rule.frequency === 'yearly') return monthOk && dayOk ? repeat : null;
  return rule.monthsOfYear.length === 0 && rule.daysOfMonth.length === 0 ? repeat : null;
}

/** The phone rule of a canonical repeat. An end day means the end of that day in the SOGo zone. */
export function recurrenceFromRepeat(repeat: CanonRepeat, zone: string): StoreRecurrence {
  return {
    frequency: repeat.frequency,
    interval: repeat.interval,
    until: repeat.until === null ? null : new Date(wallToEpoch(`${repeat.until}T23:59`, zone)),
    count: repeat.count,
    daysOfWeek:
      repeat.frequency === 'weekly'
        ? repeat.days.map((code) => ({ weekday: WEEKDAY_CODES.indexOf(code), weekNumber: 0 }))
        : [],
    daysOfMonth: repeat.frequency === 'monthly' ? [...repeat.monthDays] : [],
    monthsOfYear: [],
    other: false,
  };
}

/**
 * The canonical event of a phone event. A phone event whose repeat rule cannot be carried gives null, unless
 * `keepUnmappable` is set (an event already synced): then it is read without the repeat, so a rule added on the phone
 * to a synced event never looks like a deletion.
 */
export function canonFromStoreEvent(event: StoreEvent, ctx: MapContext, keepUnmappable: true): CanonEvent;
export function canonFromStoreEvent(event: StoreEvent, ctx: MapContext, keepUnmappable: boolean): CanonEvent | null;
export function canonFromStoreEvent(event: StoreEvent, ctx: MapContext, keepUnmappable: boolean): CanonEvent | null {
  const when = event.allDay
    ? allDayFromNative(event.start, event.end, ctx.platform, ctx.deviceZone)
    : timedFromNative(event.start, event.end, ctx.zone);
  const item: CanonEvent = {
    title: event.title,
    location: event.location,
    notes: event.notes,
    allDay: event.allDay,
    start: when.start,
    end: when.end,
    alarmMinutes: alarmMinutesOfStore(event.alarms),
  };
  if (event.recurrence !== null) {
    const repeat = repeatFromRecurrence(event.recurrence, when.start.slice(0, 10), ctx.zone);
    if (repeat !== null) item.repeat = repeat;
    else if (!keepUnmappable) return null;
  }
  return item;
}

/** What to write for a canonical event; `existingAlarms` are the alarms already on the event (none for a new one). */
export function storeDataFromCanon(
  item: CanonEvent,
  existingAlarms: readonly StoreAlarm[],
  ctx: MapContext,
): StoreEventData {
  const span = item.allDay
    ? allDayToNative(item.start, item.end, ctx.platform, ctx.deviceZone)
    : timedToNative(item.start, item.end, ctx.zone);
  return {
    title: item.title,
    location: item.location,
    notes: item.notes,
    allDay: item.allDay,
    start: span.start,
    end: span.end,
    timeZone: span.timeZone,
    alarms: storeAlarmsFor(existingAlarms, item.alarmMinutes),
    recurrence: item.repeat === undefined ? null : recurrenceFromRepeat(item.repeat, ctx.zone),
  };
}

/**
 * The fields of an existing phone event that differ from the canonical event, compared as canonical values (so a phone
 * that stores an all-day end a little differently is not written again and again). Empty when nothing differs.
 */
export function storePatch(existing: StoreEvent, item: CanonEvent, ctx: MapContext): StoreEventPatch {
  const current = canonFromStoreEvent(existing, ctx, true);
  const data = storeDataFromCanon(item, existing.alarms, ctx);
  const patch: StoreEventPatch = {};
  if (current.title !== item.title) patch.title = data.title;
  if (current.location !== item.location) patch.location = data.location;
  if (current.notes !== item.notes) patch.notes = data.notes;
  if (current.alarmMinutes !== item.alarmMinutes) patch.alarms = data.alarms;
  if (current.allDay !== item.allDay || current.start !== item.start || current.end !== item.end) {
    Object.assign(patch, { allDay: data.allDay, start: data.start, end: data.end, timeZone: data.timeZone });
  }
  if (stableStringify(current.repeat) !== stableStringify(item.repeat)) patch.recurrence = data.recurrence;
  return patch;
}
