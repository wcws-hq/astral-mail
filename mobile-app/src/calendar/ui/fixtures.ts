/** Test data for the calendar screens: events, calendars, settings and an event in editor shape. */
import { groupCalendars, type CalendarGroups } from '../calendars';
import { modelFromView, type EventModel, type EventView } from '../event-model';
import { makeCalendarFormat } from '../format';
import type { CalendarEvent } from '../listing';
import { calendarSettingsFrom, type CalendarSettings } from '../settings';

export const LOGIN = 'me@example.org';

/** Wall minutes of a civil date and time. */
export const wall = (year: number, month: number, day: number, hour = 0, minute = 0): number =>
  Date.UTC(year, month - 1, day, hour, minute) / 60_000;

/** Times are formatted with a narrow no-break space on newer ICU versions; tests compare plain spaces. */
export const plain = (text: string): string => text.replace(/\s/g, ' ');

export const fmt = makeCalendarFormat({});

export const DEFAULTS = {
  SOGoTimeZone: 'UTC',
  SOGoFirstDayOfWeek: 0,
  SOGoDayStartTime: '08:00',
  SOGoDayEndTime: '18:00',
  SOGoCalendarDefaultReminder: 'NONE',
  SOGoCalendarEventsDefaultClassification: 'PUBLIC',
};

export function settings(patch: Partial<CalendarSettings> = {}): CalendarSettings {
  return { ...calendarSettingsFrom({ defaults: DEFAULTS, settings: {} }), ...patch };
}

const RAW_CALENDARS = {
  calendars: [
    {
      id: 'personal',
      name: 'Personal',
      color: '#8653ED',
      active: 1,
      owner: LOGIN,
      isWebCalendar: 0,
      acls: { objectCreator: 1, objectEraser: 1 },
    },
    {
      id: 'work',
      name: 'Work',
      color: '#2EAE82',
      active: 1,
      owner: LOGIN,
      isWebCalendar: 0,
      acls: { objectCreator: 1, objectEraser: 1 },
    },
    {
      id: 'ann_shared',
      name: 'Team',
      color: '#5C9FEA',
      active: 0,
      owner: 'ann@example.org',
      isWebCalendar: 0,
      acls: { objectCreator: 0, objectEraser: 0 },
    },
    {
      id: 'holidays',
      name: 'Holidays',
      color: '#E4577D',
      active: 1,
      owner: LOGIN,
      isWebCalendar: 1,
      acls: { objectCreator: 0, objectEraser: 0 },
    },
  ],
};

export const groups: CalendarGroups = groupCalendars(RAW_CALENDARS, LOGIN);

export function event(patch: Partial<CalendarEvent> = {}): CalendarEvent {
  const id = patch.id ?? 'e1';
  const pid = patch.pid ?? 'personal';
  const occurrenceId = patch.occurrenceId ?? null;
  return {
    id,
    pid,
    occurrenceId,
    key: `${pid}/${id}/${occurrenceId ?? ''}`,
    calendarName: 'Personal',
    status: 'confirmed',
    opaque: true,
    title: 'Planning',
    startWall: wall(2026, 11, 15, 9, 30),
    endWall: wall(2026, 11, 15, 10, 0),
    allDay: false,
    location: '',
    classification: 'public',
    categories: [],
    priority: 0,
    partmails: [],
    partstates: [],
    owner: LOGIN,
    recurring: false,
    isException: false,
    viewable: true,
    editable: true,
    erasable: true,
    ownerIsOrganizer: true,
    description: '',
    userState: '',
    nextAlarm: null,
    ...patch,
  };
}

/** An event as SOGo's view request returns it, turned into the editor model. */
export function eventModel(patch: Partial<EventView> = {}, defaults: Record<string, unknown> = DEFAULTS): EventModel {
  return modelFromView(
    {
      id: 'e1',
      pid: 'personal',
      calendar: 'Personal',
      occurrenceId: '',
      summary: 'Planning',
      location: '',
      comment: '',
      classification: 'PUBLIC',
      isAllDay: 0,
      isTransparent: 0,
      startDate: '2026-11-15T09:30+00:00',
      endDate: '2026-11-15T10:30+00:00',
      attendees: [],
      alarm: null,
      repeat: null,
      attachUrls: [],
      userHasRSVP: 0,
      reply: 0,
      isEditable: 1,
      isErasable: 1,
      organizer: null,
      ...patch,
    },
    defaults,
  );
}
