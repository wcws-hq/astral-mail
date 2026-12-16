/**
 * In-memory stand-ins for the two sides of calendar sync, for the tests: a SOGo server behind the plain functions of
 * src/calendar/api.ts (its JSON is the real listing and view format, so the real parsers run) and a phone calendar
 * database behind the store interface.
 */
import { civil } from '@/calendar/dates';
import type { EventView } from '@/calendar/event-model';
import { ApiError } from '@/core/errors';
import { SyncError, type PermissionState } from '../feature';
import type { CalendarMapping } from './native';
import type { RemoteApi } from './remote';
import type { CalendarStore, StoreCalendar, StoreEvent, StoreEventData, StoreEventPatch } from './store';
import { epochToWall, shiftDay, wallToEpoch, type Platform } from './time';

interface FakeAlarm {
  action: string;
  quantity: number;
  unit: string;
  reference: string;
  relation: string;
}

export interface FakeEvent {
  pid: string;
  id: string;
  title: string;
  location: string;
  comment: string;
  allDay: boolean;
  /** Wall time in the server zone; all-day: the first and the last day. */
  start: string;
  end: string;
  alarm: FakeAlarm | null;
  transparent: boolean;
  attendees: { name: string; email: string; role: string; partstat: string }[];
  categories: string[];
  classification: string;
  editable: boolean;
  viewable: boolean;
  /** SOGo status code of the listing: 0 cancelled, 1 confirmed, 2 tentative. */
  status: number;
  nextAlarm: number | null;
  userState: string;
  /** Wall starts of the occurrences of a repeating event, each as long as the event. */
  occurrences: string[] | null;
  overrides: Record<
    string,
    Partial<Pick<FakeEvent, 'title' | 'location' | 'comment' | 'start' | 'end' | 'transparent'>>
  >;
  rev: number;
}

interface FakeCalendar {
  id: string;
  name: string;
  color: string;
  active: boolean;
  owner: string;
  canCreate: boolean;
  web?: boolean;
}

export const NOW = Date.UTC(2030, 5, 10, 10, 0, 0);
export const SERVER_ZONE = 'Europe/Berlin';

const FIELDS = [
  'c_name',
  'c_folder',
  'calendarName',
  'c_status',
  'c_isopaque',
  'c_title',
  'c_startdate',
  'c_enddate',
  'c_location',
  'c_isallday',
  'c_classification',
  'c_category',
  'c_priority',
  'c_partmails',
  'c_partstates',
  'c_owner',
  'c_iscycle',
  'c_nextalarm',
  'c_recurrence_id',
  'isException',
  'viewable',
  'editable',
  'erasable',
  'ownerIsOrganizer',
  'c_description',
  'userState',
] as const;
const CLASSES = ['PUBLIC', 'PRIVATE', 'CONFIDENTIAL'];
const MS = 1000;

export function fakeEvent(partial: Partial<FakeEvent> & Pick<FakeEvent, 'id' | 'title' | 'start' | 'end'>): FakeEvent {
  return {
    pid: 'personal',
    location: '',
    comment: '',
    allDay: false,
    alarm: null,
    transparent: false,
    attendees: [],
    categories: [],
    classification: 'PUBLIC',
    editable: true,
    viewable: true,
    status: 1,
    nextAlarm: null,
    userState: '',
    occurrences: null,
    overrides: {},
    rev: 1,
    ...partial,
  };
}

const occurrenceIdOf = (start: string): string => `occurence${wallToEpoch(start, SERVER_ZONE) / MS}`;

