/**
 * The editor model of events: building it from SOGo's view JSON, from preferences for new events, validating it, and
 * turning it back into SOGo's save payload. Derived from UI/Scheduler/UIxAppointmentEditor.m (view/save/rsvp),
 * UIxComponentEditor.m, SoObjects/Appointments/iCalEvent+SOGo.m, iCalEntityObject+SOGo.m and
 * js/Scheduler/Component.service.js ($save, init, $reply). Port of web/js/views/calendar/event-model.js (events only).
 *
 * All dates and times are in the user's SOGo time zone: SOGo's view and save actions read and write
 * "YYYY-MM-DD" and "HH:MM" strings in that zone, there is no per-event time zone in this API.
 */
import { ApiError } from '@/core/errors';
import {
  addDays,
  dayStartMinutes,
  isoDay,
  parseDay,
  parseTime,
  parseViewDate,
  partsFromWall,
  wallFromParts,
} from './dates';
import {
  defaultRepeat,
  repeatFromView,
  repeatToPayload,
  validateRepeat,
  type RepeatModel,
  type RepeatPayload,
} from './recurrence';

/** The SOGo `defaults` preferences object. */
export type SogoDefaults = Record<string, unknown>;

const DEFAULT_EVENT_MINUTES = 60;
const PRIORITY_MAX = 9;
const MINUTES_IN = { MINUTES: 1, HOURS: 60, DAYS: 1440, WEEKS: 10_080 } as const;

export type AlarmUnit = keyof typeof MINUTES_IN;
export const ALARM_UNITS = ['MINUTES', 'HOURS', 'DAYS', 'WEEKS'] as const satisfies readonly AlarmUnit[];
const ALARM_UNIT_LABELS: Record<AlarmUnit, string> = {
  MINUTES: 'minutes',
  HOURS: 'hours',
  DAYS: 'days',
  WEEKS: 'weeks',
};

export const CLASSIFICATION_OPTIONS = [
  { value: 'public', label: 'Public' },
  { value: 'confidential', label: 'Confidential' },
  { value: 'private', label: 'Private' },
] as const;
export const ATTENDEE_ROLES = [
  { value: 'req-participant', label: 'Required' },
  { value: 'opt-participant', label: 'Optional' },
  { value: 'non-participant', label: 'Informational' },
  { value: 'chair', label: 'Chair' },
] as const;

export type Reply = 'needs-action' | 'accepted' | 'declined' | 'tentative' | 'delegated';
/** Reply codes used by rsvpAppointment (UIxAppointmentEditor.m). */
const REPLY_CODES: Record<Reply, number> = { 'needs-action': 0, accepted: 1, declined: 2, tentative: 3, delegated: 4 };
const REPLY_NAMES: Reply[] = ['needs-action', 'accepted', 'declined', 'tentative', 'delegated'];
export const PARTSTAT_LABELS: Record<string, string> = {
  'needs-action': 'No reply yet',
  accepted: 'Accepted',
  declined: 'Declined',
  tentative: 'Maybe',
  delegated: 'Delegated',
  '': 'Not applicable',
};
const EMAIL_PATTERN = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const DEFAULT_REMINDER_PATTERN = /^-PT?([0-9]+)([MHDW])$/;
const REMINDER_UNITS = { M: 'MINUTES', H: 'HOURS', D: 'DAYS', W: 'WEEKS' } as const;

export function isValidEmail(text: unknown): boolean {
  return EMAIL_PATTERN.test(String(text ?? '').trim());
}

/** Reads SOGoCalendarDefaultReminder ("NONE", "-PT15M", "-P1D" ...). Mirrors Component.service.js init. */
export function parseDefaultReminder(value: unknown): { quantity: number; unit: AlarmUnit } | null {
  const match = DEFAULT_REMINDER_PATTERN.exec(String(value ?? ''));
  return match ? { quantity: Number(match[1]), unit: REMINDER_UNITS[match[2] as keyof typeof REMINDER_UNITS] } : null;
}

export interface AlarmModel {
  enabled: boolean;
  action: 'display' | 'email';
  quantity: number;
  unit: AlarmUnit;
  reference: 'BEFORE' | 'AFTER';
  relation: 'START' | 'END';
  attendees: number;
  organizer: number;
}

export interface AttendeeModel {
  name: string;
  email: string;
  uid: string;
  role: string;
  partstat: string;
  delegatedTo: string;
  delegatedFrom: string;
}

