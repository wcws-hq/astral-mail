/**
 * The editor model of events and tasks: building it from SOGo's view JSON, from preferences for new
 * items, validating it, and turning it back into SOGo's save payload.
 * Derived from UI/Scheduler/UIxAppointmentEditor.m (view/save/rsvp), UIxTaskEditor.m, UIxComponentEditor.m,
 * SoObjects/Appointments/iCalEvent+SOGo.m, iCalToDo+SOGo.m, iCalEntityObject+SOGo.m and
 * js/Scheduler/Component.service.js ($save, init, $reply).
 *
 * All dates and times are in the user's SOGo time zone: SOGo's view and save actions read and write
 * "YYYY-MM-DD" and "HH:MM" strings in that zone, there is no per-event time zone in this API.
 */
import {
  addDays,
  dayStartMinutes,
  isoDay,
  parseDay,
  parseTime,
  parseViewDate,
  partsFromWall,
  wallFromParts,
} from './dates.js';
import { defaultRepeat, repeatFromView, repeatToPayload, validateRepeat } from './recurrence.js';

const DEFAULT_EVENT_MINUTES = 60;
export const PRIORITY_MAX = 9;
export const ALARM_UNITS = ['MINUTES', 'HOURS', 'DAYS', 'WEEKS'];
export const ALARM_UNIT_LABELS = { MINUTES: 'minutes', HOURS: 'hours', DAYS: 'days', WEEKS: 'weeks' };
export const ALARM_REFERENCES = ['BEFORE', 'AFTER'];
export const ALARM_RELATIONS = ['START', 'END'];
export const CLASSIFICATION_OPTIONS = [
  { value: 'public', label: 'Public' },
  { value: 'confidential', label: 'Confidential' },
  { value: 'private', label: 'Private' },
];
/** Event statuses, "not-specified" meaning SOGo's property is left out (Component.service.js $save). */
export const EVENT_STATUS_OPTIONS = [
  { value: 'not-specified', label: 'Not specified' },
  { value: 'confirmed', label: 'Confirmed' },
  { value: 'tentative', label: 'Tentative' },
  { value: 'cancelled', label: 'Cancelled' },
];
export const TASK_STATUS_OPTIONS = [
  { value: 'not-specified', label: 'Not specified' },
  { value: 'needs-action', label: 'Needs action' },
  { value: 'in-process', label: 'In progress' },
  { value: 'completed', label: 'Completed' },
  { value: 'cancelled', label: 'Cancelled' },
];
export const ATTENDEE_ROLES = [
  { value: 'req-participant', label: 'Required' },
  { value: 'opt-participant', label: 'Optional' },
  { value: 'non-participant', label: 'Informational' },
  { value: 'chair', label: 'Chair' },
];
/** Reply codes used by rsvpAppointment (UIxAppointmentEditor.m). */
const REPLY_CODES = { 'needs-action': 0, accepted: 1, declined: 2, tentative: 3, delegated: 4 };
export const PARTSTAT_LABELS = {
  'needs-action': 'No reply yet',
  accepted: 'Accepted',
  declined: 'Declined',
  tentative: 'Maybe',
  delegated: 'Delegated',
  '': 'Not applicable',
};
const REPLY_NAMES = ['needs-action', 'accepted', 'declined', 'tentative', 'delegated'];
const EMAIL_PATTERN = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const DEFAULT_REMINDER_PATTERN = /^-PT?([0-9]+)([MHDW])$/;
const REMINDER_UNITS = { M: 'MINUTES', H: 'HOURS', D: 'DAYS', W: 'WEEKS' };

export function isValidEmail(text) {
  return EMAIL_PATTERN.test(String(text ?? '').trim());
}

/**
 * Reads SOGoCalendarDefaultReminder ("NONE", "-PT15M", "-P1D" ...). Mirrors Component.service.js init.
 * @returns {{quantity: number, unit: string}|null}
 */
export function parseDefaultReminder(value) {
  const match = DEFAULT_REMINDER_PATTERN.exec(String(value ?? ''));
  return match ? { quantity: Number(match[1]), unit: REMINDER_UNITS[match[2]] } : null;
}

