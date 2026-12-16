/**
 * The phone's calendar database through expo-calendar (the object API: ExpoCalendar, ExpoCalendarEvent). This is the one
 * file that talks to the native module; it only converts between expo-calendar's shapes and store.ts, so it is thin and is
 * checked on a phone, not in the unit tests. Every call here was read against the typings and the native sources of
 * expo-calendar 58.
 *
 * Platform notes.
 * - iOS: calendars are created in a source of type `local`; without one the sync cannot start (no-local-source).
 *   All-day events are floating (no time zone), see time.ts for their start and end.
 * - Android: calendars are created in a local account named 'Astral Mail'. expo-calendar reports only the frequency,
 *   interval, end and count of a repeat rule there, never its weekdays or days of the month, so a weekly or monthly rule
 *   is reported as `other` (it cannot be carried faithfully) instead of being guessed.
 */
import {
  CalendarAccessLevel,
  DayOfTheWeek,
  EntityTypes,
  ExpoCalendar,
  ExpoCalendarEvent,
  Frequency,
  SourceType,
  createCalendar,
  getCalendarPermissions,
  getCalendars,
  getSourcesSync,
  listEvents,
  requestCalendarPermissions,
  type Alarm,
  type DaysOfTheWeek,
  type ModifiableEventProperties,
  type RecurrenceRule,
  type Source,
} from 'expo-calendar';
import { Platform } from 'react-native';
import { SyncError, type PermissionState } from '../feature';
import type {
  CalendarStore,
  StoreAlarm,
  StoreCalendar,
  StoreEvent,
  StoreEventData,
  StoreEventPatch,
  StoreFrequency,
  StoreRecurrence,
} from './store';

type Rule = NonNullable<ExpoCalendarEvent['recurrenceRule']>;

/**
 * The details of an event as written. `update` clears a field that is set to null (a floating all-day event has no time
 * zone, an event can lose its repeat), which the typings of `update` leave out.
 */
interface Details {
  title?: string;
  location?: string;
  notes?: string;
  alarms?: Alarm[];
  startDate?: Date;
  endDate?: Date;
  allDay?: boolean;
  timeZone?: string | null;
  endTimeZone?: string;
  recurrenceRule?: RecurrenceRule | null;
}

const ACCOUNT_NAME = 'Astral Mail';
const LOCAL_SOURCE: string = SourceType.LOCAL;
const WEEKDAYS: DayOfTheWeek[] = [
  DayOfTheWeek.Sunday,
  DayOfTheWeek.Monday,
  DayOfTheWeek.Tuesday,
  DayOfTheWeek.Wednesday,
  DayOfTheWeek.Thursday,
  DayOfTheWeek.Friday,
  DayOfTheWeek.Saturday,
];
const FREQUENCY_OF: Record<Frequency, StoreFrequency> = {
  [Frequency.DAILY]: 'daily',
  [Frequency.WEEKLY]: 'weekly',
  [Frequency.MONTHLY]: 'monthly',
  [Frequency.YEARLY]: 'yearly',
};
const EXPO_FREQUENCY: Record<StoreFrequency, Frequency> = {
  daily: Frequency.DAILY,
  weekly: Frequency.WEEKLY,
  monthly: Frequency.MONTHLY,
  yearly: Frequency.YEARLY,
};
const ERROR_NOT_FOUND = 'ERR_EVENT_NOT_FOUND';

const platform = Platform.OS === 'ios' ? 'ios' : 'android';

const text = (value: string | null | undefined): string => value ?? '';
const list = <T>(value: readonly T[] | null | undefined): T[] => (value ? [...value] : []);
const toDate = (value: string | Date): Date => (value instanceof Date ? value : new Date(value));

function isLocalSource(source: Source | undefined): boolean {
  if (source === undefined) return false;
  return platform === 'ios' ? source.type === LOCAL_SOURCE : source.isLocalAccount === true;
}

/** The event does not exist: iOS rejects with this code, Android resolves with null, which expo-calendar's wrapper turns into a TypeError. */
function isMissing(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  return typeof error === 'object' && error !== null && 'code' in error && error.code === ERROR_NOT_FOUND;
}

function toStoreAlarm(alarm: Alarm): StoreAlarm {
  const plain = alarm.absoluteDate === undefined && alarm.structuredLocation === undefined;
  return { offset: plain && typeof alarm.relativeOffset === 'number' ? alarm.relativeOffset : null, raw: alarm };
}

function toStoreRecurrence(rule: Rule): StoreRecurrence {
  const unreadable =
    platform === 'android' && (rule.frequency === Frequency.WEEKLY || rule.frequency === Frequency.MONTHLY);
  return {
    frequency: FREQUENCY_OF[rule.frequency],
    interval: rule.interval ?? 1,
    until: rule.endDate ? toDate(rule.endDate) : null,
    count: rule.occurrence ?? null,
    daysOfWeek: list(rule.daysOfTheWeek).map((day) => ({
      weekday: day.dayOfTheWeek - 1,
      weekNumber: day.weekNumber ?? 0,
    })),
    daysOfMonth: list(rule.daysOfTheMonth),
    monthsOfYear: list(rule.monthsOfTheYear),
    other:
      unreadable ||
      list(rule.weeksOfTheYear).length + list(rule.daysOfTheYear).length + list(rule.setPositions).length > 0,
  };
}

function toStoreEvent(event: ExpoCalendarEvent): StoreEvent {
  return {
    id: event.id,
    calendarId: event.calendarId,
    title: text(event.title),
    location: text(event.location),
    notes: text(event.notes),
    allDay: event.allDay,
    start: toDate(event.startDate),
    end: toDate(event.endDate),
    alarms: list(event.alarms).map(toStoreAlarm),
    recurrence: event.recurrenceRule ? toStoreRecurrence(event.recurrenceRule) : null,
  };
}