export interface EventModel {
  isNew: boolean;
  id: string;
  pid: string;
  occurrenceId: string;
  /** Calendar the event is saved into (destinationCalendar). */
  calendar: string;
  summary: string;
  location: string;
  comment: string;
  categories: string[];
  classification: string;
  priority: number;
  status: string;
  isAllDay: boolean;
  isTransparent: boolean;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  attendees: AttendeeModel[];
  alarm: AlarmModel;
  repeat: RepeatModel;
  attachUrls: { value: string }[];
  sendAppointmentNotifications: number;
  userHasRSVP: boolean;
  reply: Reply;
  isEditable: boolean;
  isErasable: boolean;
  calendarName: string;
  organizer: { name?: string; email?: string } | null;
  createdBy: string;
}

function defaultAlarm(): AlarmModel {
  return {
    enabled: false,
    action: 'display',
    quantity: 5,
    unit: 'MINUTES',
    reference: 'BEFORE',
    relation: 'START',
    attendees: 0,
    organizer: 0,
  };
}

interface RawAlarm {
  action?: unknown;
  quantity?: unknown;
  unit?: unknown;
  reference?: unknown;
  relation?: unknown;
  attendees?: unknown;
  organizer?: unknown;
}

function alarmFromView(alarm: RawAlarm | null | undefined): AlarmModel {
  const model = defaultAlarm();
  if (!alarm || typeof alarm !== 'object') return model;
  return {
    enabled: true,
    action: alarm.action === 'email' ? 'email' : 'display',
    quantity: Math.max(Number(alarm.quantity) || 0, 0),
    unit: ALARM_UNITS.find((unit) => unit === alarm.unit) ?? 'MINUTES',
    reference: alarm.reference === 'AFTER' ? 'AFTER' : 'BEFORE',
    relation: alarm.relation === 'END' ? 'END' : 'START',
    attendees: alarm.attendees ? 1 : 0,
    organizer: alarm.organizer ? 1 : 0,
  };
}

interface AlarmPayload {
  action?: string;
  quantity?: number;
  unit?: string;
  reference?: string;
  relation?: string;
  attendees?: number;
  organizer?: number;
}

/** The alarm value of a save payload (SOGo clears the alarm when it receives an empty object). */
function alarmToPayload(model: EventModel): AlarmPayload {
  const alarm = model.alarm;
  if (!alarm.enabled) return {};
  const payload: AlarmPayload = {
    action: alarm.action,
    quantity: Number(alarm.quantity),
    unit: alarm.unit,
    reference: alarm.reference,
    relation: alarm.relation,
  };
  if (alarm.action === 'email') {
    const hasAttendees = model.attendees.length > 0;
    payload.attendees = hasAttendees ? alarm.attendees : 0;
    payload.organizer = hasAttendees ? alarm.organizer : 1;
  }
  return payload;
}

/** "15 minutes before the start" */
export function describeAlarm(alarm: AlarmModel): string {
  if (!alarm.enabled) return 'No reminder';
  const quantity = Number(alarm.quantity);
  if (quantity === 0) return `At the ${alarm.relation === 'END' ? 'end' : 'start'}`;
  const unit = ALARM_UNIT_LABELS[alarm.unit].replace(/s$/, quantity === 1 ? '' : 's');
  return `${quantity} ${unit} ${alarm.reference === 'AFTER' ? 'after' : 'before'} the ${alarm.relation === 'END' ? 'end' : 'start'}`;
}

export type AlarmPresetId =
  | 'none'
  | 'at-time'
  | '5-minutes'
  | '10-minutes'
  | '15-minutes'
  | '30-minutes'
  | '1-hour'
  | '2-hours'
  | '1-day'
  | '2-days'
  | '1-week';

/** The choices of the simple reminder picker, in display order. `minutes` is how long before the start. */
export const ALARM_PRESETS: readonly { id: AlarmPresetId; label: string; minutes: number | null }[] = [
  { id: 'none', label: 'None', minutes: null },
  { id: 'at-time', label: 'At time of event', minutes: 0 },
  { id: '5-minutes', label: '5 minutes before', minutes: 5 },
  { id: '10-minutes', label: '10 minutes before', minutes: 10 },
  { id: '15-minutes', label: '15 minutes before', minutes: 15 },
  { id: '30-minutes', label: '30 minutes before', minutes: 30 },
  { id: '1-hour', label: '1 hour before', minutes: 60 },
  { id: '2-hours', label: '2 hours before', minutes: 120 },
  { id: '1-day', label: '1 day before', minutes: 1440 },
  { id: '2-days', label: '2 days before', minutes: 2880 },
  { id: '1-week', label: '1 week before', minutes: 10_080 },
];