/** The occurrences a repeat payload stands for, over a year (daily and weekly rules, which is all the tests use). */
function expand(start: string, repeat: NonNullable<Parameters<RemoteApi['saveItem']>[1]['repeat']>): string[] {
  const time = start.slice(10);
  const first = start.slice(0, 10);
  const weekdays = (repeat.days ?? []).map((entry) => entry.day);
  const codes = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
  const result: string[] = [];
  for (let offset = 0; offset < 400; offset += 1) {
    const day = shiftDay(first, offset);
    const weekday = codes[civilWeekday(day)] ?? '';
    const interval = repeat.interval ?? 1;
    const hit =
      repeat.frequency === 'daily'
        ? offset % interval === 0
        : Math.floor(offset / 7) % interval === 0 &&
          (weekdays.length === 0 ? offset % 7 === 0 : weekdays.includes(weekday));
    if (!hit) continue;
    if (repeat.until !== undefined && day > repeat.until) break;
    if (repeat.count !== undefined && result.length >= repeat.count) break;
    result.push(`${day}${time}`);
  }
  return result;
}

function civilWeekday(day: string): number {
  return civil(Number(day.slice(0, 4)), Number(day.slice(5, 7)), Number(day.slice(8, 10))).getUTCDay();
}

interface SavedCall {
  pid: string;
  id: string;
  occurrenceId: string;
  isNew: boolean;
  payload: Parameters<RemoteApi['saveItem']>[1];
}

/** SOGo as far as calendar sync talks to it. */
export class FakeServer {
  readonly events: FakeEvent[] = [];
  calendars: FakeCalendar[] = [
    { id: 'personal', name: 'Personal', color: '#8653ED', active: true, owner: 'me', canCreate: true },
  ];
  readonly saves: SavedCall[] = [];
  readonly deletes: string[] = [];
  readonly fetches: string[] = [];
  /** The next save without ignoreConflicts is refused with 409. */
  conflictOnce = false;
  /** Fails the save of an event with this title (the answer is the error to fail with). */
  failSave: ((title: string) => Error | null) | null = null;
  /** Fails the list of calendars. */
  failCalendars: Error | null = null;
  private counter = 0;

  /** The functions of src/calendar/api.ts the sync uses. */
  readonly api: RemoteApi & { fetchCalendars: () => Promise<unknown> } = {
    fetchCalendars: () =>
      this.failCalendars
        ? Promise.reject(this.failCalendars)
        : Promise.resolve({
            calendars: this.calendars.map((calendar) => ({
              id: calendar.id,
              name: calendar.name,
              color: calendar.color,
              active: calendar.active ? 1 : 0,
              owner: calendar.owner,
              isWebCalendar: calendar.web === true ? 1 : 0,
              acls: { objectCreator: calendar.canCreate ? 1 : 0, objectEraser: calendar.canCreate ? 1 : 0 },
            })),
          }),
    fetchEventsBlocks: (_view, first, last) => Promise.resolve(this.blocks(civilKey(first), civilKey(last))),
    fetchItem: (pid, id, occurrenceId) => this.view(pid, id, occurrenceId ?? null),
    newGuid: (pid) => {
      this.counter += 1;
      const calendar = this.calendars.find((entry) => entry.id === pid);
      return Promise.resolve({ id: `new${this.counter}.ics`, pid: calendar?.canCreate === true ? pid : 'personal' });
    },
    saveItem: (model, payload) => this.save(model, payload),
    deleteItem: (pid, id, occurrenceId) => this.remove(pid, id, occurrenceId ?? null),
  };

  preferences(): { defaults: Record<string, unknown>; settings: Record<string, unknown> } {
    return { defaults: { SOGoTimeZone: SERVER_ZONE, SOGoCalendarDefaultReminder: 'NONE' }, settings: {} };
  }

  add(event: FakeEvent): FakeEvent {
    this.events.push(event);
    return event;
  }

  find(pid: string, id: string): FakeEvent | undefined {
    return this.events.find((event) => event.pid === pid && event.id === id);
  }

  /** Another client edits an event. */
  edit(pid: string, id: string, patch: Partial<FakeEvent>): void {
    const event = this.must(pid, id);
    Object.assign(event, patch, { rev: event.rev + 1 });
  }

