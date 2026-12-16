/**
 * What calendar sync needs from the phone's calendar database, in plain types. The one implementation is expo-store.ts
 * (expo-calendar); the adapters and the tests only know this interface, so they run without a phone.
 */
import type { PermissionState } from '../feature';
import type { Platform } from './time';

/** A calendar on the phone. `local` is true when it lives in a source that stays on the phone (no iCloud, no account). */
export interface StoreCalendar {
  id: string;
  title: string;
  /** '#RRGGBB', or null when the phone reports none. */
  color: string | null;
  local: boolean;
}

/**
 * One alarm of an event. `offset` is minutes from the start (negative: before the start), null for an alarm that is
 * not a plain offset (a fixed time, a place). `raw` is the store's own form of the alarm, handed back unchanged when
 * an alarm is kept; a new alarm has none.
 */
export interface StoreAlarm {
  offset: number | null;
  raw?: unknown;
}

export type StoreFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly';

/** A repeat rule as the phone keeps it. Weekdays count from 0 (Sunday); `weekNumber` 0 means every week. */
export interface StoreRecurrence {
  frequency: StoreFrequency;
  interval: number;
  /** The last moment a repeat may start at, or null. */
  until: Date | null;
  /** Number of occurrences, or null. */
  count: number | null;
  daysOfWeek: { weekday: number; weekNumber: number }[];
  daysOfMonth: number[];
  monthsOfYear: number[];
  /** True when the rule also uses parts this module cannot express (week or day of the year, set positions). */
  other: boolean;
}

export interface StoreEvent {
  id: string;
  calendarId: string;
  title: string;
  location: string;
  notes: string;
  allDay: boolean;
  start: Date;
  end: Date;
  alarms: StoreAlarm[];
  recurrence: StoreRecurrence | null;
}

/** What is written to the phone for an event. */
export interface StoreEventData {
  title: string;
  location: string;
  notes: string;
  allDay: boolean;
  start: Date;
  end: Date;
  /** The zone the times were written in; null for a floating all-day event of the phone's own clock. */
  timeZone: string | null;
  alarms: StoreAlarm[];
  /** The repeat rule, or null for none. */
  recurrence: StoreRecurrence | null;
}

/** The fields to change on an existing event; the date fields (allDay, start, end, timeZone) always come together. */
export type StoreEventPatch = Partial<StoreEventData>;

export interface CalendarStore {
  readonly platform: Platform;
  /** The phone's own time zone, which floating all-day events follow. */
  deviceTimeZone(): string;
  /** Full read and write access: the sync reads what it wrote, so write-only access does not count as granted. */
  permission(): Promise<PermissionState>;
  requestPermission(): Promise<boolean>;
  listCalendars(): Promise<StoreCalendar[]>;
  /**
   * Creates a calendar in a source that stays on the phone and returns its id. Rejects with a SyncError of code
   * 'no-local-source' when the phone has none.
   */
  createCalendar(input: { title: string; color: string }): Promise<string>;
  updateCalendar(id: string, patch: { title?: string; color?: string }): Promise<void>;
  deleteCalendar(id: string): Promise<void>;
  /**
   * Every event of the calendars that overlaps the range, one entry per instance: an event that repeats on the phone
   * appears once for each occurrence, all with the same id.
   */
  listEvents(calendarIds: readonly string[], from: Date, to: Date): Promise<StoreEvent[]>;
  /** The event, or null when it no longer exists. Any other failure rejects. */
  getEvent(id: string): Promise<StoreEvent | null>;
  createEvent(calendarId: string, data: StoreEventData): Promise<string>;
  updateEvent(id: string, patch: StoreEventPatch): Promise<void>;
  /** Deletes the event, a repeating one with all its occurrences. An event that is already gone is not an error. */
  deleteEvent(id: string): Promise<void>;
}