/** The reminder a picker choice stands for. The other fields of `current` (the action, who is told) are kept. */
export function alarmFromPreset(preset: AlarmPresetId, current: AlarmModel): AlarmModel {
  const choice = ALARM_PRESETS.find((item) => item.id === preset);
  if (choice?.minutes === null || choice === undefined) return { ...current, enabled: false };
  const unit: AlarmUnit =
    choice.minutes % MINUTES_IN.WEEKS === 0 && choice.minutes > 0
      ? 'WEEKS'
      : choice.minutes % MINUTES_IN.DAYS === 0 && choice.minutes > 0
        ? 'DAYS'
        : choice.minutes % MINUTES_IN.HOURS === 0 && choice.minutes > 0
          ? 'HOURS'
          : 'MINUTES';
  return {
    ...current,
    enabled: true,
    quantity: choice.minutes / MINUTES_IN[unit],
    unit,
    reference: 'BEFORE',
    relation: 'START',
  };
}

/** The picker choice a reminder equals (50 minutes and 5 hours count by their length), or 'custom'. */
export function presetOfAlarm(alarm: AlarmModel): AlarmPresetId | 'custom' {
  if (!alarm.enabled) return 'none';
  if (alarm.action !== 'display' || alarm.relation !== 'START') return 'custom';
  const minutes = Number(alarm.quantity) * MINUTES_IN[alarm.unit];
  if (minutes === 0) return 'at-time';
  if (alarm.reference !== 'BEFORE') return 'custom';
  return ALARM_PRESETS.find((item) => item.minutes === minutes)?.id ?? 'custom';
}

interface RawAttendee {
  name?: unknown;
  email?: unknown;
  uid?: unknown;
  role?: unknown;
  partstat?: unknown;
  delegatedTo?: unknown;
  delegatedFrom?: unknown;
}

function attendeeFromView(entry: RawAttendee): AttendeeModel {
  return {
    name: entry.name && entry.name !== entry.email ? String(entry.name) : '',
    email: String(entry.email ?? ''),
    uid: String(entry.uid ?? ''),
    role: ATTENDEE_ROLES.find((role) => role.value === entry.role)?.value ?? 'req-participant',
    partstat: typeof entry.partstat === 'string' ? entry.partstat : 'needs-action',
    delegatedTo: String(entry.delegatedTo ?? ''),
    delegatedFrom: String(entry.delegatedFrom ?? ''),
  };
}

/** A new attendee from a name and address, with SOGo's defaults (required, no reply yet). */
export function newAttendee({
  name = '',
  email,
  uid = '',
}: {
  name?: string;
  email: string;
  uid?: string;
}): AttendeeModel {
  return {
    name,
    email: email.trim(),
    uid,
    role: 'req-participant',
    partstat: 'needs-action',
    delegatedTo: '',
    delegatedFrom: '',
  };
}

interface AttendeePayload {
  name: string;
  email: string;
  role: string;
  partstat: string;
  uid?: string;
  delegatedTo?: string;
  delegatedFrom?: string;
}

function attendeeToPayload(attendee: AttendeeModel): AttendeePayload {
  const payload: AttendeePayload = {
    name: attendee.name || attendee.email,
    email: attendee.email,
    role: attendee.role,
    partstat: attendee.partstat,
  };
  if (attendee.uid) payload.uid = attendee.uid;
  if (attendee.delegatedTo) payload.delegatedTo = attendee.delegatedTo;
  if (attendee.delegatedFrom) payload.delegatedFrom = attendee.delegatedFrom;
  return payload;
}

function lower(value: unknown, fallback: string): string {
  return typeof value === 'string' && value !== '' ? value.toLowerCase() : fallback;
}

/** Defaults for new events from the preferences. */
function itemDefaults(defaults: SogoDefaults) {
  const notify = defaults.SOGoAppointmentSendEMailNotifications;
  return {
    classification: lower(defaults.SOGoCalendarEventsDefaultClassification, 'public'),
    reminder: parseDefaultReminder(defaults.SOGoCalendarDefaultReminder),
    notify: notify === undefined ? true : Boolean(Number(notify)),
    dayStart: String(defaults.SOGoDayStartTime || '08:00'),
  };
}

