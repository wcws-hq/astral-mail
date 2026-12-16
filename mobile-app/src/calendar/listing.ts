/**
 * Parsers for SOGo's event listing responses (UI/Scheduler/UIxCalListingActions.m): eventsblocks and eventslist.
 * Rows are arrays aligned with a `fields` list; this module turns them into objects. Tasks and alarms are not read.
 * Port of web/js/views/calendar/listing.js.
 */
import { wallMinutes } from './dates';

const SECONDS_PER_MINUTE = 60;
const CLASSIFICATIONS = ['public', 'private', 'confidential'];

/** Event status codes in listings: 0 cancelled, 1 normal, 2 tentative (UIxCalListingActions.m). */
const EVENT_STATUS = ['cancelled', 'confirmed', 'tentative'];

export interface CalendarEvent {
  id: string;
  /** The calendar the event is in. */
  pid: string;
  occurrenceId: string | null;
  /** Unique per calendar, event and occurrence. */
  key: string;
  calendarName: string;
  status: string;
  opaque: boolean;
  title: string;
  /** Wall minutes, see dates.ts. All-day events are on whole days, `endWall` is exclusive. */
  startWall: number;
  endWall: number;
  allDay: boolean;
  location: string;
  classification: string;
  categories: string[];
  priority: number;
  partmails: string[];
  partstates: string[];
  owner: string;
  recurring: boolean;
  isException: boolean;
  viewable: boolean;
  editable: boolean;
  erasable: boolean;
  ownerIsOrganizer: boolean;
  description: string;
  userState: string;
  /** Epoch seconds of the next alarm (c_nextalarm), null when there is none. */
  nextAlarm: number | null;
}

type Row = Record<string, unknown>;

function zip(fields: unknown, row: unknown): Row {
  const record: Row = {};
  const names = Array.isArray(fields) ? fields : [];
  const values = Array.isArray(row) ? row : [];
  names.forEach((field, index) => {
    record[String(field)] = values[index];
  });
  return record;
}

function list(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string' && item !== '');
  return typeof value === 'string' && value !== '' ? value.split(',') : [];
}

/** Epoch seconds as a number, or null when missing. */
function epoch(value: unknown): number | null {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

/**
 * Normalises one event record. All-day events are stored as GMT midnight with an end of "exclusive end
 * minus one second" (iCalEntityObject+SOGo.m quickRecordDateAsNumber), so they are read in GMT, not in the user's zone.
 */
function normalizeEvent(record: Row, timeZone: string): CalendarEvent {
  const allDay = Boolean(Number(record.c_isallday));
  const start = epoch(record.c_startdate) ?? 0;
  const end = epoch(record.c_enddate) ?? start;
  const startWall = allDay ? Math.floor(start / SECONDS_PER_MINUTE) : wallMinutes(start, timeZone);
  const endWall = allDay
    ? Math.floor((Math.max(end, start + 1) - 1) / SECONDS_PER_MINUTE) + 1
    : wallMinutes(end, timeZone);
  const occurrenceId = record.c_recurrence_id ? String(record.c_recurrence_id) : null;
  return {
    id: String(record.c_name),
    pid: String(record.c_folder),
    occurrenceId,
    key: `${String(record.c_folder)}/${String(record.c_name)}/${occurrenceId ?? ''}`,
    calendarName: String(record.calendarName ?? ''),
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
    partmails: list(record.c_partmails),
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
    nextAlarm: epoch(record.c_nextalarm),
  };
}

interface BlocksView {
  eventsFields?: unknown;
  events?: unknown[];
}

/** Events from an eventsblocks response, which is an array with one object per calendar column (a single one except for the multicolumn day view). */
export function parseEventsBlocks(response: unknown, timeZone: string): CalendarEvent[] {
  const views = Array.isArray(response) ? (response as (BlocksView | null)[]) : [];
  const seen = new Set<string>();
  const events: CalendarEvent[] = [];
  for (const view of views) {
    for (const row of view?.events ?? []) {
      const event = normalizeEvent(zip(view?.eventsFields, row), timeZone);
      if (seen.has(event.key)) continue;
      seen.add(event.key);
      events.push(event);
    }
  }
  return events;
}

interface ListResponse {
  fields?: unknown;
  events?: Record<string, { days?: Record<string, { events?: unknown[] } | null> } | null>;
}

/** Events from an eventslist response: months, then days, then rows. Sorted by start, then title. */
export function parseEventsList(response: unknown, timeZone: string): CalendarEvent[] {
  const data = (response ?? {}) as ListResponse;
  const events: CalendarEvent[] = [];
  for (const month of Object.values(data.events ?? {})) {
    for (const day of Object.values(month?.days ?? {})) {
      for (const row of day?.events ?? []) events.push(normalizeEvent(zip(data.fields, row), timeZone));
    }
  }
  return events.sort((a, b) => a.startWall - b.startWall || a.title.localeCompare(b.title));
}
