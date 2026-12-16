/**
 * The canonical event: exactly the fields the server and the phone both keep, in the form the sync engine compares and
 * merges. Times are wall clock strings in the person's SOGo time zone: 'YYYY-MM-DDTHH:mm' for a timed event and
 * 'YYYY-MM-DD' for an all-day event, whose `end` is the LAST day (inclusive).
 *
 * Not carried, so never touched on the server because a save patches the full record: attendees, status, url,
 * categories, classification, priority, attachments, free or busy (a local calendar on iOS cannot store it), and any
 * alarm that is not a plain "minutes before the start".
 */
import { parseDay, parseTime } from '@/calendar/dates';
import { newEvent, type AlarmModel, type EventModel, type SogoDefaults } from '@/calendar/event-model';
import { defaultRepeat, type RepeatModel } from '@/calendar/recurrence';
import { SyncError } from '../feature';

type CanonFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly';

/**
 * A repeat rule of an event made on the phone, in the one form both sides can express. It only exists on such events
 * (the server's occurrences are separate events without it). Always normalized: a weekly rule lists its weekdays, a
 * monthly rule lists days of the month only when they differ from the day of the first event.
 */
export interface CanonRepeat {
  frequency: CanonFrequency;
  /** 1 or more. */
  interval: number;
  /** Weekly: weekday codes ('MO'), in week order from Sunday. Empty otherwise. */
  days: string[];
  /** Monthly: days of the month, empty for the day of the first event. */
  monthDays: number[];
  /** Number of occurrences, or null. */
  count: number | null;
  /** 'YYYY-MM-DD' of the last day an occurrence may start on, or null. */
  until: string | null;
}

export interface CanonEvent {
  title: string;
  location: string;
  notes: string;
  allDay: boolean;
  start: string;
  end: string;
  /** Minutes before the start of the first alarm, null for none. */
  alarmMinutes: number | null;
  repeat?: CanonRepeat;
}

/** The largest unit first, so 1440 minutes read back as one day. */
const ALARM_UNITS = [
  ['WEEKS', 10_080],
  ['DAYS', 1440],
  ['HOURS', 60],
  ['MINUTES', 1],
] as const;

/**
 * Minutes before the start of a server alarm, or null when it is no plain reminder of that kind (an email alarm, an
 * alarm after the start or relative to the end). Such an alarm is left alone when the phone does not change it.
 */
export function alarmMinutesOf(alarm: AlarmModel): number | null {
  if (!alarm.enabled || alarm.action !== 'display' || alarm.relation !== 'START') return null;
  const unit = ALARM_UNITS.find(([name]) => name === alarm.unit);
  const minutes = alarm.quantity * (unit?.[1] ?? 1);
  if (minutes === 0) return 0;
  return alarm.reference === 'BEFORE' ? minutes : null;
}

export function alarmFromMinutes(minutes: number | null, current: AlarmModel): AlarmModel {
  if (minutes === null) return { ...current, enabled: false };
  const [unit, size] = ALARM_UNITS.find(([, length]) => minutes > 0 && minutes % length === 0) ?? ALARM_UNITS[3];
  return {
    ...current,
    enabled: true,
    action: 'display',
    quantity: minutes / size,
    unit,
    reference: 'BEFORE',
    relation: 'START',
  };
}

function badTime(): SyncError {
  return new SyncError('unavailable', 'The server sent an event without a usable date or time.');
}

/** 'YYYY-MM-DD' and 'HH:mm' of a canonical time. */
function splitWall(text: string): { date: string; time: string } {
  return { date: text.slice(0, 10), time: text.slice(11) };
}

function wallOf(date: string, time: string, allDay: boolean): string {
  if (parseDay(date) === null || (!allDay && parseTime(time) === null)) throw badTime();
  return allDay ? date : `${date}T${time}`;
}

/** The canonical event of the server's editor model. */
export function canonFromModel(model: EventModel): CanonEvent {
  const allDay = model.isAllDay;
  return {
    title: model.summary,
    location: model.location,
    notes: model.comment,
    allDay,
    start: wallOf(model.startDate, model.startTime, allDay),
    end: wallOf(model.endDate, model.endTime, allDay),
    alarmMinutes: alarmMinutesOf(model.alarm),
  };
}

export function repeatToModel(repeat: CanonRepeat): RepeatModel {
  const model = defaultRepeat();
  model.frequency = repeat.frequency;
  model.interval = repeat.interval;
  if (repeat.frequency === 'weekly') model.days = [...repeat.days];
  if (repeat.frequency === 'monthly' && repeat.monthDays.length > 0) {
    model.monthMode = 'bymonthday';
    model.monthdays = [...repeat.monthDays];
  }
  if (repeat.count !== null) {
    model.end = 'count';
    model.count = repeat.count;
  } else if (repeat.until !== null) {
    model.end = 'until';
    model.until = repeat.until;
  }
  return model;
}

/**
 * Puts the canonical fields onto the server's model of the same event, everything else stays as the server has it.
 * The phone never makes the server email attendees: `sendAppointmentNotifications` is 0 for every write from a sync,
 * because a background run must not send invitations or updates on the person's behalf. An alarm the canonical form
 * cannot express (an email alarm) is kept when the phone's value is the same as what the model reads as.
 */
export function applyCanon(model: EventModel, item: CanonEvent): EventModel {
  const start = splitWall(item.start);
  const end = splitWall(item.end);
  const next: EventModel = {
    ...model,
    summary: item.title.trim(),
    location: item.location.trim(),
    comment: item.notes,
    isAllDay: item.allDay,
    startDate: start.date,
    startTime: item.allDay ? '' : start.time,
    endDate: end.date,
    endTime: item.allDay ? '' : end.time,
    sendAppointmentNotifications: 0,
  };
  if (alarmMinutesOf(model.alarm) !== item.alarmMinutes) next.alarm = alarmFromMinutes(item.alarmMinutes, model.alarm);
  if (item.repeat !== undefined) next.repeat = repeatToModel(item.repeat);
  return next;
}

/** The model of a new event for a canonical one, starting from the person's defaults and then overridden. */
export function modelForNewEvent(pid: string, item: CanonEvent, defaults: SogoDefaults): EventModel {
  const day = parseDay(item.start.slice(0, 10));
  if (day === null) throw badTime();
  return applyCanon(newEvent({ pid, day, allDay: item.allDay, defaults }), item);
}

/**
 * The item with exactly the fields of today's canonical event. A base saved by an earlier version of the app can carry
 * a field that no longer exists; kept as it is, it would differ from what the phone reads for ever.
 */
export function pruneCanon(item: CanonEvent): CanonEvent {
  const { title, location, notes, allDay, start, end, alarmMinutes, repeat } = item;
  return { title, location, notes, allDay, start, end, alarmMinutes, ...(repeat === undefined ? {} : { repeat }) };
}