function baseModel(defaults: SogoDefaults, pid: string): EventModel {
  const settings = itemDefaults(defaults);
  const alarm = defaultAlarm();
  if (settings.reminder) Object.assign(alarm, settings.reminder, { enabled: true });
  return {
    isNew: true,
    id: '',
    pid,
    occurrenceId: '',
    calendar: pid,
    summary: '',
    location: '',
    comment: '',
    categories: [],
    classification: settings.classification,
    priority: 0,
    status: 'not-specified',
    isAllDay: false,
    isTransparent: false,
    startDate: '',
    startTime: '',
    endDate: '',
    endTime: '',
    attendees: [],
    alarm,
    repeat: defaultRepeat(),
    attachUrls: [],
    sendAppointmentNotifications: settings.notify ? 1 : 0,
    userHasRSVP: false,
    reply: 'needs-action',
    isEditable: true,
    isErasable: true,
    calendarName: '',
    organizer: null,
    createdBy: '',
  };
}

/** A blank event starting on a civil `day` at `time` ("HH:MM"). */
export function newEvent({
  pid,
  day,
  time = '09:00',
  minutes = DEFAULT_EVENT_MINUTES,
  allDay = false,
  defaults,
}: {
  pid: string;
  day: Date;
  time?: string;
  minutes?: number;
  allDay?: boolean;
  defaults: SogoDefaults;
}): EventModel {
  const model = baseModel(defaults, pid);
  const end = partsFromWall(wallFromParts(day, time) + minutes);
  model.isAllDay = allDay;
  model.startDate = isoDay(day);
  model.startTime = time;
  model.endDate = isoDay(end.date);
  model.endTime = end.time;
  if (allDay) {
    model.endDate = isoDay(day);
    model.startTime = '';
    model.endTime = '';
  }
  return model;
}

/** The JSON of an event `view` request (UIxAppointmentEditor.m viewAction). */
export interface EventView {
  id?: unknown;
  pid?: unknown;
  calendar?: unknown;
  occurrenceId?: unknown;
  summary?: unknown;
  location?: unknown;
  comment?: unknown;
  categories?: unknown;
  classification?: unknown;
  priority?: unknown;
  status?: unknown;
  isAllDay?: unknown;
  isTransparent?: unknown;
  attendees?: RawAttendee[];
  alarm?: RawAlarm | null;
  repeat?: Parameters<typeof repeatFromView>[0];
  attachUrls?: { value?: unknown }[];
  sendAppointmentNotifications?: unknown;
  userHasRSVP?: unknown;
  reply?: unknown;
  isEditable?: unknown;
  isErasable?: unknown;
  organizer?: { name?: string; email?: string } | null;
  createdBy?: unknown;
  startDate?: unknown;
  endDate?: unknown;
}

/** Builds the editor model from the JSON of an event `view` request. */
export function modelFromView(view: EventView, defaults: SogoDefaults): EventModel {
  const model = baseModel(defaults, String(view.pid));
  model.isNew = false;
  model.id = String(view.id);
  model.occurrenceId = String(view.occurrenceId ?? '');
  model.calendarName = String(view.calendar ?? '');
  model.summary = String(view.summary ?? '');
  model.location = String(view.location ?? '');
  model.comment = String(view.comment ?? '');
  model.categories = Array.isArray(view.categories) ? view.categories.map(String) : [];
  model.classification = lower(view.classification, model.classification);
  model.priority = Number(view.priority) || 0;
  model.status = lower(view.status, 'not-specified');
  model.isAllDay = Boolean(Number(view.isAllDay));
  model.isTransparent = Boolean(Number(view.isTransparent));
  model.attendees = (view.attendees ?? []).map(attendeeFromView);
  model.alarm = alarmFromView(view.alarm);
  model.repeat = repeatFromView(view.repeat);
  model.attachUrls = (view.attachUrls ?? []).map((item) => ({ value: String(item.value ?? '') }));
  model.sendAppointmentNotifications =
    view.sendAppointmentNotifications === undefined ? 1 : Number(view.sendAppointmentNotifications);
  model.userHasRSVP = Boolean(Number(view.userHasRSVP));
  model.reply = REPLY_NAMES[Number(view.reply)] ?? 'needs-action';
  model.isEditable = Boolean(Number(view.isEditable));
  model.isErasable = Boolean(Number(view.isErasable));
  model.organizer = view.organizer ?? null;
  model.createdBy = String(view.createdBy ?? '');
  const start = parseViewDate(view.startDate);
  const end = parseViewDate(view.endDate);
  if (start) {
    model.startDate = isoDay(start.date);
    model.startTime = model.isAllDay ? '' : start.time;
  }
  if (end) {
    model.endDate = isoDay(end.date);
    model.endTime = model.isAllDay ? '' : end.time;
  }
  return model;
}