  /** Another client deletes an event. */
  delete(pid: string, id: string): void {
    this.events.splice(this.events.indexOf(this.must(pid, id)), 1);
  }

  private must(pid: string, id: string): FakeEvent {
    const event = this.find(pid, id);
    if (!event) throw new ApiError(404, 'not_found', 'No such event.');
    return event;
  }

  private calendarOf(pid: string): FakeCalendar {
    const calendar = this.calendars.find((entry) => entry.id === pid);
    if (!calendar) throw new ApiError(404, 'not_found', 'No such calendar.');
    return calendar;
  }

  private starts(event: FakeEvent): { occurrenceId: string | null; start: string; end: string; overridden: boolean }[] {
    if (event.occurrences === null)
      return [{ occurrenceId: null, start: event.start, end: event.end, overridden: false }];
    const length = wallToEpoch(event.end, SERVER_ZONE) - wallToEpoch(event.start, SERVER_ZONE);
    return event.occurrences.map((start) => {
      const occurrenceId = occurrenceIdOf(start);
      const override = event.overrides[occurrenceId];
      const end = epochToWallPlus(start, length);
      return {
        occurrenceId,
        start: override?.start ?? start,
        end: override?.end ?? end,
        overridden: override !== undefined,
      };
    });
  }

  private blocks(first: string, last: string): unknown {
    const rows: unknown[] = [];
    for (const event of this.events) {
      const calendar = this.calendarOf(event.pid);
      if (!calendar.active) continue;
      for (const instance of this.starts(event)) {
        const startDay = instance.start.slice(0, 10);
        const endDay = instance.end.slice(0, 10);
        if (endDay.replaceAll('-', '') < first || startDay.replaceAll('-', '') > last) continue;
        const override = instance.occurrenceId === null ? undefined : event.overrides[instance.occurrenceId];
        rows.push(this.row(event, calendar, instance, override));
      }
    }
    return [{ eventsFields: FIELDS, events: rows }];
  }

  private row(
    event: FakeEvent,
    calendar: FakeCalendar,
    instance: { occurrenceId: string | null; start: string; end: string; overridden: boolean },
    override: Partial<FakeEvent> | undefined,
  ): unknown[] {
    const startEpoch = event.allDay
      ? Date.UTC(...ymd(instance.start)) / MS
      : wallToEpoch(instance.start, SERVER_ZONE) / MS;
    const endEpoch = event.allDay
      ? Date.UTC(...ymd(shiftDay(instance.end.slice(0, 10), 1))) / MS - 1
      : wallToEpoch(instance.end, SERVER_ZONE) / MS;
    const values: Record<(typeof FIELDS)[number], unknown> = {
      c_name: event.id,
      c_folder: event.pid,
      calendarName: calendar.name,
      c_status: event.status,
      c_isopaque: (override?.transparent ?? event.transparent) ? 0 : 1,
      c_title: override?.title ?? event.title,
      c_startdate: startEpoch,
      c_enddate: endEpoch,
      c_location: override?.location ?? event.location,
      c_isallday: event.allDay ? 1 : 0,
      c_classification: CLASSES.indexOf(event.classification),
      c_category: event.categories,
      c_priority: 0,
      c_partmails: event.attendees.map((entry) => entry.email),
      c_partstates: event.attendees.map((entry) => entry.partstat),
      c_owner: calendar.owner,
      c_iscycle: event.occurrences === null ? 0 : 1,
      c_nextalarm: event.nextAlarm,
      c_recurrence_id: instance.occurrenceId,
      isException: instance.overridden ? 1 : 0,
      viewable: event.viewable ? 1 : 0,
      editable: event.editable ? 1 : 0,
      erasable: 1,
      ownerIsOrganizer: 1,
      c_description: override?.comment ?? event.comment,
      userState: event.userState,
    };
    return FIELDS.map((field) => values[field]);
  }