function toExpoAlarm(alarm: StoreAlarm): Alarm {
  return alarm.raw === undefined ? { relativeOffset: alarm.offset ?? 0 } : (alarm.raw as Alarm);
}

function toExpoRule(rule: StoreRecurrence): RecurrenceRule {
  const weekdays: DaysOfTheWeek[] = rule.daysOfWeek.map((day) => ({
    dayOfTheWeek: WEEKDAYS[day.weekday] ?? DayOfTheWeek.Sunday,
    ...(day.weekNumber === 0 ? {} : { weekNumber: day.weekNumber }),
  }));
  return {
    frequency: EXPO_FREQUENCY[rule.frequency],
    interval: rule.interval,
    ...(rule.until !== null ? { endDate: rule.until } : rule.count !== null ? { occurrence: rule.count } : {}),
    ...(weekdays.length > 0 ? { daysOfTheWeek: weekdays } : {}),
    ...(rule.daysOfMonth.length > 0 ? { daysOfTheMonth: rule.daysOfMonth } : {}),
  };
}

/** The details of an event, for both create and update. Fields that are not in `data` stay out. */
function toDetails(data: Partial<StoreEventData>): Details {
  const details: Details = {};
  if (data.title !== undefined) details.title = data.title;
  if (data.location !== undefined) details.location = data.location;
  if (data.notes !== undefined) details.notes = data.notes;
  if (data.alarms !== undefined) details.alarms = data.alarms.map(toExpoAlarm);
  if (data.recurrence !== undefined)
    details.recurrenceRule = data.recurrence === null ? null : toExpoRule(data.recurrence);
  if (data.start !== undefined && data.end !== undefined && data.allDay !== undefined) {
    details.startDate = data.start;
    details.endDate = data.end;
    details.allDay = data.allDay;
    if (data.timeZone !== undefined) {
      details.timeZone = data.timeZone;
      if (platform === 'android' && data.timeZone !== null) details.endTimeZone = data.timeZone;
    }
  }
  return details;
}

async function findEvent(id: string): Promise<ExpoCalendarEvent | null> {
  try {
    return await ExpoCalendarEvent.get(id);
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

async function listStoreCalendars(): Promise<StoreCalendar[]> {
  return (await getCalendars(EntityTypes.EVENT)).map((calendar) => ({
    id: calendar.id,
    title: calendar.title,
    color: calendar.color?.slice(0, 7) ?? null,
    local: isLocalSource(calendar.source),
  }));
}

async function createLocalCalendar(input: { title: string; color: string }): Promise<string> {
  if (platform === 'android') {
    const calendar = await createCalendar({
      title: input.title,
      name: input.title,
      color: input.color,
      source: { name: ACCOUNT_NAME, type: SourceType.LOCAL, isLocalAccount: true },
      ownerAccount: ACCOUNT_NAME,
      accessLevel: CalendarAccessLevel.OWNER,
      isVisible: true,
      isSynced: true,
    });
    return calendar.id;
  }
  const local = getSourcesSync().find((source) => source.type === LOCAL_SOURCE);
  if (local === undefined) {
    throw new SyncError(
      'no-local-source',
      'This phone keeps all its calendars in online accounts. Astral Mail will not put your mailbox events into one of them, so calendar sync cannot start. Turn on calendars stored On My iPhone in Settings and try again.',
    );
  }
  const calendar = await createCalendar({
    title: input.title,
    color: input.color,
    entityType: EntityTypes.EVENT,
    source: local,
    sourceId: local.id,
  });
  return calendar.id;
}

export function createExpoStore(): CalendarStore {
  return {
    platform,

    deviceTimeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,

    async permission(): Promise<PermissionState> {
      // Without the write-only flag this is the full access state: write-only access reports as denied.
      const response = await getCalendarPermissions();
      const status: string = response.status;
      if (response.granted) return 'granted';
      return status === 'undetermined' ? 'undetermined' : 'denied';
    },

    async requestPermission(): Promise<boolean> {
      return (await requestCalendarPermissions()).granted;
    },

    listCalendars: listStoreCalendars,

    createCalendar: createLocalCalendar,

    async updateCalendar(id, patch): Promise<void> {
      await (await ExpoCalendar.get(id)).update(patch);
    },

    async deleteCalendar(id): Promise<void> {
      if (!(await listStoreCalendars()).some((calendar) => calendar.id === id)) return;
      await (await ExpoCalendar.get(id)).delete();
    },

    async listEvents(calendarIds, from, to): Promise<StoreEvent[]> {
      return (await listEvents([...calendarIds], from, to)).map(toStoreEvent);
    },

    async getEvent(id): Promise<StoreEvent | null> {
      const event = await findEvent(id);
      return event === null ? null : toStoreEvent(event);
    },

    async createEvent(calendarId, data): Promise<string> {
      const calendar = await ExpoCalendar.get(calendarId);
      const { timeZone, recurrenceRule, ...details } = toDetails(data);
      const event = await calendar.createEvent({
        ...details,
        ...(timeZone ? { timeZone } : {}),
        ...(recurrenceRule ? { recurrenceRule } : {}),
      });
      return event.id;
    },

    async updateEvent(id, patch: StoreEventPatch): Promise<void> {
      const event = await findEvent(id);
      if (event === null) throw new SyncError('unavailable', 'This event is no longer on the phone.');
      await event.update(toDetails(patch) as Partial<ModifiableEventProperties>);
    },

    async deleteEvent(id): Promise<void> {
      const event = await findEvent(id);
      // Deleting through the "future events" form removes a whole repeating event; for any other event it makes no difference.
      await event?.getOccurrenceSync({ futureEvents: true }).delete();
    },
  };
}