/** Start and end as wall minutes; all-day events span whole days and end after the last day. */
export function eventRange(model: EventModel): { start: number; end: number } | null {
  const startDay = parseDay(model.startDate);
  const endDay = parseDay(model.endDate);
  if (!startDay || !endDay) return null;
  if (model.isAllDay) return { start: dayStartMinutes(startDay), end: dayStartMinutes(addDays(endDay, 1)) };
  if (!parseTime(model.startTime) || !parseTime(model.endTime)) return null;
  return { start: wallFromParts(startDay, model.startTime), end: wallFromParts(endDay, model.endTime) };
}

/** Minutes between start and end of an event model, or null when the dates are not valid. */
export function durationMinutes(model: EventModel): number | null {
  const range = eventRange(model);
  return range ? range.end - range.start : null;
}

/**
 * Moves the start and keeps the duration, as SOGo's editor does when the start changes. The editor passes the length to
 * keep, because a model whose start is half typed has none.
 */
export function moveStart(
  model: EventModel,
  startDate: string,
  startTime: string,
  duration: number | null = durationMinutes(model),
): EventModel {
  const next = { ...model, startDate, startTime };
  const start = parseDay(startDate);
  if (!start || duration === null) return next;
  if (model.isAllDay) {
    const lengthDays = Math.max(Math.round(duration / 1440) - 1, 0);
    next.endDate = isoDay(addDays(start, lengthDays));
    return next;
  }
  if (!parseTime(startTime)) return next;
  const end = partsFromWall(wallFromParts(start, startTime) + duration);
  next.endDate = isoDay(end.date);
  next.endTime = end.time;
  return next;
}

/** Switches the all-day flag, giving sensible times back when it is turned off. */
export function setAllDay(model: EventModel, allDay: boolean, defaults: SogoDefaults): EventModel {
  const next = { ...model, isAllDay: allDay };
  if (allDay) {
    next.startTime = '';
    next.endTime = '';
    return next;
  }
  const { dayStart } = itemDefaults(defaults);
  const start = parseDay(next.startDate);
  next.startTime = dayStart;
  if (start) {
    const end = partsFromWall(wallFromParts(start, dayStart) + DEFAULT_EVENT_MINUTES);
    next.endDate = isoDay(end.date);
    next.endTime = end.time;
  }
  return next;
}

/**
 * Start time for a new event made with the "New event" button: the next half hour when the day is today,
 * otherwise the start of the working day. Minutes are after midnight.
 */
export function suggestStart({
  isToday,
  nowMinutes,
  dayStart,
}: {
  isToday: boolean;
  nowMinutes: number;
  dayStart: number;
}): string {
  const HALF_HOUR = 30;
  const MAX_START = 23 * 60;
  if (!isToday) return partsFromWall(dayStart).time;
  const next = Math.ceil((nowMinutes + 1) / HALF_HOUR) * HALF_HOUR;
  return partsFromWall(Math.min(next, MAX_START)).time;
}