  private view(pid: string, id: string, occurrenceId: string | null): Promise<EventView> {
    this.fetches.push(occurrenceId === null ? `${pid}/${id}` : `${pid}/${id}#${occurrenceId}`);
    const event = this.find(pid, id);
    if (!event) return Promise.reject(new ApiError(404, 'not_found', 'No such event.'));
    let instance = this.starts(event)[0];
    if (occurrenceId !== null) {
      instance = this.starts(event).find((entry) => entry.occurrenceId === occurrenceId);
      if (!instance) return Promise.reject(new ApiError(404, 'not_found', 'Unknown occurrence.'));
    }
    if (!instance) return Promise.reject(new ApiError(404, 'not_found', 'No such event.'));
    const override = occurrenceId === null ? undefined : event.overrides[occurrenceId];
    const view: EventView = {
      pid,
      calendar: this.calendarOf(pid).name,
      id,
      summary: override?.title ?? event.title,
      location: override?.location ?? event.location,
      comment: override?.comment ?? event.comment,
      categories: event.categories,
      classification: event.classification,
      priority: 0,
      status: 'confirmed',
      isAllDay: event.allDay ? 1 : 0,
      isTransparent: (override?.transparent ?? event.transparent) ? 1 : 0,
      attendees: event.attendees,
      isEditable: event.editable ? 1 : 0,
      isErasable: 1,
      startDate: instance.start.length === 10 ? `${instance.start}T00:00:00+00:00` : `${instance.start}:00+00:00`,
      endDate: instance.end.length === 10 ? `${instance.end}T00:00:00+00:00` : `${instance.end}:00+00:00`,
    };
    if (event.alarm) view.alarm = event.alarm;
    if (occurrenceId !== null) view.occurrenceId = occurrenceId;
    return Promise.resolve(view);
  }

  private save(
    model: Parameters<RemoteApi['saveItem']>[0],
    payload: Parameters<RemoteApi['saveItem']>[1],
  ): Promise<unknown> {
    this.saves.push({ pid: model.pid, id: model.id, occurrenceId: model.occurrenceId, isNew: model.isNew, payload });
    const failure = this.failSave?.(payload.summary) ?? null;
    if (failure) return Promise.reject(failure);
    if (this.conflictOnce && payload.ignoreConflicts !== 1) {
      this.conflictOnce = false;
      return Promise.reject(new ApiError(409, 'conflict', 'The time conflicts with another event.'));
    }
    const calendar = this.calendarOf(model.pid);
    const times = {
      start: payload.isAllDay === 1 ? payload.startDate : `${payload.startDate}T${payload.startTime}`,
      end: payload.isAllDay === 1 ? payload.endDate : `${payload.endDate}T${payload.endTime}`,
    };
    const alarm = payload.alarm.action === undefined ? null : (payload.alarm as FakeAlarm);
    if (model.isNew) {
      if (!calendar.canCreate) return Promise.reject(new ApiError(403, 'forbidden', 'Insufficient rights.'));
      const event = fakeEvent({
        pid: model.pid,
        id: model.id,
        title: payload.summary,
        location: payload.location,
        comment: payload.comment,
        allDay: payload.isAllDay === 1,
        alarm,
        transparent: payload.isTransparent === 1,
        categories: payload.categories,
        classification: payload.classification,
        ...times,
      });
      if (payload.repeat) event.occurrences = expand(times.start, payload.repeat);
      this.events.push(event);
      return Promise.resolve(null);
    }
    const event = this.find(model.pid, model.id);
    if (!event) return Promise.reject(new ApiError(404, 'not_found', 'No such event.'));
    if (!event.editable || !calendar.canCreate)
      return Promise.reject(new ApiError(403, 'forbidden', 'Insufficient rights.'));
    const common = {
      title: payload.summary,
      location: payload.location,
      comment: payload.comment,
      transparent: payload.isTransparent === 1,
    };
    if (model.occurrenceId) {
      event.overrides[model.occurrenceId] = { ...common, ...times };
    } else {
      Object.assign(event, common, times, { allDay: payload.isAllDay === 1, alarm });
    }
    event.rev += 1;
    return Promise.resolve(null);
  }

