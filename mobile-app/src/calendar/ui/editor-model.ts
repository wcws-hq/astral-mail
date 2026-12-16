/** The event editor's form state: a reducer over EventModel, the dirty check, the first problem to show, attendee input and conflict words. */
import { parseDay, parseTime, wallFromParts } from '../dates';
import type { CalendarFormat } from '../format';
import type { CalendarGroups, CalendarInfo } from '../calendars';
import { allCalendars, writableCalendars } from '../calendars';
import {
  ALARM_PRESETS,
  alarmFromPreset,
  describeAlarm,
  durationMinutes,
  isValidEmail,
  moveStart,
  newAttendee,
  newEvent,
  presetOfAlarm,
  setAllDay,
  suggestStart,
  type AlarmPresetId,
  type AttendeeModel,
  type EventModel,
  type ModelErrors,
  type SaveConflict,
  type SogoDefaults,
} from '../event-model';
import type { RepeatModel } from '../recurrence';

/** An event with no length yet gets this long when its start moves. */
const DEFAULT_MINUTES = 60;

export interface EditorState {
  model: EventModel;
  /** The model the form opened with, to tell whether anything changed. */
  initial: EventModel;
}

type TextField = 'summary' | 'location' | 'comment';

export type EditorAction =
  | { type: 'text'; field: TextField; value: string }
  | { type: 'calendar'; id: string }
  | { type: 'busy'; transparent: boolean }
  | { type: 'privacy'; value: string }
  | { type: 'all-day'; value: boolean; defaults: SogoDefaults }
  | { type: 'start'; date?: string; time?: string }
  | { type: 'end'; date?: string; time?: string }
  | { type: 'repeat'; repeat: RepeatModel }
  | { type: 'reminder'; preset: AlarmPresetId }
  | { type: 'add-guests'; guests: AttendeeModel[] }
  | { type: 'remove-guest'; email: string };

export function startState(model: EventModel): EditorState {
  return { model, initial: model };
}

function addGuests(model: EventModel, guests: readonly AttendeeModel[]): EventModel {
  const known = new Set(model.attendees.map((guest) => guest.email.toLowerCase()));
  const added = guests.filter((guest) => {
    const key = guest.email.toLowerCase();
    if (known.has(key)) return false;
    known.add(key);
    return true;
  });
  return added.length === 0 ? model : { ...model, attendees: [...model.attendees, ...added] };
}

export function editorReducer(state: EditorState, action: EditorAction): EditorState {
  const { model } = state;
  switch (action.type) {
    case 'text':
      return { ...state, model: { ...model, [action.field]: action.value } };
    case 'calendar':
      return { ...state, model: { ...model, calendar: action.id } };
    case 'busy':
      return { ...state, model: { ...model, isTransparent: action.transparent } };
    case 'privacy':
      return { ...state, model: { ...model, classification: action.value } };
    case 'all-day':
      return { ...state, model: setAllDay(model, action.value, action.defaults) };
    case 'start': {
      // The end follows the start and keeps the length; an end that was before the start is not kept that way.
      const length = Math.max(durationMinutes(model) ?? DEFAULT_MINUTES, 0);
      return {
        ...state,
        model: moveStart(model, action.date ?? model.startDate, action.time ?? model.startTime, length),
      };
    }
    case 'end':
      return {
        ...state,
        model: { ...model, endDate: action.date ?? model.endDate, endTime: action.time ?? model.endTime },
      };
    case 'repeat':
      return { ...state, model: { ...model, repeat: action.repeat } };
    case 'reminder':
      return { ...state, model: { ...model, alarm: alarmFromPreset(action.preset, model.alarm) } };
    case 'add-guests':
      return { ...state, model: addGuests(model, action.guests) };
    case 'remove-guest':
      return {
        ...state,
        model: { ...model, attendees: model.attendees.filter((guest) => guest.email !== action.email) },
      };
  }
}

/** Whether the form differs from how it opened. */
export function isDirty(state: EditorState): boolean {
  return JSON.stringify(state.model) !== JSON.stringify(state.initial);
}

const ERROR_ORDER: (keyof ModelErrors)[] = ['summary', 'dates', 'repeat', 'attendees', 'alarm', 'urls', 'priority'];

/** The first problem with the form in reading order, or null when it can be saved. */
export function firstProblem(errors: ModelErrors): string | null {
  for (const key of ERROR_ORDER) {
    const message = errors[key];
    if (message) return message;
  }
  return null;
}

export interface SeedOptions {
  pid: string;
  /** The `day` param, "YYYYMMDD". */
  day: string | undefined;
  /** The `time` param, "HH:MM". */
  time: string | undefined;
  /** The `allDay` param, "1" or "true". */
  allDay: string | undefined;
  today: Date;
  nowMinute: number;
  dayStart: number;
  defaults: SogoDefaults;
}