function isWebUrl(text: string): boolean {
  try {
    const url = new URL(text.trim());
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export type ModelErrors = Partial<
  Record<'summary' | 'dates' | 'attendees' | 'alarm' | 'urls' | 'priority' | 'repeat', string>
>;

/** Validates an editor model. Returns a message per field key; empty when valid. */
export function validateModel(model: EventModel): ModelErrors {
  const errors: ModelErrors = {};
  if (model.summary.trim() === '') errors.summary = 'Give it a title.';
  const range = eventRange(model);
  if (!parseDay(model.startDate) || !parseDay(model.endDate)) errors.dates = 'Enter a valid start and end date.';
  else if (!model.isAllDay && (!parseTime(model.startTime) || !parseTime(model.endTime))) {
    errors.dates = 'Enter a valid start and end time.';
  } else if (range && range.end < range.start) errors.dates = 'The end cannot be before the start.';
  const badAttendee = model.attendees.find((attendee) => !isValidEmail(attendee.email));
  if (badAttendee) errors.attendees = `"${badAttendee.email}" is not a valid email address.`;
  if (model.alarm.enabled && (!Number.isInteger(Number(model.alarm.quantity)) || Number(model.alarm.quantity) < 0)) {
    errors.alarm = 'The reminder needs a whole number of zero or more.';
  }
  const badUrl = model.attachUrls.find((item) => item.value.trim() !== '' && !isWebUrl(item.value));
  if (badUrl) errors.urls = `"${badUrl.value}" is not a valid web address.`;
  const priority = Number(model.priority);
  if (!Number.isInteger(priority) || priority < 0 || priority > PRIORITY_MAX) {
    errors.priority = 'Priority is a number from 0 to 9.';
  }
  if (model.repeat.frequency !== 'never') {
    const [problem] = validateRepeat(model.repeat, model.endDate);
    if (problem && !model.occurrenceId) errors.repeat = problem;
  }
  return errors;
}

/** The body of a save request (saveAsAppointment and save). */
export interface SavePayload {
  summary: string;
  location: string;
  comment: string;
  categories: string[];
  classification: string;
  priority: number;
  sendAppointmentNotifications: number;
  destinationCalendar: string;
  attendees: AttendeePayload[];
  attachUrls: { value: string }[];
  status?: string;
  isAllDay: number;
  isTransparent: number;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  alarm: AlarmPayload;
  repeat?: RepeatPayload;
  ignoreConflicts?: number;
  removeAttendees?: string[];
}

/** Builds the body for the save request. */
export function buildSavePayload(
  model: EventModel,
  extra: { ignoreConflicts?: boolean; removeAttendees?: string[] } = {},
): SavePayload {
  const payload: SavePayload = {
    summary: model.summary.trim(),
    location: model.location.trim(),
    comment: model.comment,
    categories: [...model.categories],
    classification: model.classification,
    priority: Number(model.priority),
    sendAppointmentNotifications: model.sendAppointmentNotifications ? 1 : 0,
    destinationCalendar: model.calendar,
    attendees: model.attendees.map(attendeeToPayload),
    attachUrls: model.attachUrls.map((item) => ({ value: item.value.trim() })).filter((item) => item.value !== ''),
    isAllDay: model.isAllDay ? 1 : 0,
    isTransparent: model.isTransparent ? 1 : 0,
    startDate: model.startDate,
    startTime: model.isAllDay ? '' : model.startTime,
    endDate: model.endDate,
    endTime: model.isAllDay ? '' : model.endTime,
    alarm: alarmToPayload(model),
  };
  if (model.status !== 'not-specified') payload.status = model.status;
  const repeat = model.occurrenceId ? undefined : repeatToPayload(model.repeat);
  if (repeat) payload.repeat = repeat;
  if (extra.ignoreConflicts) payload.ignoreConflicts = 1;
  if (extra.removeAttendees?.length) payload.removeAttendees = extra.removeAttendees;
  return payload;
}

/**
 * Body for rsvpAppointment (UIxAppointmentEditor.m rsvpAction; js/Scheduler/Component.service.js $reply).
 */
export function buildRsvpPayload(
  model: EventModel,
  reply: Exclude<Reply, 'needs-action'>,
  delegatedTo = '',
): { reply: number; classification: string; delegatedTo?: string; alarm: AlarmPayload } {
  const payload: { reply: number; classification: string; delegatedTo?: string; alarm: AlarmPayload } = {
    reply: REPLY_CODES[reply],
    classification: model.classification,
    alarm: model.alarm.enabled
      ? {
          action: model.alarm.action,
          quantity: Number(model.alarm.quantity),
          unit: model.alarm.unit,
          reference: model.alarm.reference,
          relation: model.alarm.relation,
        }
      : {},
  };
  if (reply === 'delegated') payload.delegatedTo = delegatedTo.trim();
  return payload;
}

/** What the server said about a refused save (HTTP 409): a time conflict with an invitee, or a rejected invitation. */
export interface SaveConflict {
  reject?: string;
  conflicts?: { startDate: string; endDate: string }[];
  attendee_name?: string;
  attendee_email?: string;
  unavailableAttendees?: string[];
}

/** The conflict details of a save error, or null when the error is something else (web editor-dialog.js conflictFrom). */
export function conflictFrom(error: unknown): SaveConflict | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const message = (error.body as { message?: unknown } | null)?.message;
  if (message && typeof message === 'object') return message;
  return { reject: typeof message === 'string' ? message : error.message };
}