  private remove(pid: string, id: string, occurrenceId: string | null): Promise<unknown> {
    this.deletes.push(occurrenceId === null ? `${pid}/${id}` : `${pid}/${id}#${occurrenceId}`);
    const event = this.find(pid, id);
    if (!event) return Promise.reject(new ApiError(404, 'not_found', 'No such event.'));
    if (!event.editable || !this.calendarOf(pid).canCreate)
      return Promise.reject(new ApiError(403, 'forbidden', 'Insufficient rights.'));
    if (occurrenceId === null) {
      this.events.splice(this.events.indexOf(event), 1);
    } else {
      event.occurrences = (event.occurrences ?? []).filter((start) => occurrenceIdOf(start) !== occurrenceId);
    }
    return Promise.resolve(null);
  }
}

function ymd(day: string): [number, number, number] {
  return [Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))];
}

const civilKey = (date: Date): string => date.toISOString().slice(0, 10).replaceAll('-', '');

const epochToWallPlus = (start: string, lengthMs: number): string =>
  epochToWall(wallToEpoch(start, SERVER_ZONE) + lengthMs, SERVER_ZONE);

/** The phone's calendar database. Every change the sync makes is logged in `log`. */
export class FakeStore implements CalendarStore {
  readonly platform: Platform;
  readonly zone: string;
  access: PermissionState = 'granted';
  hasLocalSource = true;
  readonly calendars = new Map<string, StoreCalendar>();
  readonly events = new Map<string, StoreEvent>();
  readonly log: string[] = [];
  private counter = 0;

  constructor(platform: Platform = 'ios', zone = 'America/New_York') {
    this.platform = platform;
    this.zone = zone;
    this.calendars.set('icloud', { id: 'icloud', title: 'Home', color: '#112233', local: false });
  }

  deviceTimeZone(): string {
    return this.zone;
  }

  permission(): Promise<PermissionState> {
    return Promise.resolve(this.access);
  }

  requestPermission(): Promise<boolean> {
    this.access = 'granted';
    return Promise.resolve(true);
  }

  listCalendars(): Promise<StoreCalendar[]> {
    return Promise.resolve([...this.calendars.values()].map((calendar) => ({ ...calendar })));
  }

  createCalendar(input: { title: string; color: string }): Promise<string> {
    if (!this.hasLocalSource) return Promise.reject(new SyncError('no-local-source', 'No local source.'));
    this.counter += 1;
    const id = `cal${this.counter}`;
    this.calendars.set(id, { id, title: input.title, color: input.color, local: true });
    this.log.push(`createCalendar ${input.title}`);
    return Promise.resolve(id);
  }

  updateCalendar(id: string, patch: { title?: string; color?: string }): Promise<void> {
    const calendar = this.calendars.get(id);
    if (calendar) this.calendars.set(id, { ...calendar, ...patch });
    this.log.push(`updateCalendar ${id}`);
    return Promise.resolve();
  }

  deleteCalendar(id: string): Promise<void> {
    this.calendars.delete(id);
    for (const [eventId, event] of this.events) if (event.calendarId === id) this.events.delete(eventId);
    this.log.push(`deleteCalendar ${id}`);
    return Promise.resolve();
  }

  /** One entry per instance: a repeating event is expanded (daily and weekly rules) the way a phone reports it. */
  listEvents(calendarIds: readonly string[], from: Date, to: Date): Promise<StoreEvent[]> {
    const found: StoreEvent[] = [];
    for (const event of this.events.values()) {
      if (!calendarIds.includes(event.calendarId)) continue;
      for (const instance of this.instances(event, to)) {
        if (instance.end.getTime() >= from.getTime() && instance.start.getTime() < to.getTime()) found.push(instance);
      }
    }
    return Promise.resolve(found);
  }