function defaultAlarm() {
  return { enabled: false, action: 'display', quantity: 5, unit: 'MINUTES', reference: 'BEFORE', relation: 'START', attendees: 0, organizer: 0 };
}

function alarmFromView(alarm) {
  const model = defaultAlarm();
  if (!alarm || typeof alarm !== 'object') return model;
  return {
    enabled: true,
    action: alarm.action === 'email' ? 'email' : 'display',
    quantity: Math.max(Number(alarm.quantity) || 0, 0),
    unit: ALARM_UNITS.includes(alarm.unit) ? alarm.unit : 'MINUTES',
    reference: alarm.reference === 'AFTER' ? 'AFTER' : 'BEFORE',
    relation: alarm.relation === 'END' ? 'END' : 'START',
    attendees: alarm.attendees ? 1 : 0,
    organizer: alarm.organizer ? 1 : 0,
  };
}

/** The alarm value of a save payload (SOGo clears the alarm when it receives an empty object). */
function alarmToPayload(model, hasDates) {
  const alarm = model.alarm;
  if (!alarm.enabled || !hasDates) return {};
  const payload = {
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
export function describeAlarm(alarm) {
  if (!alarm.enabled) return 'No reminder';
  const quantity = Number(alarm.quantity);
  if (quantity === 0) return `At the ${alarm.relation === 'END' ? 'end' : 'start'}`;
  const unit = ALARM_UNIT_LABELS[alarm.unit].replace(/s$/, quantity === 1 ? '' : 's');
  return `${quantity} ${unit} ${alarm.reference === 'AFTER' ? 'after' : 'before'} the ${alarm.relation === 'END' ? 'end' : 'start'}`;
}

function attendeeFromView(entry) {
  return {
    name: entry.name && entry.name !== entry.email ? entry.name : '',
    email: String(entry.email ?? ''),
    uid: entry.uid ?? '',
    role: ATTENDEE_ROLES.some((role) => role.value === entry.role) ? entry.role : 'req-participant',
    partstat: typeof entry.partstat === 'string' ? entry.partstat : 'needs-action',
    delegatedTo: entry.delegatedTo ?? '',
    delegatedFrom: entry.delegatedFrom ?? '',
  };
}

/** A new attendee from a name and address, with SOGo's defaults (required, no reply yet). */
export function newAttendee({ name = '', email, uid = '' }) {
  return { name, email: email.trim(), uid, role: 'req-participant', partstat: 'needs-action', delegatedTo: '', delegatedFrom: '' };
}

function attendeeToPayload(attendee) {
  const payload = { name: attendee.name || attendee.email, email: attendee.email, role: attendee.role, partstat: attendee.partstat };
  if (attendee.uid) payload.uid = attendee.uid;
  if (attendee.delegatedTo) payload.delegatedTo = attendee.delegatedTo;
  if (attendee.delegatedFrom) payload.delegatedFrom = attendee.delegatedFrom;
  return payload;
}

function lower(value, fallback) {
  return typeof value === 'string' && value !== '' ? value.toLowerCase() : fallback;
}

/**
 * Defaults for new items from jsonDefaults.
 * @param {object} defaults preferences `defaults` object
 */
function itemDefaults(defaults) {
  return {
    eventClassification: lower(defaults.SOGoCalendarEventsDefaultClassification, 'public'),
    taskClassification: lower(defaults.SOGoCalendarTasksDefaultClassification, 'public'),
    reminder: parseDefaultReminder(defaults.SOGoCalendarDefaultReminder),
    notify: defaults.SOGoAppointmentSendEMailNotifications === undefined ? true : Boolean(Number(defaults.SOGoAppointmentSendEMailNotifications)),
    dayStart: defaults.SOGoDayStartTime || '08:00',
    dayEnd: defaults.SOGoDayEndTime || '18:00',
  };
}

function baseModel(kind, defaults, pid) {
  const classification = kind === 'task' ? defaults.taskClassification : defaults.eventClassification;
  const alarm = defaultAlarm();
  if (defaults.reminder) Object.assign(alarm, defaults.reminder, { enabled: true });
  return {
    kind,
    isNew: true,
    id: '',
    pid,
    occurrenceId: '',
    calendar: pid,
    summary: '',
    location: '',
    comment: '',
    categories: [],
    classification,
    priority: 0,
    status: 'not-specified',
    isAllDay: false,
    isTransparent: false,
    startDate: '',
    startTime: '',
    endDate: '',
    endTime: '',
    dueDate: '',
    dueTime: '',
    completedDate: '',
    percentComplete: 0,
    attendees: [],
    alarm,
    repeat: defaultRepeat(),
    attachUrls: [],
    sendAppointmentNotifications: defaults.notify ? 1 : 0,
    userHasRSVP: false,
    reply: 'needs-action',
    isEditable: true,
    isErasable: true,
    calendarName: '',
    organizer: null,
    createdBy: '',
  };
}

/**
 * A blank event.
 * @param {{pid: string, day: Date, time?: string, minutes?: number, allDay?: boolean, defaults: object}} options
 */
export function newEvent({ pid, day, time = '09:00', minutes = DEFAULT_EVENT_MINUTES, allDay = false, defaults }) {
  const model = baseModel('event', itemDefaults(defaults), pid);
  const start = wallFromParts(day, time);
  const end = partsFromWall(start + minutes);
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

/**
 * A blank task.
 * @param {{pid: string, defaults: object}} options
 */
export function newTask({ pid, defaults }) {
  return baseModel('task', itemDefaults(defaults), pid);
}

/**
 * Builds the editor model from the JSON of an event or task `view` request.
 * @param {object} view
 * @param {object} defaults preferences `defaults` object
 */
export function modelFromView(view, defaults) {
  const kind = view.component === 'vtodo' ? 'task' : 'event';
  const model = baseModel(kind, itemDefaults(defaults), view.pid);
  model.isNew = false;
  model.id = view.id;
  model.occurrenceId = view.occurrenceId ?? '';
  model.calendarName = view.calendar ?? '';
  model.summary = view.summary ?? '';
  model.location = view.location ?? '';
  model.comment = view.comment ?? '';
  model.categories = Array.isArray(view.categories) ? [...view.categories] : [];
  model.classification = lower(view.classification, model.classification);
  model.priority = Number(view.priority) || 0;
  model.status = lower(view.status, 'not-specified');
  model.isAllDay = Boolean(Number(view.isAllDay));
  model.isTransparent = Boolean(Number(view.isTransparent));
  model.attendees = (view.attendees ?? []).map(attendeeFromView);
  model.alarm = alarmFromView(view.alarm);
  model.repeat = repeatFromView(view.repeat);
  model.attachUrls = (view.attachUrls ?? []).map((item) => ({ value: String(item.value ?? '') }));
  model.sendAppointmentNotifications = view.sendAppointmentNotifications === undefined ? 1 : Number(view.sendAppointmentNotifications);
  model.userHasRSVP = Boolean(Number(view.userHasRSVP));
  model.reply = REPLY_NAMES[Number(view.reply)] ?? 'needs-action';
  model.isEditable = Boolean(Number(view.isEditable));
  model.isErasable = Boolean(Number(view.isErasable));
  model.organizer = view.organizer ?? null;
  model.createdBy = view.createdBy ?? '';
  model.percentComplete = Number(view.percentComplete) || 0;
  const start = parseViewDate(view.startDate);
  const end = parseViewDate(view.endDate);
  const due = parseViewDate(view.dueDate);
  const completed = parseViewDate(view.completedDate);
  if (start) {
    model.startDate = isoDay(start.date);
    model.startTime = model.isAllDay || (kind === 'task' && !view.localizedStartTime) ? '' : start.time;
  }
  if (end) {
    model.endDate = isoDay(end.date);
    model.endTime = model.isAllDay ? '' : end.time;
  }
  if (due) {
    model.dueDate = isoDay(due.date);
    model.dueTime = view.localizedDueTime ? due.time : '';
  }
  if (completed) model.completedDate = isoDay(completed.date);
  return model;
}

/** Minutes between start and end of an event model, or null when the dates are not valid. */
export function durationMinutes(model) {
  const range = eventRange(model);
  return range ? range.end - range.start : null;
}

/** Start and end as wall minutes; all-day events span whole days and end after the last day. */
export function eventRange(model) {
  const startDay = parseDay(model.startDate);
  const endDay = parseDay(model.endDate);
  if (!startDay || !endDay) return null;
  if (model.isAllDay) return { start: dayStartMinutes(startDay), end: dayStartMinutes(addDays(endDay, 1)) };
  if (!parseTime(model.startTime) || !parseTime(model.endTime)) return null;
  return { start: wallFromParts(startDay, model.startTime), end: wallFromParts(endDay, model.endTime) };
}

/**
 * Moves the start and keeps the duration, as SOGo's editor does when the start changes. The editor passes the length to
 * keep, because a model whose start is half typed has none.
 */
export function moveStart(model, startDate, startTime, duration = durationMinutes(model)) {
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
export function setAllDay(model, allDay, defaults) {
  const next = { ...model, isAllDay: allDay };
  if (allDay) {
    next.startTime = '';
    next.endTime = '';
    return next;
  }
  const settings = itemDefaults(defaults);
  const start = parseDay(next.startDate);
  next.startTime = settings.dayStart;
  if (start) {
    const end = partsFromWall(wallFromParts(start, settings.dayStart) + DEFAULT_EVENT_MINUTES);
    next.endDate = isoDay(end.date);
    next.endTime = end.time;
  }
  return next;
}

/**
 * Validates an editor model.
 * @returns {Record<string, string>} message per field key; empty when valid
 */
export function validateModel(model) {
  const errors = {};
  if (model.summary.trim() === '') errors.summary = 'Give it a title.';
  if (model.kind === 'event') {
    const range = eventRange(model);
    if (!parseDay(model.startDate) || !parseDay(model.endDate)) errors.dates = 'Enter a valid start and end date.';
    else if (!model.isAllDay && (!parseTime(model.startTime) || !parseTime(model.endTime))) errors.dates = 'Enter a valid start and end time.';
    else if (range && range.end < range.start) errors.dates = 'The end cannot be before the start.';
  } else {
    if (model.startDate && !parseDay(model.startDate)) errors.dates = 'Enter a valid start date.';
    else if (model.dueDate && !parseDay(model.dueDate)) errors.dates = 'Enter a valid due date.';
    else if (model.startTime && !parseTime(model.startTime)) errors.dates = 'Enter a valid start time.';
    else if (model.dueTime && !parseTime(model.dueTime)) errors.dates = 'Enter a valid due time.';
    else if (model.startDate && model.dueDate && wallFromParts(parseDay(model.dueDate), model.dueTime || '23:59') < wallFromParts(parseDay(model.startDate), model.startTime || '00:00')) {
      errors.dates = 'The due date cannot be before the start date.';
    }
    if (!(Number(model.percentComplete) >= 0 && Number(model.percentComplete) <= 100)) errors.percent = 'Percent complete must be between 0 and 100.';
  }
  const badAttendee = model.attendees.find((attendee) => !isValidEmail(attendee.email));
  if (badAttendee) errors.attendees = `"${badAttendee.email}" is not a valid email address.`;
  if (model.alarm.enabled) {
    if (!Number.isInteger(Number(model.alarm.quantity)) || Number(model.alarm.quantity) < 0) errors.alarm = 'The reminder needs a whole number of zero or more.';
    else if (model.kind === 'task' && !model.startDate && !model.dueDate) errors.alarm = 'A task needs a start or due date to have a reminder.';
    else if (model.kind === 'task' && model.alarm.relation === 'START' && !model.startDate) errors.alarm = 'This task has no start date, so the reminder must be relative to the due date.';
    else if (model.kind === 'task' && model.alarm.relation === 'END' && !model.dueDate) errors.alarm = 'This task has no due date, so the reminder must be relative to the start date.';
  }
  const badUrl = model.attachUrls.find((item) => item.value.trim() !== '' && !isWebUrl(item.value));
  if (badUrl) errors.urls = `"${badUrl.value}" is not a valid web address.`;
  const priority = Number(model.priority);
  if (!Number.isInteger(priority) || priority < 0 || priority > PRIORITY_MAX) errors.priority = 'Priority is a number from 0 to 9.';
  if (model.kind === 'event' && model.repeat.frequency !== 'never') {
    const [problem] = validateRepeat(model.repeat, model.endDate);
    if (problem && !model.occurrenceId) errors.repeat = problem;
  }
  return errors;
}

function isWebUrl(text) {
  try {
    const url = new URL(String(text).trim());
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Builds the body for the save request.
 * @param {object} model editor model
 * @param {{ignoreConflicts?: boolean, removeAttendees?: string[]}} [extra]
 */
export function buildSavePayload(model, extra = {}) {
  const payload = {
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
  };
  if (model.status !== 'not-specified') payload.status = model.status;
  if (model.kind === 'event') {
    payload.isAllDay = model.isAllDay ? 1 : 0;
    payload.isTransparent = model.isTransparent ? 1 : 0;
    payload.startDate = model.startDate;
    payload.startTime = model.isAllDay ? '' : model.startTime;
    payload.endDate = model.endDate;
    payload.endTime = model.isAllDay ? '' : model.endTime;
    payload.alarm = alarmToPayload(model, true);
    const repeat = model.occurrenceId ? undefined : repeatToPayload(model.repeat);
    if (repeat) payload.repeat = repeat;
  } else {
    payload.startDate = model.startDate;
    payload.startTime = model.startDate ? model.startTime : '';
    payload.dueDate = model.dueDate;
    payload.dueTime = model.dueDate ? model.dueTime : '';
    payload.percentComplete = Number(model.percentComplete);
    payload.completedDate = model.status === 'completed' ? model.completedDate : '';
    payload.alarm = alarmToPayload(model, Boolean(model.startDate || model.dueDate));
  }
  if (extra.ignoreConflicts) payload.ignoreConflicts = 1;
  if (extra.removeAttendees?.length) payload.removeAttendees = extra.removeAttendees;
  return payload;
}

/**
 * Body for rsvpAppointment (UIxAppointmentEditor.m rsvpAction; js/Scheduler/Component.service.js $reply).
 * @param {'accepted'|'declined'|'tentative'|'delegated'} reply
 */
export function buildRsvpPayload(model, reply, delegatedTo = '') {
  const payload = { reply: REPLY_CODES[reply], classification: model.classification };
  if (reply === 'delegated') payload.delegatedTo = delegatedTo.trim();
  payload.alarm = model.alarm.enabled
    ? {
        action: model.alarm.action,
        quantity: Number(model.alarm.quantity),
        unit: model.alarm.unit,
        reference: model.alarm.reference,
        relation: model.alarm.relation,
      }
    : {};
  return payload;
}

/**
 * Marks a task as completed now: status completed, 100 percent, completion date set (Component.service.js markAsCompleted).
 * @param {object} model task model
 * @param {string} today "YYYY-MM-DD" in the user's time zone
 */
export function markCompleted(model, today) {
  return { ...model, status: 'completed', percentComplete: 100, completedDate: today };
}

/**
 * Start time for a new event made with the "New event" button: the next half hour when the day is today,
 * otherwise the start of the working day.
 * @param {{isToday: boolean, nowMinutes: number, dayStart: number}} options minutes after midnight
 */
export function suggestStart({ isToday, nowMinutes, dayStart }) {
  const HALF_HOUR = 30;
  const MAX_START = 23 * 60;
  if (!isToday) return partsFromWall(dayStart).time;
  const next = Math.ceil((nowMinutes + 1) / HALF_HOUR) * HALF_HOUR;
  return partsFromWall(Math.min(next, MAX_START)).time;
}