/** A new event for the editor from the route's `day`, `time` and `allDay` params. */
export function seedEvent({ pid, day, time, allDay, today, nowMinute, dayStart, defaults }: SeedOptions): EventModel {
  const date = parseDay(day) ?? today;
  const start =
    time && parseTime(time)
      ? time
      : suggestStart({ isToday: date.getTime() === today.getTime(), nowMinutes: nowMinute, dayStart });
  return newEvent({ pid, day: date, time: start, allDay: allDay === '1' || allDay === 'true', defaults });
}

/** The label of the reminder row: a picker choice by name, anything else in words. */
export function reminderLabel(alarm: EventModel['alarm']): string {
  const preset = presetOfAlarm(alarm);
  if (preset === 'custom') return describeAlarm(alarm);
  return ALARM_PRESETS.find((item) => item.id === preset)?.label ?? describeAlarm(alarm);
}

/** The calendars the event can be moved to: the writable ones, plus the one it is in now. */
export function calendarChoices(groups: CalendarGroups | undefined, currentId: string): CalendarInfo[] {
  if (!groups) return [];
  const choices = writableCalendars(groups);
  if (choices.some((calendar) => calendar.id === currentId)) return choices;
  const current = allCalendars(groups).find((calendar) => calendar.id === currentId);
  return current ? [current, ...choices] : choices;
}

const ADDRESS = /^\s*"?([^"<]*?)"?\s*<([^<>]+)>\s*$/;

/** Splits typed text at commas, semicolons and line breaks into guests. "Dana Reyes <dana@example.com>" keeps the name. */
export function parseGuests(text: string): { guests: AttendeeModel[]; invalid: string[] } {
  const guests: AttendeeModel[] = [];
  const invalid: string[] = [];
  for (const part of text.split(/[,;\n]/)) {
    const entry = part.trim();
    if (entry === '') continue;
    const match = ADDRESS.exec(entry);
    const email = (match?.[2] ?? entry).trim();
    if (!isValidEmail(email)) {
      invalid.push(entry);
      continue;
    }
    guests.push(newAttendee({ name: match?.[1]?.trim() ?? '', email }));
  }
  return { guests, invalid };
}

/** Words for a save the server refused with a conflict (HTTP 409), to show above "Save anyway". */
export function conflictCopy(conflict: SaveConflict): { title: string; message: string } {
  const who = conflict.attendee_name || conflict.attendee_email || '';
  const busy = conflict.unavailableAttendees ?? [];
  if (busy.length > 0) {
    return {
      title: 'Someone is not free',
      message: `${busy.join(', ')} ${busy.length === 1 ? 'is' : 'are'} busy at that time. You can save the event anyway.`,
    };
  }
  if ((conflict.conflicts?.length ?? 0) > 0) {
    return {
      title: 'Time conflict',
      message: `${who === '' ? 'A guest' : who} already has something at that time. You can save the event anyway.`,
    };
  }
  if (conflict.reject)
    return { title: 'The invitation was refused', message: `${conflict.reject} You can save the event anyway.` };
  return {
    title: 'There is a conflict',
    message: 'The server found a clash with another event. You can save the event anyway.',
  };
}

/** The line under the guest list: who organizes and whether guests are emailed. */
export function organizerNote(model: EventModel): string {
  if (model.attendees.length === 0) return '';
  if (model.isNew || model.organizer === null) return 'You are the organizer. Guests get an email invitation.';
  const name = model.organizer.name || model.organizer.email || '';
  return name === ''
    ? 'Guests get an email when you save.'
    : `Organized by ${name}. Guests get an email when you save.`;
}

/** The date of a start or end row: 'Sun, Nov 15', with the year when it is not this year. */
export function rowDate(day: string, today: Date, fmt: CalendarFormat): string {
  const date = parseDay(day);
  if (!date) return day;
  const base = `${fmt.weekdayShort(date)}, ${fmt.dayMonth(date)}`;
  return date.getUTCFullYear() === today.getUTCFullYear() ? base : `${base}, ${date.getUTCFullYear()}`;
}

/** The time of a start or end row in the person's time format. */
export function rowTime(day: string, time: string, fmt: CalendarFormat): string {
  const date = parseDay(day);
  return date && parseTime(time) ? fmt.time(wallFromParts(date, time)) : time;
}

/** A problem with a part of the form that has no field of its own on screen (an odd reminder, address or priority in an old event). */
export function otherProblem(errors: ModelErrors): string | null {
  return errors.alarm ?? errors.urls ?? errors.priority ?? null;
}