  private instances(event: StoreEvent, to: Date): StoreEvent[] {
    const rule = event.recurrence;
    if (rule === null) return [{ ...event }];
    const step = rule.frequency === 'daily' ? rule.interval : rule.interval * 7;
    const length = event.end.getTime() - event.start.getTime();
    const instances: StoreEvent[] = [];
    for (let index = 0; ; index += 1) {
      const start = new Date(event.start.getTime() + index * step * 86_400_000);
      if (start.getTime() >= to.getTime()) break;
      if (rule.count !== null && index >= rule.count) break;
      if (rule.until !== null && start.getTime() > rule.until.getTime()) break;
      instances.push({ ...event, start, end: new Date(start.getTime() + length) });
    }
    return instances;
  }

  getEvent(id: string): Promise<StoreEvent | null> {
    const event = this.events.get(id);
    return Promise.resolve(event ? { ...event } : null);
  }

  createEvent(calendarId: string, data: StoreEventData): Promise<string> {
    this.counter += 1;
    const id = `ev${this.counter}`;
    this.events.set(id, { id, calendarId, ...data });
    this.log.push(`createEvent ${data.title}`);
    return Promise.resolve(id);
  }

  updateEvent(id: string, patch: StoreEventPatch): Promise<void> {
    const event = this.events.get(id);
    if (!event) return Promise.reject(new Error(`No event ${id}`));
    const fields: StoreEventPatch = { ...patch };
    delete fields.timeZone;
    this.events.set(id, { ...event, ...fields });
    this.log.push(`updateEvent ${id} ${Object.keys(patch).join(',')}`);
    return Promise.resolve();
  }

  deleteEvent(id: string): Promise<void> {
    this.events.delete(id);
    this.log.push(`deleteEvent ${id}`);
    return Promise.resolve();
  }

  /** The person adds an event on the phone. */
  add(calendarTitle: string, data: Partial<StoreEventData> & Pick<StoreEventData, 'title' | 'start' | 'end'>): string {
    const calendar = [...this.calendars.values()].find((entry) => entry.title === calendarTitle);
    if (!calendar) throw new Error(`No calendar ${calendarTitle}`);
    this.counter += 1;
    const id = `ph${this.counter}`;
    this.events.set(id, {
      id,
      calendarId: calendar.id,
      location: '',
      notes: '',
      allDay: false,
      alarms: [],
      recurrence: null,
      ...data,
    });
    return id;
  }

  /** The person edits an event on the phone. */
  edit(id: string, patch: Partial<StoreEvent>): void {
    const event = this.events.get(id);
    if (!event) throw new Error(`No event ${id}`);
    this.events.set(id, { ...event, ...patch });
  }

  /** The person deletes an event on the phone. */
  remove(id: string): void {
    this.events.delete(id);
  }

  idOf(title: string): string {
    const found = [...this.events.values()].find((event) => event.title === title);
    if (!found) throw new Error(`No phone event titled ${title}`);
    return found.id;
  }

  titles(calendarTitle: string): string[] {
    const calendar = [...this.calendars.values()].find((entry) => entry.title === calendarTitle);
    return [...this.events.values()]
      .filter((event) => event.calendarId === calendar?.id)
      .map((event) => event.title)
      .sort();
  }
}

/** The SOGo calendar to phone calendar mapping in memory; `current` shows what is saved. */
export type MemoryMapping = CalendarMapping & { current: Record<string, string> };

export function memoryMapping(initial: Record<string, string> = {}): MemoryMapping {
  const mapping = {
    current: initial,
    read: () => ({ ...mapping.current }),
    write: (value: Record<string, string>) => {
      mapping.current = { ...value };
    },
    clear: () => {
      mapping.current = {};
    },
  };
  return mapping;
}
