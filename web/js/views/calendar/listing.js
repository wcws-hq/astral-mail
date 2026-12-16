/**
 * Parsers for SOGo's listing responses (UI/Scheduler/UIxCalListingActions.m): eventsblocks, eventslist,
 * taskslist and alarmslist. Rows are arrays aligned with a `fields` list; this module turns them into objects.
 */
import { wallMinutes } from './dates.js';

const SECONDS_PER_MINUTE = 60;
const CLASSIFICATIONS = ['public', 'private', 'confidential'];

/** Event status codes in listings: 0 cancelled, 1 normal, 2 tentative (UIxCalListingActions.m). */
const EVENT_STATUS = { 0: 'cancelled', 1: 'confirmed', 2: 'tentative' };
/** In taskslist rows the server has already replaced the c_status code with one of these names. */
const TASK_STATUSES = ['needs-action', 'in-process', 'completed', 'cancelled'];

function zip(fields, row) {
  const record = {};
  fields.forEach((field, index) => {
    record[field] = row[index];
  });
  return record;
}

function list(value) {
  if (Array.isArray(value)) return value.filter((item) => typeof item === 'string' && item !== '');
  return typeof value === 'string' && value !== '' ? value.split(',') : [];
}

/** Epoch seconds as a number, or null when missing. */
function epoch(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

/**
 * Normalises one event record. All-day events are stored as GMT midnight with an end of "exclusive end
 * minus one second" (iCalEntityObject+SOGo.m quickRecordDateAsNumber), so they are read in GMT, not in the user's zone.
 */
function normalizeEvent(record, timeZone) {
  const allDay = Boolean(Number(record.c_isallday));
  const start = epoch(record.c_startdate) ?? 0;
  const end = epoch(record.c_enddate) ?? start;
  const startWall = allDay ? Math.floor(start / SECONDS_PER_MINUTE) : wallMinutes(start, timeZone);
  const endWall = allDay ? Math.floor((Math.max(end, start + 1) - 1) / SECONDS_PER_MINUTE) + 1 : wallMinutes(end, timeZone);
  const occurrenceId = record.c_recurrence_id ? String(record.c_recurrence_id) : null;
  const partmails = list(record.c_partmails);
  return {
    kind: 'event',
    id: String(record.c_name),
    pid: String(record.c_folder),
    occurrenceId,
    key: `${record.c_folder}/${record.c_name}/${occurrenceId ?? ''}`,
    calendarName: record.calendarName ?? '',
    status: EVENT_STATUS[Number(record.c_status)] ?? 'confirmed',
    opaque: Boolean(Number(record.c_isopaque ?? 1)),
    title: String(record.c_title ?? ''),
    startWall,
    endWall,
    allDay,
    location: String(record.c_location ?? ''),
    classification: CLASSIFICATIONS[Number(record.c_classification)] ?? 'public',
    categories: list(record.c_category),
    priority: Number(record.c_priority) || 0,
    partmails,
    partstates: list(record.c_partstates),
    owner: String(record.c_owner ?? ''),
    recurring: Boolean(Number(record.c_iscycle)),
    isException: Boolean(Number(record.isException)),
    viewable: record.viewable === undefined ? true : Boolean(Number(record.viewable)),
    editable: Boolean(Number(record.editable)),
    erasable: Boolean(Number(record.erasable)),
    ownerIsOrganizer: Boolean(Number(record.ownerIsOrganizer)),
    description: String(record.c_description ?? ''),
    userState: typeof record.userState === 'string' ? record.userState : '',
  };
}

/** Events from an eventsblocks response, which is an array with one object per calendar column (a single one except for the multicolumn day view). */
export function parseEventsBlocks(response, timeZone) {
  const views = Array.isArray(response) ? response : [];
  const seen = new Set();
  const events = [];
  for (const view of views) {
    for (const row of view?.events ?? []) {
      const event = normalizeEvent(zip(view.eventsFields, row), timeZone);
      if (seen.has(event.key)) continue;
      seen.add(event.key);
      events.push(event);
    }
  }
  return events;
}

/** Events from an eventslist response: months, then days, then rows. Days are in the order the server sorted them. */
export function parseEventsList(response, timeZone) {
  const fields = response?.fields ?? [];
  const events = [];
  for (const month of Object.values(response?.events ?? {})) {
    for (const day of Object.values(month?.days ?? {})) {
      for (const row of day?.events ?? []) events.push(normalizeEvent(zip(fields, row), timeZone));
    }
  }
  return events.sort((a, b) => a.startWall - b.startWall || a.title.localeCompare(b.title));
}

/** Normalises one task record from taskslist. The server has already replaced c_status with a status name. */
function normalizeTask(record, timeZone) {
  const start = epoch(record.c_startdate);
  const due = epoch(record.c_enddate);
  return {
    kind: 'task',
    id: String(record.c_name),
    pid: String(record.c_folder),
    occurrenceId: record.c_recurrence_id ? String(record.c_recurrence_id) : null,
    calendarName: record.calendarName ?? '',
    status: TASK_STATUSES.includes(record.c_status) ? record.c_status : 'needs-action',
    flag: typeof record.status === 'string' ? record.status : '',
    title: String(record.c_title ?? ''),
    startWall: start === null ? null : wallMinutes(start, timeZone),
    dueWall: due === null ? null : wallMinutes(due, timeZone),
    classification: CLASSIFICATIONS[Number(record.c_classification)] ?? 'public',
    location: String(record.c_location ?? ''),
    categories: list(record.c_category),
    priority: Number(record.c_priority) || 0,
    editable: Boolean(Number(record.editable)),
    erasable: Boolean(Number(record.erasable)),
    recurring: Boolean(Number(record.c_iscycle)),
    description: String(record.c_description ?? ''),
    dueLabel: typeof record.formatted_enddate === 'string' ? record.formatted_enddate : '',
  };
}

/**
 * Tasks from a taskslist response. Quirk of tasksListAction (UIxCalListingActions.m): the server replaces
 * the c_status code by its name and appends the status class ("completed", "overdue", "duetoday",
 * "duelater") under the field named `status`, followed by formatted_enddate.
 */
export function parseTasksList(response, timeZone) {
  const fields = response?.fields ?? [];
  return (response?.tasks ?? []).map((row) => normalizeTask(zip(fields, row), timeZone));
}

/** Alarms from alarmslist as [{folder, name, at}] with `at` in epoch seconds, soonest first. */
export function parseAlarms(response) {
  const fields = response?.fields ?? ['c_folder', 'c_name', 'c_nextalarm'];
  return (response?.alarms ?? [])
    .map((row) => zip(fields, row))
    .map((record) => ({ folder: String(record.c_folder), name: String(record.c_name), at: Number(record.c_nextalarm) }))
    .filter((alarm) => Number.isFinite(alarm.at))
    .sort((a, b) => a.at - b.at);
}
