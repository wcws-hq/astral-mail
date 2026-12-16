import { randomBytes } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { exposeState } from '../mock-inspect.ts';
import type { MockContext, MockHandler } from '../mock-sogo.ts';
import {
  DEMO_UID,
  DIRECTORY,
  findDirectoryUser,
  findSharedFolder,
  subscribe,
  subscriptionEntry,
  subscriptions,
  unsubscribe,
  type DirectoryUser,
  type SharedFolder,
} from './dav-users.ts';

/**
 * In-memory SOGo Scheduler (Calendar module) for development. Every route names the SOGo 5.12.13 source file its
 * response shape was derived from. All times are UTC because dev/mock/preferences.ts sets SOGoTimeZone to UTC.
 */

type Json = Record<string, unknown>;
type Classification = 'public' | 'private' | 'confidential';
type Right = 'None' | 'DAndTViewer' | 'Viewer' | 'Responder' | 'Modifier';
type Kind = 'vevent' | 'vtodo';

interface Person {
  name: string;
  email: string;
}

interface Attendee extends Person {
  partstat: string;
  role: string;
  delegatedTo: string | null;
  delegatedFrom: string | null;
}

interface AlarmDef {
  action: string;
  quantity: number;
  unit: string;
  reference: string;
  relation: string;
  organizer: boolean;
  attendees: boolean;
}

interface DayRule {
  day: string;
  occurrence: number | null;
}

interface RepeatRule {
  frequency: 'daily' | 'weekly' | 'monthly' | 'yearly';
  interval: number;
  count: number | null;
  until: number | null;
  days: DayRule[];
  monthdays: number[];
  months: number[];
}

/** The attributes shared by a component and by each of its recurrence exceptions. */
interface Core {
  summary: string;
  location: string;
  comment: string;
  classification: Classification;
  status: string;
  priority: number;
  categories: string[];
  start: number | null;
  end: number | null;
  allDay: boolean;
  startAllDay: boolean;
  dueAllDay: boolean;
  transparent: boolean;
  organizer: Person | null;
  attendees: Attendee[];
  alarm: AlarmDef | null;
  attachUrls: string[];
  sendNotifications: boolean;
  completed: number | null;
  percentComplete: number | null;
}

interface Component extends Core {
  id: string;
  folder: string;
  kind: Kind;
  repeat: RepeatRule | null;
  rdates: number[];
  exdates: number[];
  overrides: Map<number, Core>;
  triggered: boolean;
  snoozedUntil: number | null;
}

interface CalendarAcl {
  Public: Right;
  Confidential: Right;
  Private: Right;
  canCreateObjects: boolean;
  canEraseObjects: boolean;
}

interface CalendarState {
  id: string;
  name: string;
  owner: string;
  folderName: string;
  color: string;
  active: boolean;
  kind: 'own' | 'shared' | 'web';
  includeInFreeBusy: boolean;
  showCalendarAlarms: boolean;
  showCalendarTasks: boolean;
  synchronize: boolean;
  reloadOnLogin: boolean;
  notifyOnPersonalModifications: boolean;
  notifyOnExternalModifications: boolean;
  notifyUserOnPersonalModifications: boolean;
  notifiedUserOnPersonalModifications: string;
  webUrl: string;
  credentials: { username: string; password: string } | null;
  acls: Map<string, CalendarAcl>;
  subscribers: Set<string>;
}

interface Occurrence {
  core: Core;
  start: number | null;
  end: number | null;
  recId: number | null;
  isException: boolean;
}

interface Instance {
  cal: CalendarState;
  comp: Component;
  occ: Occurrence;
}

interface Range {
  from: number | null;
  to: number | null;
}

interface Access {
  listed: boolean;
  viewable: boolean;
  editable: boolean;
  erasable: boolean;
}

// ---------------------------------------------------------------------------------------------------------------
// Constants

/** Mirror of SOGoCalendarWeekdays in dev/mock/preferences.ts (UIxCalListingActions.m enabledWeekDays). */
const WEEKDAYS: readonly string[] = ['MO', 'TU', 'WE', 'TH', 'FR'];
/** iCalWeekDayString, indexed by day of week with Sunday first. */
const WEEKDAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;
const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;
const DAY = 86400;
const QUARTER = 900;
const DEFAULT_USER = '<default>';
const DEMO_NAME = 'Demo User';
const DAV_BASE = 'https://mail.example.test/SOGo/dav';
const PUBLIC_DAV_BASE = 'https://mail.example.test/SOGo/dav/public';
const PALETTE = ['#8653ED', '#2EAE82', '#E5694A', '#3E8EDE', '#C9A227', '#B14A9C'];
const UNIT_SECONDS: Readonly<Record<string, number>> = { MINUTES: 60, HOURS: 3600, DAYS: DAY, WEEKS: 7 * DAY };
const BUSY_UID = 'busy@example.test';
const BLOCKED_EMAIL = 'blocked@example.test';
/** UIxCalListingActions.m eventsFields; NSArray+Scheduler.h indexes must match. */
const EVENTS_FIELDS = [
  'c_name',
  'c_folder',
  'calendarName',
  'c_status',
  'c_isopaque',
  'c_title',
  'c_startdate',
  'startHour',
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
] as const;
/** UIxCalListingActions.m tasksFields. */
const TASKS_FIELDS = [
  'c_name',
  'c_folder',
  'calendarName',
  'c_status',
  'c_title',
  'c_startdate',
  'c_enddate',
  'c_classification',
  'c_location',
  'c_category',
  'viewable',
  'editable',
  'erasable',
  'c_priority',
  'c_owner',
  'c_iscycle',
  'c_nextalarm',
  'c_recurrence_id',
  'isException',
  'c_description',
] as const;

// ---------------------------------------------------------------------------------------------------------------
// Generic helpers

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** NSNumber check in the SOGo actions: JSON numbers and booleans both arrive as NSNumber. */
function asFlag(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  return undefined;
}

function asStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === 'string');
}

function asRecords(value: unknown): Json[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter(isRecord);
}

function bit(value: boolean): 0 | 1 {
  return value ? 1 : 0;
}

function parseJson(raw: string): Json {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

let guidCounter = 1;
function newGuid(): string {
  guidCounter += 1;
  return `${randomBytes(2).toString('hex')}-${randomBytes(4).toString('hex')}-${guidCounter}-${randomBytes(4).toString('hex')}`.toUpperCase();
}

function sameEmail(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function includesText(haystack: string, needle: string): boolean {
  return haystack.toLowerCase().includes(needle.toLowerCase());
}

// ---------------------------------------------------------------------------------------------------------------
// Time helpers (UTC)

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0');
}

function dayStart(t: number): number {
  return Math.floor(t / DAY) * DAY;
}

function utcDate(t: number): Date {
  return new Date(t * 1000);
}

function dayOfWeek(t: number): number {
  return utcDate(t).getUTCDay();
}

function epochOf(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): number {
  return Date.UTC(year, month - 1, day, hour, minute, second) / 1000;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** YYYYMMDD, as NSCalendarDate shortDateString. */
function shortDate(t: number): string {
  const d = utcDate(t);
  return `${pad(d.getUTCFullYear(), 4)}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
}

function isoDay(t: number): string {
  const d = utcDate(t);
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** NSCalendarDate+SOGo.m iso8601DateString: YYYY-MM-DDTHH:MM+00:00. */
function isoDateTime(t: number): string {
  const d = utcDate(t);
  return `${isoDay(t)}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}+00:00`;
}

function parseIsoDay(value: string | undefined): number | null {
  if (value === undefined) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return null;
  return epochOf(Number(match[1]), Number(match[2]), Number(match[3]));
}

function parseShortDay(value: string | null | undefined): number | null {
  if (!value || value.length !== 8) return null;
  const match = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  if (!match) return null;
  return epochOf(Number(match[1]), Number(match[2]), Number(match[3]));
}

function parseClock(value: string | undefined): number {
  if (value === undefined) return 0;
  const match = /^(\d{1,2}):(\d{2})/.exec(value);
  if (!match) return 0;
  return Number(match[1]) * 3600 + Number(match[2]) * 60;
}

function formatTime(t: number): string {
  const d = utcDate(t);
  const hours = d.getUTCHours();
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  return `${hour12}:${pad(d.getUTCMinutes())} ${hours < 12 ? 'AM' : 'PM'}`;
}

function formatDate(t: number): string {
  const d = utcDate(t);
  return `${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())}/${pad(d.getUTCFullYear(), 4)}`;
}

function formatDateTime(t: number): string {
  return `${formatDate(t)} ${formatTime(t)}`;
}

function addMonthsToDay(t: number, months: number): number {
  const d = utcDate(t);
  return epochOf(d.getUTCFullYear(), d.getUTCMonth() + 1 + months, 1);
}

// ---------------------------------------------------------------------------------------------------------------
// State

const calendars = new Map<string, CalendarState>();
const store: Component[] = [];
let foldersOrder: string[] | null = null;
const startedAt = Math.floor(Date.now() / 1000);

exposeState('calendar', () => ({ calendars: [...calendars.values()], components: store }));

function defaultAcl(): CalendarAcl {
  // mailcow data/conf/sogo/sogo.conf SOGoCalendarDefaultRoles
  return { Public: 'Viewer', Confidential: 'DAndTViewer', Private: 'DAndTViewer', canCreateObjects: false, canEraseObjects: false };
}

function newCalendarState(init: Partial<CalendarState> & Pick<CalendarState, 'id' | 'name' | 'owner' | 'kind'>): CalendarState {
  const state: CalendarState = {
    folderName: init.id,
    color: PALETTE[calendars.size % PALETTE.length] ?? '#8653ED',
    active: true,
    includeInFreeBusy: false,
    showCalendarAlarms: true,
    showCalendarTasks: true,
    synchronize: false,
    reloadOnLogin: false,
    notifyOnPersonalModifications: false,
    notifyOnExternalModifications: false,
    notifyUserOnPersonalModifications: false,
    notifiedUserOnPersonalModifications: '',
    webUrl: '',
    credentials: null,
    acls: new Map<string, CalendarAcl>([[DEFAULT_USER, defaultAcl()]]),
    subscribers: new Set<string>(),
    ...init,
  };
  calendars.set(state.id, state);
  return state;
}

function baseCore(): Core {
  return {
    summary: '',
    location: '',
    comment: '',
    classification: 'public',
    status: 'confirmed',
    priority: 0,
    categories: [],
    start: null,
    end: null,
    allDay: false,
    startAllDay: false,
    dueAllDay: false,
    transparent: false,
    organizer: null,
    attendees: [],
    alarm: null,
    attachUrls: [],
    sendNotifications: true,
    completed: null,
    percentComplete: null,
  };
}

function cloneCore(c: Core): Core {
  return {
    summary: c.summary,
    location: c.location,
    comment: c.comment,
    classification: c.classification,
    status: c.status,
    priority: c.priority,
    categories: [...c.categories],
    start: c.start,
    end: c.end,
    allDay: c.allDay,
    startAllDay: c.startAllDay,
    dueAllDay: c.dueAllDay,
    transparent: c.transparent,
    organizer: c.organizer ? { ...c.organizer } : null,
    attendees: c.attendees.map((a) => ({ ...a })),
    alarm: c.alarm ? { ...c.alarm } : null,
    attachUrls: [...c.attachUrls],
    sendNotifications: c.sendNotifications,
    completed: c.completed,
    percentComplete: c.percentComplete,
  };
}

function makeComponent(folder: string, id: string, kind: Kind, over: Partial<Core> & Partial<Pick<Component, 'repeat' | 'rdates'>>): Component {
  const { repeat, rdates, ...coreOver } = over;
  const core: Core = { ...baseCore(), ...coreOver };
  if (kind === 'vtodo') core.status = coreOver.status ?? 'needs-action';
  const comp: Component = {
    ...core,
    id,
    folder,
    kind,
    repeat: repeat ?? null,
    rdates: rdates ?? [],
    exdates: [],
    overrides: new Map<number, Core>(),
    triggered: false,
    snoozedUntil: null,
  };
  store.push(comp);
  return comp;
}

function person(email: string, name?: string): Person {
  const user = findDirectoryUser(email);
  return { name: name ?? user?.cn ?? (email === DEMO_UID ? DEMO_NAME : email), email };
}

function attendee(email: string, partstat: string, role = 'req-participant', name?: string): Attendee {
  return { ...person(email, name), partstat, role, delegatedTo: null, delegatedFrom: null };
}

function weekRule(days: string[]): RepeatRule {
  return {
    frequency: 'weekly',
    interval: 1,
    count: null,
    until: null,
    days: days.map((day) => ({ day, occurrence: null })),
    monthdays: [],
    months: [],
  };
}

/** n-th weekday from today (0 is today, or the next Monday when today is a weekend day). */
function workDay(n: number): number {
  let t = dayStart(startedAt);
  const weekend = (x: number): boolean => dayOfWeek(x) === 0 || dayOfWeek(x) === 6;
  while (weekend(t)) t += DAY;
  for (let i = 0; i < n; i += 1) {
    t += DAY;
    while (weekend(t)) t += DAY;
  }
  return t;
}

function seed(): void {
  const today = dayStart(startedAt);
  const h = 3600;
  newCalendarState({
    id: 'personal',
    name: 'Personal Calendar',
    owner: DEMO_UID,
    kind: 'own',
    color: '#8653ED',
    includeInFreeBusy: true,
    synchronize: true,
    notifyOnPersonalModifications: false,
    notifyOnExternalModifications: true,
  });
  newCalendarState({ id: 'work', name: 'Work', owner: DEMO_UID, kind: 'own', color: '#2EAE82', includeInFreeBusy: true });
  const web = newCalendarState({
    id: 'webcal1',
    name: 'Holidays',
    owner: DEMO_UID,
    kind: 'web',
    color: '#3E8EDE',
    webUrl: 'https://calendars.example.test/holidays.ics',
  });
  // Alice's calendar is seeded as already subscribed; Bob's can be subscribed through foldersSearch.
  const aliceFolder = findSharedFolder('calendar', 'alice@example.test', 'personal');
  const bobFolder = findSharedFolder('calendar', 'bob@example.test', 'team');
  if (!aliceFolder || !bobFolder) throw new Error('shared folders missing in dav-users.ts');
  const alice = sharedState(aliceFolder);
  const bob = sharedState(bobFolder);
  subscribe('calendar', aliceFolder);

  const monday = today - ((dayOfWeek(today) + 6) % 7) * DAY;
  const firstOfMonth = epochOf(utcDate(today).getUTCFullYear(), utcDate(today).getUTCMonth() + 1, 1);
  const firstMonday = firstOfMonth + ((8 - dayOfWeek(firstOfMonth)) % 7) * DAY;
  const owner = person(DEMO_UID);

  makeComponent('personal', 'standup-3f2a91.ics', 'vevent', {
    summary: 'Team standup',
    location: 'Meeting room 1',
    comment: 'Daily sync with the team.',
    categories: ['Meeting'],
    start: monday - 14 * DAY + 9 * h + 1800,
    end: monday - 14 * DAY + 10 * h,
    repeat: weekRule(['MO', 'WE', 'FR']),
  });
  makeComponent('personal', 'allhands-8c0d44.ics', 'vevent', {
    summary: 'Monthly all-hands',
    categories: ['Meeting'],
    start: firstMonday + 10 * h,
    end: firstMonday + 11 * h,
    repeat: {
      frequency: 'monthly',
      interval: 1,
      count: null,
      until: null,
      days: [{ day: 'MO', occurrence: 1 }],
      monthdays: [],
      months: [],
    },
  });
  makeComponent('personal', 'dentist-11be07.ics', 'vevent', {
    summary: 'Dentist appointment',
    location: 'Main Street Clinic',
    categories: ['Miscellaneous'],
    start: workDay(0) + 14 * h,
    end: workDay(0) + 15 * h,
  });
  makeComponent('personal', 'offsite-27d6c9.ics', 'vevent', {
    summary: 'Company offsite',
    location: 'Lakeside Lodge',
    categories: ['Miscellaneous'],
    allDay: true,
    start: workDay(3),
    end: workDay(3) + 3 * DAY,
  });
  makeComponent('personal', 'birthday-90a1e5.ics', 'vevent', {
    summary: 'Alex birthday',
    categories: ['Birthday'],
    allDay: true,
    transparent: true,
    start: workDay(1),
    end: workDay(1) + DAY,
  });
  makeComponent('personal', 'review-5be8a2.ics', 'vevent', {
    summary: 'Project review',
    location: 'Room 3',
    comment: 'Review the milestones for the next quarter.',
    categories: ['Meeting'],
    start: workDay(1) + 11 * h,
    end: workDay(1) + 12 * h,
    organizer: owner,
    attendees: [attendee('alice@example.test', 'accepted'), attendee('bob@example.test', 'needs-action')],
  });
  makeComponent('personal', 'design-sync-7740fd.ics', 'vevent', {
    summary: 'Design sync',
    location: 'Video call',
    categories: ['Meeting'],
    start: workDay(2) + 15 * h,
    end: workDay(2) + 16 * h,
    organizer: person('alice@example.test'),
    attendees: [attendee('alice@example.test', 'accepted', 'chair'), attendee(DEMO_UID, 'needs-action')],
  });
  makeComponent('personal', 'lunch-4a19c3.ics', 'vevent', {
    summary: 'Team lunch',
    location: 'Cafeteria',
    start: workDay(1) + 12 * h + 1800,
    end: workDay(1) + 13 * h + 1800,
    alarm: { action: 'display', quantity: 30, unit: 'MINUTES', reference: 'BEFORE', relation: 'START', organizer: false, attendees: false },
  });
  // Fires about 60 seconds after server start: 4 minutes before an event starting 5 minutes after start. MOCK_NO_REMINDER_TEST=1
  // leaves it out, for runs that must not have a reminder pop up over the page at a moment nobody chose (the e2e suite).
  if (process.env['MOCK_NO_REMINDER_TEST'] !== '1') {
    makeComponent('personal', 'reminder-test-0d5e72.ics', 'vevent', {
      summary: 'Reminder test',
      location: 'Anywhere',
      categories: ['Calls'],
      start: startedAt + 300,
      end: startedAt + 300 + 1800,
      alarm: { action: 'display', quantity: 4, unit: 'MINUTES', reference: 'BEFORE', relation: 'START', organizer: false, attendees: false },
    });
  }
  makeComponent('work', 'sprint-b61f08.ics', 'vevent', {
    summary: 'Sprint planning',
    categories: ['Meeting'],
    start: workDay(1) + 13 * h,
    end: workDay(1) + 14 * h,
  });
  makeComponent('work', 'client-call-e03d96.ics', 'vevent', {
    summary: 'Client call',
    status: 'tentative',
    categories: ['Calls'],
    start: workDay(0) + 16 * h,
    end: workDay(0) + 16 * h + 1800,
  });
  makeComponent('work', 'workshop-cancelled-5c7a10.ics', 'vevent', {
    summary: 'Cancelled workshop',
    status: 'cancelled',
    start: workDay(2) + 10 * h,
    end: workDay(2) + 11 * h,
  });
  makeComponent(alice.id, 'alice-planning-1c8f3b.ics', 'vevent', {
    summary: 'Alice planning',
    categories: ['Meeting'],
    start: workDay(1) + 14 * h,
    end: workDay(1) + 15 * h,
    organizer: person('alice@example.test'),
  });
  makeComponent(alice.id, 'alice-salary-9d42e7.ics', 'vevent', {
    summary: 'Salary review',
    classification: 'confidential',
    start: workDay(2) + 9 * h,
    end: workDay(2) + 10 * h,
  });
  makeComponent(alice.id, 'alice-private-62b0aa.ics', 'vevent', {
    summary: 'Private appointment',
    classification: 'private',
    start: workDay(1) + 17 * h,
    end: workDay(1) + 18 * h,
  });
  makeComponent(bob.id, 'bob-offsite-planning-aa31c0.ics', 'vevent', {
    summary: 'Team offsite planning',
    start: workDay(3) + 10 * h,
    end: workDay(3) + 11 * h,
  });
  makeComponent(web.id, 'holiday-1-3b9e20.ics', 'vevent', {
    summary: 'Public holiday',
    allDay: true,
    transparent: true,
    start: workDay(5),
    end: workDay(5) + DAY,
  });
  makeComponent(web.id, 'holiday-2-84d1f6.ics', 'vevent', {
    summary: 'Founders day',
    allDay: true,
    transparent: true,
    start: workDay(8),
    end: workDay(8) + DAY,
  });

  makeComponent('personal', 'task-report-a3c716.ics', 'vtodo', {
    summary: 'Write quarterly report',
    comment: 'Numbers are due from finance.',
    categories: ['Customer'],
    priority: 1,
    percentComplete: 0,
    end: today - 2 * DAY,
    dueAllDay: true,
  });
  makeComponent('personal', 'task-slides-f08b52.ics', 'vtodo', {
    summary: 'Prepare slides',
    status: 'in-process',
    categories: ['Meeting'],
    priority: 5,
    percentComplete: 40,
    start: today - DAY + 9 * h,
    end: today + 3 * DAY + 17 * h,
    alarm: { action: 'display', quantity: 1, unit: 'DAYS', reference: 'BEFORE', relation: 'END', organizer: false, attendees: false },
  });
  makeComponent('personal', 'task-expenses-6e2d91.ics', 'vtodo', {
    summary: 'Submit expenses',
    status: 'completed',
    percentComplete: 100,
    completed: startedAt - DAY,
  });
  makeComponent('personal', 'task-trip-c45a08.ics', 'vtodo', {
    summary: 'Cancelled trip planning',
    status: 'cancelled',
    end: today + 7 * DAY,
    dueAllDay: true,
  });
  makeComponent('personal', 'task-gifts-12f9be.ics', 'vtodo', { summary: 'Buy gifts' });
  makeComponent('personal', 'task-plumber-d7e013.ics', 'vtodo', {
    summary: 'Call plumber',
    categories: ['Calls'],
    priority: 9,
    percentComplete: 0,
    end: today + 23 * h,
  });
  makeComponent('work', 'task-review-b9068d.ics', 'vtodo', {
    summary: 'Review pull requests',
    priority: 5,
    end: workDay(3) + 17 * h,
  });
}

/** Calendar state backing a subscription; created (and seeded content kept) on first use. */
function sharedState(folder: SharedFolder): CalendarState {
  const existing = calendars.get(folder.id);
  if (existing) return existing;
  return newCalendarState({
    id: folder.id,
    folderName: folder.folderName,
    name: folder.displayName,
    owner: folder.owner,
    kind: 'shared',
    color: folder.owner.startsWith('alice') ? '#E5694A' : '#C9A227',
  });
}

function visibleCalendars(): CalendarState[] {
  const natural = [...[...calendars.values()].filter((c) => c.kind !== 'shared'), ...subscriptions.calendar.map(sharedState)];
  if (!foldersOrder) return natural;
  const byId = new Map(natural.map((c) => [c.id, c]));
  const ordered: CalendarState[] = [];
  for (const id of foldersOrder) {
    const cal = byId.get(id);
    if (cal) {
      ordered.push(cal);
      byId.delete(id);
    }
  }
  return [...ordered, ...byId.values()];
}

/** Resolve the folder named in the URL; subscriptions of other users are addressed through their owner. */
function resolveCalendar(ctx: MockContext, rawId: string): CalendarState | undefined {
  const id = rawId.replace(/\.ics$/, '');
  if (ctx.owner === DEMO_UID) return visibleCalendars().find((c) => c.id === rawId || c.id === id);
  const folder = findSharedFolder('calendar', ctx.owner, id);
  return folder ? sharedState(folder) : undefined;
}

function componentsOf(cal: CalendarState, kind?: Kind): Component[] {
  return store.filter((c) => c.folder === cal.id && (kind === undefined || c.kind === kind));
}

function findComponent(cal: CalendarState, id: string): Component | undefined {
  return store.find((c) => c.folder === cal.id && c.id === id);
}

// ---------------------------------------------------------------------------------------------------------------
// Access rights (SOGoAppointmentFolder.m roleForComponentsWithAccessClass, UIxCalListingActions.m _fetchFields)

function aclFor(cal: CalendarState, uid: string): CalendarAcl {
  const own = cal.acls.get(uid);
  if (own) return own;
  // Public access is off until the owner grants it; every other user starts from the default roles
  if (uid === 'anonymous') return { Public: 'None', Confidential: 'None', Private: 'None', canCreateObjects: false, canEraseObjects: false };
  return cal.acls.get(DEFAULT_USER) ?? defaultAcl();
}

function rightFor(acl: CalendarAcl, classification: Classification): Right {
  if (classification === 'confidential') return acl.Confidential;
  if (classification === 'private') return acl.Private;
  return acl.Public;
}

function accessOf(cal: CalendarState, classification: Classification): Access {
  if (cal.owner === DEMO_UID) return { listed: true, viewable: true, editable: cal.kind !== 'web', erasable: true };
  const acl = aclFor(cal, DEMO_UID);
  const right = rightFor(acl, classification);
  return {
    listed: right !== 'None',
    viewable: right !== 'DAndTViewer',
    editable: cal.kind !== 'web' && right === 'Modifier',
    erasable: acl.canEraseObjects,
  };
}

function canCreateIn(cal: CalendarState): boolean {
  if (cal.kind === 'web') return false;
  return cal.owner === DEMO_UID || aclFor(cal, DEMO_UID).canCreateObjects;
}

// ---------------------------------------------------------------------------------------------------------------
// Recurrence (iCalRepeatableEntityObject+SOGo.m, SOGoAppointmentFolder.m flattenCycleRecord)

function isRecurring(comp: Component): boolean {
  return comp.repeat !== null || comp.rdates.length > 0;
}

function nthWeekdayOfMonth(year: number, month: number, weekday: number, occurrence: number): number | null {
  const count = daysInMonth(year, month);
  const first = dayOfWeek(epochOf(year, month, 1));
  const firstMatch = 1 + ((weekday - first + 7) % 7);
  if (occurrence > 0) {
    const day = firstMatch + (occurrence - 1) * 7;
    return day <= count ? epochOf(year, month, day) : null;
  }
  const matches: number[] = [];
  for (let day = firstMatch; day <= count; day += 7) matches.push(day);
  const picked = matches[matches.length + occurrence];
  return picked === undefined ? null : epochOf(year, month, picked);
}

function weekdayIndex(code: string): number {
  const index = WEEKDAY_CODES.findIndex((c) => c === code);
  return index < 0 ? 0 : index;
}

function monthCandidates(rule: RepeatRule, year: number, month: number, anchorDay: number): number[] {
  const out = new Set<number>();
  const count = daysInMonth(year, month);
  for (const monthday of rule.monthdays) {
    const day = monthday < 0 ? count + 1 + monthday : monthday;
    if (day >= 1 && day <= count) out.add(epochOf(year, month, day));
  }
  for (const rule_day of rule.days) {
    const weekday = weekdayIndex(rule_day.day);
    if (rule_day.occurrence !== null) {
      const found = nthWeekdayOfMonth(year, month, weekday, rule_day.occurrence);
      if (found !== null) out.add(found);
    } else {
      for (let day = 1; day <= count; day += 1) {
        const t = epochOf(year, month, day);
        if (dayOfWeek(t) === weekday) out.add(t);
      }
    }
  }
  if (rule.monthdays.length === 0 && rule.days.length === 0 && anchorDay <= count) out.add(epochOf(year, month, anchorDay));
  return [...out].sort((a, b) => a - b);
}

/** Start times produced by the recurrence rule up to `limit`, always counted from DTSTART like RFC 5545 COUNT. */
function ruleStarts(comp: Component, limit: number): number[] {
  const rule = comp.repeat;
  const first = comp.start;
  if (!rule || first === null) return [];
  const timeOfDay = first - dayStart(first);
  const firstDay = dayStart(first);
  const anchor = utcDate(first);
  const interval = Math.max(1, rule.interval);
  const out: number[] = [];
  const maxCount = rule.count ?? Number.POSITIVE_INFINITY;
  const until = rule.until ?? Number.POSITIVE_INFINITY;
  let done = false;

  /** Push candidates in order; returns true once COUNT or UNTIL ends the series. */
  const accept = (days: number[]): boolean => {
    for (const day of days) {
      const t = day + timeOfDay;
      if (t < first) continue;
      if (t > until || out.length >= maxCount) return true;
      out.push(t);
    }
    return false;
  };

  for (let k = 0; k < 20000 && !done; k += 1) {
    if (rule.frequency === 'daily') {
      const day = firstDay + k * interval * DAY;
      if (day > limit) break;
      const matchesDays = rule.days.length === 0 || rule.days.some((d) => weekdayIndex(d.day) === dayOfWeek(day));
      if (matchesDays) done = accept([day]);
    } else if (rule.frequency === 'weekly') {
      const weekStart = firstDay - ((dayOfWeek(first) + 6) % 7) * DAY + k * interval * 7 * DAY;
      if (weekStart > limit) break;
      const weekdays = rule.days.length > 0 ? rule.days.map((d) => weekdayIndex(d.day)) : [dayOfWeek(first)];
      done = accept([...new Set(weekdays)].map((w) => weekStart + ((w + 6) % 7) * DAY).sort((a, b) => a - b));
    } else if (rule.frequency === 'monthly') {
      const monthStart = addMonthsToDay(epochOf(anchor.getUTCFullYear(), anchor.getUTCMonth() + 1, 1), k * interval);
      if (monthStart > limit) break;
      const d = utcDate(monthStart);
      done = accept(monthCandidates(rule, d.getUTCFullYear(), d.getUTCMonth() + 1, anchor.getUTCDate()));
    } else {
      const year = anchor.getUTCFullYear() + k * interval;
      if (epochOf(year, 1, 1) > limit) break;
      const months = rule.months.length > 0 ? [...rule.months].sort((a, b) => a - b) : [anchor.getUTCMonth() + 1];
      for (const month of months) {
        done = accept(monthCandidates(rule, year, month, anchor.getUTCDate()));
        if (done) break;
      }
    }
  }
  return out;
}

function qEndOf(core: Core, end: number | null): number | null {
  // quickRecordFromContent: all-day events store DTEND minus one second as c_enddate
  return end !== null && core.allDay ? end - 1 : end;
}

function overlaps(core: Core, start: number | null, end: number | null, range: Range | null): boolean {
  if (!range) return true;
  const q = qEndOf(core, end);
  return (start === null || range.to === null || start <= range.to) && (q === null || range.from === null || q >= range.from);
}

/** SOGoAppointmentFolder.m fetchFields: recurrent components are expanded over the range (default window one year). */
function cycleWindow(range: Range | null, now: number): { from: number; to: number } {
  if (!range) return { from: now - 365 * DAY, to: now + 365 * DAY };
  if (range.from === null) return { from: now - 365 * DAY, to: range.to ?? now + 365 * DAY };
  return { from: range.from, to: range.to ?? range.from + 365 * DAY };
}

function occurrencesOf(comp: Component, range: Range | null, now: number): Occurrence[] {
  if (!isRecurring(comp)) {
    return overlaps(comp, comp.start, comp.end, range) ? [{ core: comp, start: comp.start, end: comp.end, recId: null, isException: false }] : [];
  }
  const first = comp.start;
  if (first === null) return [];
  const window = cycleWindow(range, now);
  const duration = comp.end !== null ? comp.end - first : comp.kind === 'vtodo' ? 3600 : 0;
  const starts = new Set<number>(ruleStarts(comp, window.to));
  for (const date of comp.rdates) starts.add(date);
  if (comp.rdates.length > 0) starts.add(first);
  const out: Occurrence[] = [];
  const frame: Range = { from: window.from, to: window.to };
  for (const start of [...starts].sort((a, b) => a - b)) {
    if (comp.exdates.includes(start) || comp.overrides.has(start)) continue;
    const end = comp.end !== null ? start + duration : null;
    if (overlaps(comp, start, end, frame)) out.push({ core: comp, start, end, recId: start, isException: false });
  }
  for (const [recId, override] of comp.overrides) {
    if (comp.exdates.includes(recId)) continue;
    if (overlaps(override, override.start, override.end, frame)) {
      out.push({ core: override, start: override.start, end: override.end, recId, isException: true });
    }
  }
  return out.sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
}

/** Resolve one occurrence by recurrence id (the client sends 'occurence<epoch>', SOGoAppointmentOccurence). */
function occurrenceById(comp: Component, occurrenceId: string): Occurrence | undefined {
  const recId = Number(occurrenceId.replace(/^occurence/, ''));
  if (!Number.isFinite(recId) || !isRecurring(comp) || comp.start === null) return undefined;
  const override = comp.overrides.get(recId);
  if (override) return { core: override, start: override.start, end: override.end, recId, isException: true };
  const valid = ruleStarts(comp, recId).includes(recId) || comp.rdates.includes(recId) || recId === comp.start;
  if (!valid || comp.exdates.includes(recId)) return undefined;
  const duration = comp.end !== null ? comp.end - comp.start : 0;
  return { core: comp, start: recId, end: comp.end !== null ? recId + duration : null, recId, isException: false };
}

function alarmTime(alarm: AlarmDef, start: number | null, end: number | null): number | null {
  const reference = alarm.relation === 'END' ? (end ?? start) : start;
  if (reference === null) return null;
  const delta = alarm.quantity * (UNIT_SECONDS[alarm.unit] ?? 60);
  return alarm.reference === 'AFTER' ? reference + delta : reference - delta;
}

/** iCalEntityObject+SOGo.m updateNextAlarmDateInRow: only display alarms feed c_nextalarm. */
function nextAlarmOf(comp: Component, occ: Occurrence): number {
  const alarm = occ.core.alarm;
  if (alarm?.action !== 'display') return 0;
  if (occ.recId !== null || isRecurring(comp)) return alarmTime(alarm, occ.start, occ.end) ?? 0;
  if (comp.triggered) return 0;
  return comp.snoozedUntil ?? alarmTime(alarm, occ.start, occ.end) ?? 0;
}

/** c_nextalarm stored for the master record, as used by alarmslist. */
function masterNextAlarm(comp: Component, now: number): number {
  if (comp.alarm?.action !== 'display') return 0;
  if (!isRecurring(comp)) return nextAlarmOf(comp, { core: comp, start: comp.start, end: comp.end, recId: null, isException: false });
  const upcoming = occurrencesOf(comp, { from: now, to: now + 2 * 365 * DAY }, now)
    .map((occ) => alarmTime(comp.alarm as AlarmDef, occ.start, occ.end) ?? 0)
    .filter((t) => t > now + 60);
  return upcoming.length > 0 ? Math.min(...upcoming) : 0;
}

// ---------------------------------------------------------------------------------------------------------------
// Rows (UIxCalListingActions.m _fetchFields and the quick records of iCalEvent+SOGo.m / iCalToDo+SOGo.m)

function classCode(c: Classification): 0 | 1 | 2 {
  if (c === 'private') return 1;
  if (c === 'confidential') return 2;
  return 0;
}

function eventStatusCode(core: Core): 0 | 1 | 2 {
  const status = core.status.toLowerCase();
  if (status === 'tentative') return 2;
  if (status === 'cancelled') return 0;
  return 1;
}

/** iCalToDo+SOGo.m quickRecordFromContent task status codes. */
function taskStatusCode(core: Core): 0 | 1 | 2 | 3 {
  const status = core.status.toLowerCase();
  if (core.completed !== null || status === 'completed') return 1;
  if (status === 'in-process') return 2;
  if (status === 'cancelled') return 3;
  return 0;
}

const TASK_STATUS_NAMES = ['needs-action', 'completed', 'in-process', 'cancelled'] as const;

const PARTSTAT_CODES: Readonly<Record<string, number>> = { 'needs-action': 0, accepted: 1, declined: 2, tentative: 3, delegated: 4 };

function ownerEmails(owner: string): string[] {
  return [owner];
}

function isOwnerEmail(owner: string, email: string): boolean {
  return ownerEmails(owner).some((o) => sameEmail(o, email));
}

function hiddenTitle(kind: Kind, c: Classification): string {
  const labels: Record<Kind, Record<Classification, string>> = {
    vevent: { public: '(Public event)', private: '(Private event)', confidential: '(Confidential event)' },
    vtodo: { public: '(Public task)', private: '(Private task)', confidential: '(Confidential task)' },
  };
  return labels[kind][c];
}

function hiddenByWeekday(start: number | null, end: number | null, core: Core): boolean {
  if (WEEKDAYS.length === 0 || start === null) return false;
  const q = qEndOf(core, end);
  if (q !== null && dayStart(q) !== dayStart(start)) return false;
  return !WEEKDAYS.includes(WEEKDAY_CODES[dayOfWeek(start)] ?? '');
}

function eventRow(inst: Instance): unknown[] {
  const { cal, comp, occ } = inst;
  const core = occ.core;
  const access = accessOf(cal, core.classification);
  const visible = access.viewable;
  const emails = core.attendees.map((a) => a.email);
  const states = core.attendees.map((a) => a.partstat.toLowerCase());
  const organizerEmail = core.organizer?.email;
  return [
    comp.id,
    cal.id,
    cal.name,
    visible ? eventStatusCode(core) : null,
    bit(!core.transparent),
    visible && core.summary ? core.summary : hiddenTitle('vevent', core.classification),
    occ.start,
    occ.start === null ? null : formatTime(occ.start),
    occ.end === null ? null : qEndOf(core, occ.end),
    visible && core.location ? core.location : null,
    bit(core.allDay),
    classCode(core.classification),
    visible && core.categories.length > 0 ? core.categories : null,
    visible ? core.priority : null,
    visible ? (emails.length > 0 ? emails : '') : null,
    visible ? (states.length > 0 ? states : '') : null,
    cal.owner,
    bit(isRecurring(comp)),
    visible ? nextAlarmOf(comp, occ) : null,
    occ.recId === null ? null : `occurence${occ.recId}`,
    occ.isException ? 1 : null,
    bit(access.viewable),
    bit(access.editable),
    bit(access.erasable),
    bit(visible && organizerEmail !== undefined && isOwnerEmail(cal.owner, organizerEmail)),
    visible && core.comment ? core.comment : null,
  ];
}

function taskRow(inst: Instance): unknown[] {
  const { cal, comp, occ } = inst;
  const core = occ.core;
  const access = accessOf(cal, core.classification);
  const visible = access.viewable;
  return [
    comp.id,
    cal.id,
    cal.name,
    visible ? taskStatusCode(core) : null,
    visible && core.summary ? core.summary : hiddenTitle('vtodo', core.classification),
    occ.start,
    occ.end,
    classCode(core.classification),
    visible && core.location ? core.location : null,
    visible && core.categories.length > 0 ? core.categories : null,
    bit(access.viewable),
    bit(access.editable),
    bit(access.erasable),
    visible ? core.priority : null,
    cal.owner,
    bit(isRecurring(comp)),
    visible ? nextAlarmOf(comp, occ) : null,
    occ.recId === null ? null : `occurence${occ.recId}`,
    occ.isException ? 1 : null,
    visible && core.comment ? core.comment : null,
  ];
}

interface Search {
  criteria: string;
  value: string;
}

function matchesSearch(core: Core, search: Search): boolean {
  if (!search.value) return true;
  const base = [core.summary];
  if (search.criteria === 'title_Category_Location' || search.criteria === 'entireContent') {
    base.push(core.categories.join(','), core.location);
  }
  if (search.criteria === 'entireContent') base.push(core.comment);
  return base.some((text) => includesText(text, search.value));
}

function fetchInstances(kind: Kind, range: Range | null, search: Search, now: number): Instance[] {
  const out: Instance[] = [];
  for (const cal of visibleCalendars()) {
    if (!cal.active) continue;
    if (kind === 'vtodo' && !cal.showCalendarTasks) continue;
    for (const comp of componentsOf(cal, kind)) {
      for (const occ of occurrencesOf(comp, range, now)) {
        const access = accessOf(cal, occ.core.classification);
        if (!access.listed) continue;
        if (hiddenByWeekday(occ.start, occ.end, occ.core)) continue;
        if (!access.viewable && search.value && (search.criteria === 'title_Category_Location' || search.criteria === 'entireContent')) continue;
        if (!matchesSearch(occ.core, search)) continue;
        out.push({ cal, comp, occ });
      }
    }
  }
  return out.sort((a, b) => (a.occ.start ?? 0) - (b.occ.start ?? 0));
}

// ---------------------------------------------------------------------------------------------------------------
// Listing ranges (UIxCalListingActions.m _setupDatesWithPopup / _setupContext)

function endOfDay(t: number): number {
  return dayStart(t) + DAY - 1;
}

function popupRange(popup: string, day: string | null, now: number): Range {
  const today = dayStart(now);
  const d = utcDate(now);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  switch (popup) {
    case 'view_today':
      return { from: today, to: endOfDay(now) };
    case 'view_all':
      return { from: null, to: null };
    case 'view_next7':
      return { from: now, to: endOfDay(now + 6 * DAY) };
    case 'view_next14':
      return { from: now, to: endOfDay(now + 13 * DAY) };
    case 'view_next31':
      return { from: now, to: endOfDay(now + 30 * DAY) };
    case 'view_thismonth':
      return { from: epochOf(year, month, 1), to: endOfDay(epochOf(year, month, daysInMonth(year, month))) };
    case 'view_thisyear':
      return { from: epochOf(year, 1, 1), to: endOfDay(epochOf(year, 12, 31)) };
    case 'view_future':
      return { from: now, to: null };
    case 'view_selectedday': {
      const selected = parseShortDay(day) ?? today;
      return { from: selected, to: endOfDay(selected) };
    }
    case 'view_last7':
      return { from: dayStart(now - 6 * DAY), to: now };
    case 'view_last14':
      return { from: dayStart(now - 13 * DAY), to: now };
    case 'view_last31':
      return { from: dayStart(now - 30 * DAY), to: now };
    case 'view_lastmonth': {
      const lastDay = epochOf(year, month, 1) - DAY;
      const ld = utcDate(lastDay);
      return { from: epochOf(ld.getUTCFullYear(), ld.getUTCMonth() + 1, 1), to: endOfDay(lastDay) };
    }
    case 'view_lastyear':
      return { from: epochOf(year - 1, 1, 1), to: endOfDay(epochOf(year - 1, 12, 31)) };
    default:
      return { from: null, to: null };
  }
}

function requestRange(query: URLSearchParams, now: number): Range {
  const popup = query.get('filterpopup');
  if (popup) return popupRange(popup, query.get('day'), now);
  const from = parseShortDay(query.get('sd'));
  const to = parseShortDay(query.get('ed'));
  return { from, to: to === null ? null : endOfDay(to) };
}

function searchOf(query: URLSearchParams): Search {
  return { criteria: query.get('search') ?? '', value: query.get('value') ?? '' };
}

// ---------------------------------------------------------------------------------------------------------------
// eventsblocks (UIxCalListingActions.m eventsBlocksAction)

interface Block extends Json {
  nbr: number;
  start?: number;
  length?: number;
  userState?: string;
  siblings?: number;
  realSiblings?: number;
  position?: number;
}

function userStateOf(row: unknown[], owner: string): string | undefined {
  const mails = row[14];
  const states = row[15];
  if (!Array.isArray(mails) || !Array.isArray(states)) return undefined;
  const index = mails.findIndex((m) => typeof m === 'string' && isOwnerEmail(owner, m));
  const state: unknown = index < 0 ? undefined : states[index];
  return typeof state === 'string' ? state : undefined;
}

function feedDayBlock(block: Block, startIn: number, endIn: number, dayStartSecs: number): void {
  const start = Math.min(startIn, endIn);
  const end = Math.max(startIn, endIn);
  const quarterStart = Math.floor((start - dayStartSecs) / QUARTER);
  let delta = Math.min(end - dayStartSecs, DAY);
  if (delta % QUARTER !== 0) delta += QUARTER;
  let length = Math.floor(delta / QUARTER) - quarterStart;
  if (length <= 0) length = 1;
  block.start = quarterStart;
  block.length = length;
}

function fillBlocks(blocks: Block[][], row: unknown[], owner: string, number: number, rangeStart: number, rangeEnd: number, dayBased: boolean): void {
  let eventStart = Number(row[6] ?? 0);
  let eventEnd = Number(row[8] ?? 0);
  if (eventEnd < eventStart && eventEnd > 0) [eventStart, eventEnd] = [eventEnd, eventStart];
  let currentStart = eventStart;
  let offset: number;
  if (currentStart < rangeStart) {
    currentStart = rangeStart;
    offset = 0;
  } else {
    offset = Math.floor((currentStart - rangeStart) / DAY);
  }
  if (offset >= blocks.length) return;
  let currentDay = blocks[offset];
  let currentDayStart = rangeStart + DAY * offset;
  if (eventEnd > rangeEnd) eventEnd = rangeEnd;
  if (eventEnd < rangeStart) return;
  const userState = userStateOf(row, owner);
  const make = (start: number, end: number): Block => {
    const block: Block = { nbr: number };
    if (dayBased) feedDayBlock(block, start, end, currentDayStart);
    if (userState !== undefined) block.userState = userState;
    return block;
  };
  while (currentDay && currentDayStart + DAY < eventEnd) {
    currentDay.push(make(currentStart, currentDayStart + DAY - 1));
    currentDayStart += DAY;
    currentStart = currentDayStart;
    offset += 1;
    currentDay = blocks[offset];
  }
  const computedEnd = eventEnd <= currentStart ? currentStart + 5 * 60 : eventEnd;
  currentDay?.push(make(currentStart, computedEnd));
}

/** _addBlocksWidth: horizontal blocks, siblings (two passes) and positions. */
function addBlocksWidth(day: Block[]): void {
  const quarters = new Map<number, Block[]>();
  const horizontal: Block[][] = [];
  for (const event of day) {
    for (let q = 0; q < (event.length ?? 0); q += 1) {
      const index = q + (event.start ?? 0);
      let block = quarters.get(index);
      if (!block) {
        block = [];
        quarters.set(index, block);
        horizontal.push(block);
      }
      block.push(event);
    }
  }
  for (let pass = 0; pass < 2; pass += 1) {
    for (const block of horizontal) {
      const max = Math.max(block.length, ...block.map((e) => e.siblings ?? 0));
      for (const e of block) {
        e.siblings = max;
        e.realSiblings = block.length;
      }
    }
  }
  for (const block of horizontal) {
    const positions: (Block | undefined)[] = [];
    for (const e of block) {
      if (e.position !== undefined) {
        positions[e.position] = e;
      } else {
        let j = 0;
        while (j < block.length && positions[j]) j += 1;
        positions[j] = e;
        e.position = j;
      }
    }
  }
}

function eventsBlocks(query: URLSearchParams, now: number): unknown {
  const view = query.get('view') ?? '';
  const dayBased = view !== 'monthview';
  const range = requestRange(query, now);
  const rangeStart = range.from ?? dayStart(now);
  const rangeEnd = range.to ?? endOfDay(now);
  const instances = fetchInstances('vevent', { from: range.from, to: range.to }, searchOf(query), now);

  const build = (subset: Instance[], extra: Json): Json => {
    const rows = subset.map((inst) => eventRow(inst));
    const seconds = rangeEnd - rangeStart;
    const count = seconds > 0 ? 1 + Math.floor(seconds / DAY) : 0;
    const blocks: Block[][] = Array.from({ length: count }, () => []);
    const allDayBlocks: Block[][] = Array.from({ length: count }, () => []);
    rows.forEach((row, index) => {
      const owner = subset[index]?.cal.owner ?? DEMO_UID;
      const target = dayBased && row[10] === 1 ? allDayBlocks : blocks;
      fillBlocks(target, row, owner, index, rangeStart, rangeEnd, dayBased);
    });
    const days: Json[] = [];
    blocks.forEach((dayBlocks, index) => {
      dayBlocks.sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
      if (dayBased) addBlocksWidth(dayBlocks);
      days.push({ date: shortDate(rangeStart + index * DAY), number: index });
    });
    if (!view.startsWith('multicolumn') && WEEKDAYS.length > 0 && WEEKDAYS.length < 7) {
      // Remove the days that are disabled in the user's defaults
      for (let index = count - 1; index >= 0; index -= 1) {
        const code = WEEKDAY_CODES[dayOfWeek(rangeStart + index * DAY)] ?? '';
        if (!WEEKDAYS.includes(code)) {
          allDayBlocks.splice(index, 1);
          blocks.splice(index, 1);
          days.splice(index, 1);
        }
      }
    }
    return { ...extra, eventsFields: EVENTS_FIELDS, events: rows, allDayBlocks, blocks, days };
  };

  if (view === 'multicolumndayview') {
    return visibleCalendars()
      .filter((c) => c.active)
      .map((cal) => build(instances.filter((inst) => inst.cal.id === cal.id), { id: cal.id, calendarName: cal.name }));
  }
  return [build(instances, {})];
}

// ---------------------------------------------------------------------------------------------------------------
// eventslist / taskslist (UIxCalListingActions.m eventsListAction, tasksListAction)

type RowSorter = (a: unknown[], b: unknown[]) => number;

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function numberAt(row: unknown[], index: number): number {
  const value = row[index];
  return typeof value === 'number' ? value : 0;
}

function compareText(a: string, b: string): number {
  return a.localeCompare(b, 'en', { sensitivity: 'base' });
}

function eventSorter(sort: string | null): RowSorter {
  const byNumber = (index: number): RowSorter => (a, b) => numberAt(a, index) - numberAt(b, index);
  const byText = (index: number): RowSorter => (a, b) => compareText(text(a[index]), text(b[index]));
  if (sort === 'title') return byText(5);
  if (sort === 'end') return byNumber(8);
  if (sort === 'location') return byText(9);
  if (sort === 'calendarName') return byText(2);
  return byNumber(6);
}

function shortWeekday(t: number): string {
  return (WEEKDAY_NAMES[dayOfWeek(t)] ?? '').slice(0, 3);
}

/** UIxCalListingActions.m _formattedDateForSeconds. */
function formattedDateForSeconds(seconds: number, now: number, forAllDay: boolean): string {
  const delta = Math.floor(seconds / DAY) - Math.floor(now / DAY);
  if (delta === 0) return forAllDay ? 'Today' : formatTime(seconds);
  if (delta === -1) return 'Yesterday';
  if (delta === 1) return 'Tomorrow';
  if (Math.abs(delta) < 7) {
    const name = WEEKDAY_NAMES[dayOfWeek(seconds)] ?? '';
    return delta > 0 ? name : `Last ${name}`;
  }
  return formatDate(seconds);
}

function eventsList(query: URLSearchParams, now: number): unknown {
  const range = requestRange(query, now);
  const instances = fetchInstances('vevent', range, searchOf(query), now);
  const months: Record<string, { month: string; days: Record<string, { month: string; monthDay: string; weekDay: string; events: unknown[][] }> }> = {};
  const sorter = eventSorter(query.get('sort'));
  for (const inst of instances) {
    const row = eventRow(inst);
    const start = numberAt(row, 6);
    const d = utcDate(start);
    const monthKey = shortDate(start).slice(0, 6);
    const dayKey = shortDate(start);
    const month = (months[monthKey] ??= { month: `${MONTH_NAMES[d.getUTCMonth()] ?? ''} ${d.getUTCFullYear()}`, days: {} });
    const dayData = (month.days[dayKey] ??= {
      month: (MONTH_NAMES[d.getUTCMonth()] ?? '').slice(0, 3),
      monthDay: String(d.getUTCDate()),
      weekDay: shortWeekday(start),
      events: [],
    });
    const isAllDay = row[10] === 1;
    const extended: unknown[] = [...row, formattedDateForSeconds(start, now, isAllDay), formattedDateForSeconds(numberAt(row, 8), now, isAllDay)];
    const userState = userStateOf(row, inst.cal.owner);
    if (userState !== undefined) extended.push(userState);
    dayData.events.push(extended);
  }
  // Sort affects events of each day (but not the days); asc absent or 0 means descending (boolValue)
  const ascending = Number(query.get('asc') ?? 0) !== 0;
  for (const month of Object.values(months)) {
    for (const dayData of Object.values(month.days)) {
      dayData.events.sort(sorter);
      if (!ascending) dayData.events.reverse();
    }
  }
  return { fields: [...EVENTS_FIELDS, 'formatted_startdate', 'formatted_enddate', 'userState'], events: months };
}

/** _getStatusClassForStatusCode:andEndDateStamp: */
function taskStatusFlag(code: number, end: number, now: number): string {
  if (code === 1) return 'completed';
  if (!end) return 'noduedate';
  if (end <= now) return 'overdue';
  return dayStart(end) === dayStart(now) ? 'duetoday' : 'duelater';
}

function taskSorter(sort: string | null): RowSorter {
  const nullableAsc = (index: number): RowSorter => (a, b) => {
    const x = numberAt(a, index);
    const y = numberAt(b, index);
    if (x && !y) return -1;
    if (!x && y) return 1;
    return x - y || compareText(text(a[1]), text(b[1])) || compareText(text(a[4]), text(b[4]));
  };
  const byText = (index: number): RowSorter => (a, b) => compareText(text(a[index]), text(b[index]));
  if (sort === 'title') return byText(4);
  if (sort === 'priority') return nullableAsc(13);
  if (sort === 'start') return nullableAsc(5);
  if (sort === 'end') return nullableAsc(6);
  if (sort === 'location') return byText(8);
  if (sort === 'category') {
    return (a, b) => {
      const ca = Array.isArray(a[9]) ? text(a[9].at(-1)) : '';
      const cb = Array.isArray(b[9]) ? text(b[9].at(-1)) : '';
      return ca && cb ? compareText(ca, cb) : ca ? -1 : cb ? 1 : 0;
    };
  }
  if (sort === 'calendarName') return byText(2);
  return nullableAsc(6);
}

function tasksList(query: URLSearchParams, now: number): unknown {
  const range = requestRange(query, now);
  const view = query.get('filterpopup') ?? '';
  const showCompleted = Number(query.get('show_completed') ?? 0) !== 0;
  const startSecs = range.from ?? 0;
  const timeViews = new Set([
    'view_today',
    'view_next7',
    'view_next14',
    'view_next31',
    'view_thismonth',
    'view_thisyear',
    'view_last7',
    'view_last14',
    'view_last31',
    'view_lastmonth',
    'view_lastyear',
  ]);
  const tasks: unknown[][] = [];
  for (const inst of fetchInstances('vtodo', range, searchOf(query), now)) {
    const row = taskRow(inst);
    const code = numberAt(row, 3);
    if (code === 1 && !showCompleted) continue;
    const end = numberAt(row, 6);
    const flag = taskStatusFlag(code, end, now);
    const out: unknown[] = [...row, flag];
    out[3] = TASK_STATUS_NAMES[code] ?? 'needs-action';
    out.push(end > 0 ? formattedDateForSeconds(end, now, false) : null);
    const keep =
      (timeViews.has(view) && (end === 0 || end >= startSecs)) ||
      view === 'view_all' ||
      (view === 'view_overdue' && flag === 'overdue') ||
      (view === 'view_incomplete' && flag !== 'completed') ||
      (view === 'view_not_started' && code === 0);
    if (keep) tasks.push(out);
  }
  tasks.sort(taskSorter(query.get('sort')));
  if (Number(query.get('asc') ?? 0) === 0) tasks.reverse();
  return { fields: [...TASKS_FIELDS, 'status', 'formatted_enddate'], tasks };
}

function activeTasks(cal: CalendarState): number {
  return componentsOf(cal, 'vtodo').filter((t) => {
    const code = taskStatusCode(t);
    return code !== 1 && code !== 3;
  }).length;
}

/** UIxCalListingActions.m alarmsListAction + SOGoAppointmentFolder.m fetchAlarmInfosFrom. */
function alarmsList(query: URLSearchParams, now: number): unknown {
  const browserTime = Number(query.get('browserTime') ?? 0) || 0;
  const later = browserTime + 48 * 3600;
  const alarms: unknown[][] = [];
  for (const cal of visibleCalendars()) {
    if (!cal.active || !cal.showCalendarAlarms) continue;
    for (const comp of componentsOf(cal)) {
      const next = masterNextAlarm(comp, now);
      const end = comp.end ?? comp.start ?? 0;
      const upcoming = next <= later && next >= browserTime;
      const ongoing = next > 0 && next <= browserTime && end > browserTime;
      if (upcoming || ongoing) alarms.push([cal.id, comp.id, next]);
    }
  }
  return { fields: ['c_folder', 'c_name', 'c_nextalarm'], alarms };
}

// ---------------------------------------------------------------------------------------------------------------
// Calendar list entries (UIxCalendarSelector.m)

function webUrls(cal: CalendarState): Json {
  return { webCalendarURL: cal.webUrl };
}

function davUrls(cal: CalendarState): Json {
  const base = `${DAV_BASE}/${cal.owner}/Calendar/${cal.folderName}`;
  const publicBase = `${PUBLIC_DAV_BASE}/${cal.owner}/Calendar/${cal.folderName}`;
  return {
    calDavURL: `${base}/`,
    webDavICSURL: `${base}.ics`,
    webDavXMLURL: `${base}.xml`,
    publicCalDavURL: `${publicBase}/`,
    publicWebDavICSURL: `${publicBase}.ics`,
    publicWebDavXMLURL: `${publicBase}.xml`,
  };
}

function calendarEntry(cal: CalendarState): Json {
  const own = cal.owner === DEMO_UID;
  const acl = aclFor(cal, DEMO_UID);
  const web = cal.kind === 'web';
  const entry: Json = {
    id: cal.id,
    name: cal.name,
    color: cal.color,
    active: bit(cal.active),
    owner: cal.owner,
    isWebCalendar: bit(web),
    activeTasks: activeTasks(cal),
    includeInFreeBusy: bit(cal.includeInFreeBusy),
    showCalendarAlarms: bit(cal.showCalendarAlarms),
    showCalendarTasks: bit(cal.showCalendarTasks),
    acls: { objectCreator: bit(own && !web ? true : !web && acl.canCreateObjects), objectEraser: bit(own && !web ? true : !web && acl.canEraseObjects) },
    synchronize: bit(web ? false : cal.folderName === 'personal' && own ? true : cal.synchronize),
  };
  if (web) {
    entry['urls'] = webUrls(cal);
    entry['reloadOnLogin'] = bit(cal.reloadOnLogin);
  } else {
    entry['urls'] = davUrls(cal);
  }
  if (own) {
    if (cal.notifiedUserOnPersonalModifications) entry['notifiedUserOnPersonalModifications'] = cal.notifiedUserOnPersonalModifications;
    entry['notifications'] = {
      notifyOnPersonalModifications: bit(cal.notifyOnPersonalModifications),
      notifyOnExternalModifications: bit(cal.notifyOnExternalModifications),
      notifyUserOnPersonalModifications: bit(cal.notifyUserOnPersonalModifications),
    };
  }
  return entry;
}

// ---------------------------------------------------------------------------------------------------------------
// Component JSON (UIxAppointmentEditor.m / UIxTaskEditor.m viewAction and the attributesInContext categories)

function repeatJson(comp: Component): Json | undefined {
  if (comp.rdates.length > 0) return { dates: comp.rdates.map(isoDateTime) };
  const rule = comp.repeat;
  if (!rule) return undefined;
  const repeat: Json = { frequency: rule.frequency, interval: rule.interval };
  if (rule.count !== null) repeat['count'] = rule.count;
  if (rule.until !== null) repeat['until'] = isoDateTime(rule.until);
  if (rule.days.length > 0) {
    repeat['days'] = [...rule.days]
      .sort((a, b) => weekdayIndex(a.day) - weekdayIndex(b.day))
      .map((d) => (d.occurrence === null ? { day: d.day } : { occurrence: d.occurrence, day: d.day }));
  }
  const monthdays = rule.monthdays.filter((n) => n >= 0);
  const relative = rule.monthdays.filter((n) => n < 0).map((n) => ({ day: 'relative', occurrence: String(n) }));
  if (monthdays.length > 0) repeat['monthdays'] = monthdays;
  if (relative.length > 0) repeat['days'] = relative;
  if (rule.months.length > 0) repeat['months'] = rule.months;
  return repeat;
}

function alarmJson(alarm: AlarmDef | null): Json | null {
  if (!alarm) return null;
  return {
    action: alarm.action,
    relation: alarm.relation,
    reference: alarm.reference,
    quantity: alarm.quantity,
    unit: alarm.unit,
    organizer: bit(alarm.organizer),
    attendees: bit(alarm.attendees),
  };
}

function localUid(email: string): string | undefined {
  if (sameEmail(email, DEMO_UID)) return DEMO_UID;
  return DIRECTORY.find((u) => sameEmail(u.c_email, email))?.uid;
}

/** UIxComponentEditor.m getEventRWType: 0 writable, 1 owner invited, 2 read-only. */
function rwType(cal: CalendarState, core: Core): 0 | 1 | 2 {
  if (cal.kind === 'web') return 2;
  const access = accessOf(cal, core.classification);
  if (cal.owner === DEMO_UID) {
    const isOrganizer = core.organizer !== null && sameEmail(core.organizer.email, DEMO_UID);
    const invited = core.attendees.some((a) => sameEmail(a.email, DEMO_UID) && !(core.organizer && sameEmail(core.organizer.email, a.email)));
    return !isOrganizer && invited && core.attendees.length > 0 ? 1 : 0;
  }
  return access.editable ? 0 : 2;
}

function entityJson(comp: Component, core: Core): Json {
  const data: Json = { component: comp.kind, summary: core.summary };
  data['priority'] = core.priority;
  if (core.location) data['location'] = core.location;
  if (core.comment) data['comment'] = core.comment;
  data['classification'] = core.classification;
  if (core.status) data['status'] = core.status;
  if (core.categories.length > 0) data['categories'] = core.categories;
  data['sendAppointmentNotifications'] = bit(core.sendNotifications);
  if (core.organizer) {
    const uid = localUid(core.organizer.email);
    data['organizer'] = { email: core.organizer.email, name: core.organizer.name || core.organizer.email, ...(uid ? { uid } : {}) };
  }
  if (core.attendees.length > 0) {
    data['attendees'] = core.attendees.map((a) => {
      const uid = localUid(a.email);
      return {
        email: a.email,
        name: a.name || a.email,
        ...(uid ? { uid } : {}),
        partstat: a.partstat,
        role: a.role,
        ...(a.delegatedTo ? { delegatedTo: a.delegatedTo } : {}),
        ...(a.delegatedFrom ? { delegatedFrom: a.delegatedFrom } : {}),
      };
    });
  }
  const repeat = repeatJson(comp);
  if (repeat) data['repeat'] = repeat;
  return data;
}

function closestAlarmOccurrence(comp: Component, now: number): Occurrence | undefined {
  const candidates = occurrencesOf(comp, { from: now - 7 * DAY, to: now + 7 * DAY }, now);
  let best: Occurrence | undefined;
  let bestDelta = Number.POSITIVE_INFINITY;
  for (const occ of candidates) {
    const t = occ.core.alarm ? alarmTime(occ.core.alarm, occ.start, occ.end) : null;
    if (t === null) continue;
    if (Math.abs(t - now) < bestDelta) {
      best = occ;
      bestDelta = Math.abs(t - now);
    }
  }
  return best;
}

function viewJson(cal: CalendarState, comp: Component, occ: Occurrence, occurrenceId: string | null, query: URLSearchParams, now: number): Json {
  let current = occ;
  const resetAlarm = ['yes', 'true', '1'].includes((query.get('resetAlarm') ?? '').toLowerCase());
  const snooze = Number(query.get('snoozeAlarm') ?? 0) || 0;
  if (resetAlarm || snooze > 0) {
    if (isRecurring(comp)) current = closestAlarmOccurrence(comp, now) ?? occ;
    if (resetAlarm) {
      comp.triggered = true;
      comp.snoozedUntil = null;
    } else {
      comp.triggered = false;
      comp.snoozedUntil = now + snooze * 60;
    }
  }
  const core = current.core;
  const type = rwType(cal, core);
  const access = accessOf(cal, core.classification);
  const data: Json = {
    pid: cal.id,
    calendar: cal.name,
    isEditable: bit(type === 0),
    isErasable: bit(access.erasable),
  };
  const alarm = alarmJson(core.alarm);
  if (alarm) data['alarm'] = alarm;
  data['id'] = comp.id;
  if (occurrenceId !== null) data['occurrenceId'] = occurrenceId;
  if (core.attachUrls.length > 0) data['attachUrls'] = core.attachUrls.map((value) => ({ value }));

  if (comp.kind === 'vevent') {
    const start = current.start ?? 0;
    // viewAction: all-day events end on their last day, not on the exclusive DTEND
    const end = current.end === null ? start : core.allDay ? current.end - DAY : current.end;
    data['isAllDay'] = bit(core.allDay);
    data['userHasRSVP'] = bit(type === 1);
    data['startDate'] = isoDateTime(start);
    data['endDate'] = isoDateTime(end);
    data['localizedStartDate'] = formatDate(start);
    data['localizedEndDate'] = formatDate(end);
    if (!core.allDay) {
      data['localizedStartTime'] = formatTime(start);
      data['localizedEndTime'] = formatTime(end);
    }
    if (type === 1) data['reply'] = PARTSTAT_CODES[core.attendees.find((a) => sameEmail(a.email, cal.owner))?.partstat ?? 'needs-action'] ?? 0;
    Object.assign(data, entityJson(comp, core));
    data['isTransparent'] = bit(core.transparent);
  } else {
    if (core.start !== null) {
      data['localizedStartDate'] = formatDate(core.start);
      if (!core.startAllDay) data['localizedStartTime'] = formatTime(core.start);
    }
    if (core.end !== null) {
      data['localizedDueDate'] = formatDate(core.end);
      if (!core.dueAllDay) data['localizedDueTime'] = formatTime(core.end);
    }
    if (core.completed !== null) {
      data['localizedCompletedDate'] = formatDate(core.completed);
      data['localizedCompletedTime'] = formatTime(core.completed);
    }
    Object.assign(data, entityJson(comp, core));
    if (core.start !== null) data['startDate'] = isoDateTime(core.start);
    if (core.end !== null) data['dueDate'] = isoDateTime(core.end);
    if (core.completed !== null) data['completedDate'] = isoDateTime(core.completed);
    if (core.percentComplete !== null) data['percentComplete'] = core.percentComplete;
  }
  return data;
}

// ---------------------------------------------------------------------------------------------------------------
// Saving (iCalEvent+SOGo.m / iCalToDo+SOGo.m / iCalEntityObject+SOGo.m / iCalRepeatableEntityObject+SOGo.m setAttributes)

interface Failure {
  status: number;
  body: unknown;
}

function parseAlarm(value: unknown): AlarmDef | null {
  if (!isRecord(value)) return null;
  const action = asString(value['action'])?.toLowerCase();
  const quantity = asNumber(value['quantity']) ?? Number(asString(value['quantity']));
  const unit = asString(value['unit'])?.toUpperCase();
  if ((action !== 'display' && action !== 'email') || !Number.isFinite(quantity) || !unit || !(unit in UNIT_SECONDS)) return null;
  return {
    action,
    quantity,
    unit,
    reference: asString(value['reference'])?.toUpperCase() === 'AFTER' ? 'AFTER' : 'BEFORE',
    relation: asString(value['relation'])?.toUpperCase() === 'END' ? 'END' : 'START',
    organizer: asFlag(value['organizer']) ?? false,
    attendees: asFlag(value['attendees']) ?? false,
  };
}

function setAttendees(core: Core, list: Json[]): void {
  const next: Attendee[] = [];
  for (const item of list) {
    const email = asString(item['email']) ?? '';
    if (!email) continue;
    const role = (asString(item['role']) ?? 'req-participant').toLowerCase();
    const partstat = role === 'non-participant' ? '' : (asString(item['partstat']) ?? 'needs-action').toLowerCase();
    const existing = core.attendees.find((a) => sameEmail(a.email, email));
    next.push({
      name: existing?.name ?? asString(item['name']) ?? '',
      email,
      partstat,
      role,
      delegatedTo: existing?.delegatedTo ?? null,
      delegatedFrom: existing?.delegatedFrom ?? null,
    });
  }
  core.attendees = next;
}

function parseRepeat(value: unknown, comp: Component, allDay: boolean, core: Core): string | null {
  if (!isRecord(value)) {
    comp.repeat = null;
    comp.rdates = [];
    return null;
  }
  const frequency = (asString(value['frequency']) ?? '').toLowerCase();
  if (frequency === 'custom') {
    comp.repeat = null;
    comp.rdates = (asRecords(value['dates']) ?? [])
      .map((d) => {
        const date = parseIsoDay(asString(d['date']));
        return date === null ? null : date + (allDay ? 0 : parseClock(asString(d['time'])));
      })
      .filter((t): t is number => t !== null);
    return null;
  }
  comp.rdates = [];
  let freq: RepeatRule['frequency'] | null = null;
  const rule: RepeatRule = { frequency: 'daily', interval: 1, count: null, until: null, days: [], monthdays: [], months: [] };
  if (frequency === 'daily' || frequency === 'weekly' || frequency === 'monthly' || frequency === 'yearly') {
    freq = frequency;
    rule.interval = Math.max(1, Math.trunc(asNumber(value['interval']) ?? 1));
    const count = asNumber(value['count']);
    if (count !== undefined && count > 0) rule.count = Math.trunc(count);
    const until = parseIsoDay(asString(value['until']));
    if (until !== null && rule.count === null) {
      // _adjustRecurrentRules: the until date takes the time of the end date
      const endTime = core.end === null ? 0 : core.end - dayStart(core.end);
      rule.until = until + (allDay ? 0 : endTime);
      if (core.end !== null && rule.until < core.end) return 'The recurrence must end after the first occurrence.';
    }
    rule.days = (asRecords(value['days']) ?? [])
      .map((d): DayRule | null => {
        const day = asString(d['day']);
        if (!day || !(WEEKDAY_CODES as readonly string[]).includes(day)) return null;
        const occurrence = asNumber(d['occurrence']) ?? Number(asString(d['occurrence']));
        return { day, occurrence: Number.isFinite(occurrence) && occurrence !== 0 ? occurrence : null };
      })
      .filter((d): d is DayRule => d !== null);
    rule.monthdays = (Array.isArray(value['monthdays']) ? value['monthdays'] : []).map(Number).filter((n) => Number.isInteger(n) && n !== 0);
    rule.months = (Array.isArray(value['months']) ? value['months'] : []).map(Number).filter((n) => n >= 1 && n <= 12);
  } else if (frequency === 'bi-weekly') {
    freq = 'weekly';
    rule.interval = 2;
  } else if (frequency === 'every weekday') {
    freq = 'daily';
    rule.days = ['MO', 'TU', 'WE', 'TH', 'FR'].map((day) => ({ day, occurrence: null }));
  }
  if (freq === null) {
    comp.repeat = null;
    return null;
  }
  rule.frequency = freq;
  comp.repeat = rule;
  return null;
}

/** Apply a save body to the core of an event (iCalEvent+SOGo.m setAttributes and its supers). */
function applyCommon(core: Core, body: Json): void {
  const summary = asString(body['summary']);
  if (summary !== undefined) core.summary = summary;
  const priority = asNumber(body['priority']);
  if (priority !== undefined) core.priority = Math.trunc(priority);
  const location = asString(body['location']);
  if (location !== undefined) core.location = location;
  const comment = asString(body['comment']);
  if (comment !== undefined) core.comment = comment.replaceAll('\r\n', '\n');
  const classification = asString(body['classification'])?.toLowerCase();
  if (classification === 'public' || classification === 'private' || classification === 'confidential') core.classification = classification;
  const status = asString(body['status']);
  if (status !== undefined) core.status = status.toLowerCase();
  const categories = asStringArray(body['categories']);
  if (categories) core.categories = categories;
  const notify = asFlag(body['sendAppointmentNotifications']);
  if (notify !== undefined) core.sendNotifications = notify;
  const attendees = asRecords(body['attendees']);
  if (Array.isArray(body['attendees']) && attendees) setAttendees(core, attendees);
  const removals = asStringArray(body['removeAttendees']);
  if (removals) core.attendees = core.attendees.filter((a) => !removals.some((email) => sameEmail(email, a.email)));
  if (isRecord(body['alarm'])) core.alarm = parseAlarm(body['alarm']);
  const urls = asRecords(body['attachUrls']);
  if (urls) core.attachUrls = urls.map((u) => asString(u['value']) ?? '').filter((u) => u !== '');
}

function applyEventDates(core: Core, body: Json): void {
  const startDate = parseIsoDay(asString(body['startDate']));
  const endDate = parseIsoDay(asString(body['endDate']));
  core.transparent = asFlag(body['isTransparent']) ?? false;
  const allDay = asFlag(body['isAllDay']) ?? false;
  if (startDate === null || endDate === null || startDate > endDate) return;
  core.allDay = allDay;
  if (allDay) {
    core.start = startDate;
    core.end = endDate + DAY;
  } else {
    core.start = startDate + parseClock(asString(body['startTime']));
    core.end = Math.max(core.start, endDate + parseClock(asString(body['endTime'])));
  }
}

function applyTaskDates(core: Core, body: Json): void {
  const startDate = parseIsoDay(asString(body['startDate']));
  const dueDate = parseIsoDay(asString(body['dueDate']));
  const startTime = asString(body['startTime']);
  const dueTime = asString(body['dueTime']);
  core.startAllDay = !startTime;
  core.dueAllDay = !dueTime;
  core.start = startDate === null ? null : startDate + (startTime ? parseClock(startTime) : 0);
  core.end = dueDate === null ? null : dueDate + (dueTime ? parseClock(dueTime) : 0);
  if (core.start === null && core.end === null) core.alarm = null;
  const completedDate = parseIsoDay(asString(body['completedDate']));
  if (completedDate === null) core.completed = null;
  else if (core.status === 'completed') core.completed = completedDate + parseClock(asString(body['completedTime']));
  const percent = asNumber(body['percentComplete']);
  core.percentComplete = percent !== undefined && percent >= 0 && percent <= 100 ? Math.trunc(percent) : null;
}

/** UIxComponentEditor.m _handleOrganizer: the calendar owner organizes any component that has attendees. */
function applyOrganizer(core: Core, cal: CalendarState): void {
  core.organizer = core.attendees.length > 0 ? person(cal.owner) : null;
}

/** Fake free/busy of the two special attendees (see freeBusyOf): conflicts and prohibited invitations. */
function busyBlocks(uid: string, from: number, to: number): { start: number; end: number }[] {
  const blocks: { start: number; end: number }[] = [];
  if (uid !== BUSY_UID) return blocks;
  for (let day = dayStart(from); day <= to; day += DAY) {
    if (dayOfWeek(day) === 0 || dayOfWeek(day) === 6) continue;
    blocks.push({ start: day + 10 * 3600, end: day + 12 * 3600 });
  }
  return blocks;
}

function checkAttendees(core: Core, previous: Attendee[], ignoreConflicts: boolean): Failure | null {
  const added = core.attendees.filter((a) => !previous.some((p) => sameEmail(p.email, a.email)));
  if (core.start === null) return null;
  const startAt = core.start;
  const end = core.end ?? startAt;
  if (!ignoreConflicts) {
    for (const person_ of added) {
      if (!sameEmail(person_.email, BUSY_UID)) continue;
      const conflicts = busyBlocks(BUSY_UID, startAt, qEndOf(core, end) ?? end)
        .filter((b) => b.start < end && b.end > startAt)
        .map((b) => ({
          startDate: formatDateTime(b.start),
          endDate: dayStart(b.start) === dayStart(b.end) ? formatTime(b.end) : formatDateTime(b.end),
        }));
      if (conflicts.length > 0) {
        return { status: 409, body: { message: { conflicts, attendee_name: person_.name || 'Busy Person', attendee_email: person_.email } } };
      }
    }
  }
  const blocked = added.filter((a) => sameEmail(a.email, BLOCKED_EMAIL));
  if (blocked.length > 0) {
    const reason = `Inviting the following persons is prohibited:${blocked.map((b) => `\n ${b.name || 'Blocked Person'}`).join(', ')}`;
    if (blocked.length < core.attendees.length) return { status: 409, body: { message: { reject: reason, unavailableAttendees: blocked.map((b) => b.email) } } };
    return { status: 409, body: { message: reason } };
  }
  return null;
}

function commit(comp: Component): void {
  // _adjustRecurrentRules: occurrences that no longer exist after a rule or date change are removed
  if (!isRecurring(comp)) {
    comp.overrides.clear();
    comp.exdates = [];
    return;
  }
  const valid = new Set<number>([...ruleStarts(comp, (comp.start ?? 0) + 20 * 365 * DAY), ...comp.rdates]);
  if (comp.start !== null) valid.add(comp.start);
  for (const recId of [...comp.overrides.keys()]) if (!valid.has(recId)) comp.overrides.delete(recId);
  comp.exdates = comp.exdates.filter((t) => valid.has(t));
}

function saveComponent(
  cal: CalendarState,
  id: string,
  occurrenceId: string | null,
  action: string,
  body: Json,
): Failure | null {
  const destinationId = asString(body['destinationCalendar']);
  const destination = destinationId ? visibleCalendars().find((c) => c.id === destinationId) : undefined;
  const existing = findComponent(cal, id);
  const summary = asString(body['summary']);
  if (summary === 'FAIL') return { status: 500, body: { message: 'The component could not be saved: summary was FAIL (mock failure).' } };
  const ignoreConflicts = asFlag(body['ignoreConflicts']) === true;
  const kind: Kind = action === 'saveAsTask' ? 'vtodo' : action === 'saveAsAppointment' ? 'vevent' : (existing?.kind ?? 'vevent');

  if (!existing) {
    const target = destination ?? cal;
    if (!canCreateIn(target)) return { status: 403, body: { message: 'Insufficient rights to add a component to this calendar.' } };
    const comp = makeComponent(target.id, id, kind, kind === 'vtodo' ? { status: 'needs-action' } : {});
    applyCommon(comp, body);
    if (kind === 'vevent') applyEventDates(comp, body);
    else applyTaskDates(comp, body);
    applyOrganizer(comp, target);
    if (kind === 'vevent') {
      const error = parseRepeat(body['repeat'], comp, comp.allDay, comp);
      if (error) {
        store.splice(store.indexOf(comp), 1);
        return { status: 500, body: { message: error } };
      }
      const failure = checkAttendees(comp, [], ignoreConflicts);
      if (failure) {
        store.splice(store.indexOf(comp), 1);
        return failure;
      }
    }
    commit(comp);
    return null;
  }

  const access = accessOf(cal, existing.classification);
  if (!access.editable && cal.owner !== DEMO_UID) return { status: 403, body: { message: 'Insufficient rights to modify this component.' } };
  if (cal.kind === 'web') return { status: 403, body: { message: 'Web calendars are read-only.' } };

  if (occurrenceId !== null) {
    const occ = occurrenceById(existing, occurrenceId);
    if (!occ) return { status: 404, body: { message: 'Unknown occurrence.' } };
    const core = cloneCore(occ.core);
    const previous = core.attendees.map((a) => ({ ...a }));
    applyCommon(core, body);
    if (existing.kind === 'vevent') applyEventDates(core, body);
    else applyTaskDates(core, body);
    applyOrganizer(core, cal);
    const failure = checkAttendees(core, previous, ignoreConflicts);
    if (failure) return failure;
    existing.overrides.set(occ.recId ?? 0, core);
    return null;
  }

  const previousAttendees = existing.attendees.map((a) => ({ ...a }));
  const working = cloneCore(existing);
  applyCommon(working, body);
  if (existing.kind === 'vevent') applyEventDates(working, body);
  else applyTaskDates(working, body);
  applyOrganizer(working, cal);
  const probe: Component = { ...existing, ...working, overrides: existing.overrides, exdates: existing.exdates };
  const error = parseRepeat(body['repeat'], probe, working.allDay, working);
  if (error) return { status: 500, body: { message: error } };
  const failure = existing.kind === 'vevent' ? checkAttendees(working, previousAttendees, ignoreConflicts) : null;
  if (failure) return failure;
  Object.assign(existing, working, { repeat: probe.repeat, rdates: probe.rdates });
  commit(existing);
  if (destination && destination.id !== cal.id && canCreateIn(destination)) existing.folder = destination.id;
  return null;
}

function removeComponent(comp: Component): void {
  const index = store.indexOf(comp);
  if (index >= 0) store.splice(index, 1);
}

// ---------------------------------------------------------------------------------------------------------------
// ICS (RFC 5545 writer and a small reader; UIxCalFolderActions.m exportAction / importAction)

function icsEscape(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll(';', '\\;').replaceAll(',', '\\,').replaceAll('\r\n', '\\n').replaceAll('\n', '\\n');
}

function icsUnescape(value: string): string {
  return value.replaceAll('\\n', '\n').replaceAll('\\N', '\n').replaceAll('\\,', ',').replaceAll('\\;', ';').replaceAll('\\\\', '\\');
}

function foldLine(line: string): string {
  const parts: string[] = [];
  let rest = line;
  let limit = 73;
  while (rest.length > limit) {
    parts.push(rest.slice(0, limit));
    rest = rest.slice(limit);
    limit = 72;
  }
  parts.push(rest);
  return parts.join('\r\n ');
}

function icsStamp(t: number): string {
  const d = utcDate(t);
  return `${pad(d.getUTCFullYear(), 4)}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

function icsDateProperty(name: string, t: number, dateOnly: boolean): string {
  return dateOnly ? `${name};VALUE=DATE:${shortDate(t)}` : `${name}:${icsStamp(t)}`;
}

function durationText(alarm: AlarmDef): string {
  const sign = alarm.reference === 'BEFORE' ? '-' : '';
  if (alarm.unit === 'WEEKS') return `${sign}P${alarm.quantity}W`;
  if (alarm.unit === 'DAYS') return `${sign}P${alarm.quantity}D`;
  return `${sign}PT${alarm.quantity}${alarm.unit === 'HOURS' ? 'H' : 'M'}`;
}

function rruleText(rule: RepeatRule, allDay: boolean): string {
  const parts = [`FREQ=${rule.frequency.toUpperCase()}`];
  if (rule.interval > 1) parts.push(`INTERVAL=${rule.interval}`);
  if (rule.count !== null) parts.push(`COUNT=${rule.count}`);
  if (rule.until !== null) parts.push(`UNTIL=${allDay ? shortDate(rule.until) : icsStamp(rule.until)}`);
  if (rule.days.length > 0) parts.push(`BYDAY=${rule.days.map((d) => `${d.occurrence ?? ''}${d.day}`).join(',')}`);
  if (rule.monthdays.length > 0) parts.push(`BYMONTHDAY=${rule.monthdays.join(',')}`);
  if (rule.months.length > 0) parts.push(`BYMONTH=${rule.months.join(',')}`);
  return parts.join(';');
}

function icsComponent(comp: Component, core: Core, recId: number | null): string[] {
  const tag = comp.kind === 'vevent' ? 'VEVENT' : 'VTODO';
  const lines = [`BEGIN:${tag}`, `UID:${comp.id.replace(/\.ics$/, '')}`, `DTSTAMP:${icsStamp(startedAt)}`];
  if (recId !== null) lines.push(icsDateProperty('RECURRENCE-ID', recId, core.allDay));
  if (core.start !== null) lines.push(icsDateProperty('DTSTART', core.start, comp.kind === 'vevent' ? core.allDay : core.startAllDay));
  if (core.end !== null) lines.push(icsDateProperty(comp.kind === 'vevent' ? 'DTEND' : 'DUE', core.end, comp.kind === 'vevent' ? core.allDay : core.dueAllDay));
  lines.push(`SUMMARY:${icsEscape(core.summary)}`);
  if (core.location) lines.push(`LOCATION:${icsEscape(core.location)}`);
  if (core.comment) lines.push(`DESCRIPTION:${icsEscape(core.comment)}`);
  lines.push(`CLASS:${core.classification.toUpperCase()}`);
  if (core.priority > 0) lines.push(`PRIORITY:${core.priority}`);
  if (core.status) lines.push(`STATUS:${core.status.toUpperCase()}`);
  if (comp.kind === 'vevent') lines.push(`TRANSP:${core.transparent ? 'TRANSPARENT' : 'OPAQUE'}`);
  if (core.categories.length > 0) lines.push(`CATEGORIES:${core.categories.map(icsEscape).join(',')}`);
  if (core.completed !== null) lines.push(`COMPLETED:${icsStamp(core.completed)}`);
  if (core.percentComplete !== null) lines.push(`PERCENT-COMPLETE:${core.percentComplete}`);
  if (core.organizer) lines.push(`ORGANIZER;CN=${icsEscape(core.organizer.name)}:mailto:${core.organizer.email}`);
  for (const a of core.attendees) {
    const partstat = a.partstat ? `;PARTSTAT=${a.partstat.toUpperCase()}` : '';
    lines.push(`ATTENDEE;ROLE=${a.role.toUpperCase()}${partstat};CN=${icsEscape(a.name || a.email)}:mailto:${a.email}`);
  }
  if (recId === null) {
    if (comp.repeat) lines.push(`RRULE:${rruleText(comp.repeat, core.allDay)}`);
    for (const date of comp.rdates) lines.push(icsDateProperty('RDATE', date, core.allDay));
    for (const date of comp.exdates) lines.push(icsDateProperty('EXDATE', date, core.allDay));
  }
  if (core.alarm) {
    lines.push(
      'BEGIN:VALARM',
      `ACTION:${core.alarm.action.toUpperCase()}`,
      `TRIGGER${core.alarm.relation === 'END' ? ';RELATED=END' : ''}:${durationText(core.alarm)}`,
      `DESCRIPTION:${icsEscape(core.summary)}`,
      'END:VALARM',
    );
  }
  lines.push(`END:${tag}`);
  return lines;
}

/** Components another user may see in an export: no access hides them, DAndTViewer keeps only the time slot. */
function exportableComponents(cal: CalendarState): Component[] {
  const out: Component[] = [];
  for (const comp of componentsOf(cal)) {
    const access = accessOf(cal, comp.classification);
    if (!access.listed) continue;
    if (access.viewable) {
      out.push(comp);
      continue;
    }
    out.push({
      ...comp,
      summary: hiddenTitle(comp.kind, comp.classification),
      location: '',
      comment: '',
      categories: [],
      attendees: [],
      organizer: null,
      alarm: null,
      attachUrls: [],
      overrides: new Map<number, Core>(),
    });
  }
  return out;
}

function icsCalendar(name: string, comps: Component[]): string {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Inverse inc./SOGo 5.12.13//EN', `X-WR-CALNAME:${icsEscape(name)}`];
  for (const comp of comps) {
    lines.push(...icsComponent(comp, comp, null));
    for (const [recId, override] of comp.overrides) lines.push(...icsComponent(comp, override, recId));
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(foldLine).join('\r\n')}\r\n`;
}

interface IcsLine {
  name: string;
  params: Record<string, string>;
  value: string;
}

function parseIcsLine(line: string): IcsLine | null {
  let colon = -1;
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"') quoted = !quoted;
    if (char === ':' && !quoted) {
      colon = i;
      break;
    }
  }
  if (colon < 0) return null;
  const [name = '', ...rawParams] = line.slice(0, colon).split(';');
  const params: Record<string, string> = {};
  for (const raw of rawParams) {
    const eq = raw.indexOf('=');
    if (eq > 0) params[raw.slice(0, eq).toUpperCase()] = raw.slice(eq + 1).replaceAll('"', '');
  }
  return { name: name.toUpperCase(), params, value: line.slice(colon + 1) };
}

function parseIcsDate(line: IcsLine): { t: number; dateOnly: boolean } | null {
  // eslint-disable-next-line security/detect-unsafe-regex -- fixed-width iCalendar date-time, dev-only input
  const date = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?)?/.exec(line.value);
  if (!date) return null;
  const dateOnly = line.params['VALUE'] === 'DATE' || date[4] === undefined;
  return { t: epochOf(Number(date[1]), Number(date[2]), Number(date[3]), Number(date[4] ?? 0), Number(date[5] ?? 0), Number(date[6] ?? 0)), dateOnly };
}

function parseDuration(value: string): number | null {
  // eslint-disable-next-line security/detect-unsafe-regex -- RFC 5545 duration, short dev-only input
  const match = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value);
  if (!match) return null;
  const seconds = Number(match[2] ?? 0) * 7 * DAY + Number(match[3] ?? 0) * DAY + Number(match[4] ?? 0) * 3600 + Number(match[5] ?? 0) * 60 + Number(match[6] ?? 0);
  return match[1] === '-' ? -seconds : seconds;
}

function parseRrule(value: string): RepeatRule | null {
  const map = new Map<string, string>();
  for (const part of value.split(';')) {
    const [key, val] = part.split('=');
    if (key && val) map.set(key.toUpperCase(), val);
  }
  const frequency = map.get('FREQ')?.toLowerCase();
  if (frequency !== 'daily' && frequency !== 'weekly' && frequency !== 'monthly' && frequency !== 'yearly') return null;
  const until = map.get('UNTIL');
  const untilDate = until ? parseIcsDate({ name: 'UNTIL', params: {}, value: until }) : null;
  return {
    frequency,
    interval: Math.max(1, Number(map.get('INTERVAL') ?? 1) || 1),
    count: map.has('COUNT') ? Number(map.get('COUNT')) || null : null,
    until: untilDate ? untilDate.t : null,
    days: (map.get('BYDAY')?.split(',') ?? [])
      .map((d): DayRule | null => {
        // eslint-disable-next-line security/detect-unsafe-regex -- bounded RRULE BYDAY token from a dev-only import
        const match = /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(d);
        return match?.[2] ? { day: match[2], occurrence: match[1] ? Number(match[1]) : null } : null;
      })
      .filter((d): d is DayRule => d !== null),
    monthdays: (map.get('BYMONTHDAY')?.split(',') ?? []).map(Number).filter((n) => Number.isInteger(n) && n !== 0),
    months: (map.get('BYMONTH')?.split(',') ?? []).map(Number).filter((n) => n >= 1 && n <= 12),
  };
}

interface ParsedBlock {
  tag: Kind;
  lines: IcsLine[];
}

function parseIcsBlocks(content: string): ParsedBlock[] {
  const lines = content
    .replace(/\r?\n[ \t]/g, '')
    .split(/\r?\n/)
    .map(parseIcsLine);
  const blocks: ParsedBlock[] = [];
  let current: ParsedBlock | null = null;
  for (const line of lines) {
    if (!line) continue;
    if (line.name === 'BEGIN' && (line.value === 'VEVENT' || line.value === 'VTODO')) {
      current = { tag: line.value === 'VEVENT' ? 'vevent' : 'vtodo', lines: [] };
    } else if (line.name === 'END' && current && (line.value === 'VEVENT' || line.value === 'VTODO')) {
      blocks.push(current);
      current = null;
    } else if (current) {
      current.lines.push(line);
    }
  }
  return blocks;
}

/** Import: the same VEVENT/VTODO set SOGoAppointmentFolder importCalendar would add; returns the number imported. */
function importIcs(cal: CalendarState, content: string): number {
  let imported = 0;
  const masters = new Map<string, Component>();
  const exceptions: { uid: string; recId: number; core: Core }[] = [];
  for (const block of parseIcsBlocks(content)) {
    const first = (name: string): IcsLine | undefined => block.lines.find((l) => l.name === name);
    const uid = first('UID')?.value ?? newGuid();
    const core = baseCore();
    core.summary = icsUnescape(first('SUMMARY')?.value ?? '');
    core.location = icsUnescape(first('LOCATION')?.value ?? '');
    core.comment = icsUnescape(first('DESCRIPTION')?.value ?? '');
    const cls = first('CLASS')?.value.toLowerCase();
    if (cls === 'private' || cls === 'confidential') core.classification = cls;
    core.status = (first('STATUS')?.value ?? (block.tag === 'vtodo' ? 'NEEDS-ACTION' : 'CONFIRMED')).toLowerCase();
    core.priority = Number(first('PRIORITY')?.value ?? 0) || 0;
    core.transparent = first('TRANSP')?.value.toUpperCase() === 'TRANSPARENT';
    core.categories = block.lines
      .filter((l) => l.name === 'CATEGORIES')
      .flatMap((l) => l.value.split(',').map(icsUnescape))
      .filter((c) => c !== '');
    const dtstart = first('DTSTART');
    const start = dtstart ? parseIcsDate(dtstart) : null;
    const dtend = first(block.tag === 'vevent' ? 'DTEND' : 'DUE');
    const end = dtend ? parseIcsDate(dtend) : null;
    const duration = first('DURATION');
    if (block.tag === 'vevent') {
      core.start = start?.t ?? null;
      core.allDay = start?.dateOnly ?? false;
      const delta = duration ? parseDuration(duration.value) : null;
      core.end = end?.t ?? (core.start === null ? null : core.start + (delta ?? (core.allDay ? DAY : 3600)));
    } else {
      core.start = start?.t ?? null;
      core.startAllDay = start?.dateOnly ?? false;
      core.end = end?.t ?? null;
      core.dueAllDay = end?.dateOnly ?? false;
      const completed = first('COMPLETED');
      core.completed = completed ? (parseIcsDate(completed)?.t ?? null) : null;
      const percent = first('PERCENT-COMPLETE');
      core.percentComplete = percent ? Number(percent.value) : null;
    }
    const organizer = first('ORGANIZER');
    if (organizer) core.organizer = { name: organizer.params['CN'] ?? '', email: organizer.value.replace(/^mailto:/i, '') };
    core.attendees = block.lines
      .filter((l) => l.name === 'ATTENDEE')
      .map((l) => ({
        name: l.params['CN'] ?? '',
        email: l.value.replace(/^mailto:/i, ''),
        partstat: (l.params['PARTSTAT'] ?? 'NEEDS-ACTION').toLowerCase(),
        role: (l.params['ROLE'] ?? 'REQ-PARTICIPANT').toLowerCase(),
        delegatedTo: null,
        delegatedFrom: null,
      }));
    const trigger = first('TRIGGER');
    const triggerSeconds = trigger ? parseDuration(trigger.value) : null;
    if (triggerSeconds !== null) {
      const abs = Math.abs(triggerSeconds);
      const unit = abs % DAY === 0 && abs > 0 ? 'DAYS' : abs % 3600 === 0 && abs > 0 ? 'HOURS' : 'MINUTES';
      core.alarm = {
        action: 'display',
        quantity: abs / (UNIT_SECONDS[unit] ?? 60),
        unit,
        reference: triggerSeconds <= 0 ? 'BEFORE' : 'AFTER',
        relation: trigger?.params['RELATED'] === 'END' ? 'END' : 'START',
        organizer: false,
        attendees: false,
      };
    }
    const recurrenceId = first('RECURRENCE-ID');
    if (recurrenceId) {
      const recId = parseIcsDate(recurrenceId);
      if (recId) exceptions.push({ uid, recId: recId.t, core });
      imported += 1;
      continue;
    }
    const id = `${uid}.ics`;
    const previous = findComponent(cal, id);
    if (previous) removeComponent(previous);
    const comp = makeComponent(cal.id, id, block.tag, core);
    const rrule = first('RRULE');
    comp.repeat = rrule ? parseRrule(rrule.value) : null;
    comp.rdates = block.lines.filter((l) => l.name === 'RDATE').map((l) => parseIcsDate(l)?.t ?? null).filter((t): t is number => t !== null);
    comp.exdates = block.lines.filter((l) => l.name === 'EXDATE').map((l) => parseIcsDate(l)?.t ?? null).filter((t): t is number => t !== null);
    masters.set(uid, comp);
    imported += 1;
  }
  for (const exception of exceptions) masters.get(exception.uid)?.overrides.set(exception.recId, exception.core);
  return imported;
}

function extractUpload(raw: string, contentType: string | undefined): string {
  const boundary = /boundary=("?)([^";]+)\1/i.exec(contentType ?? '')?.[2];
  if (!boundary) return raw;
  const parts = raw.split(`--${boundary}`).slice(1).filter((part) => !part.startsWith('--') && part.trim() !== '');
  const last = parts.at(-1);
  if (last === undefined) return '';
  const crlf = last.indexOf('\r\n\r\n');
  const separator = crlf >= 0 ? crlf + 4 : last.indexOf('\n\n') + 2;
  return last.slice(separator).replace(/\r?\n$/, '');
}

// ---------------------------------------------------------------------------------------------------------------
// Free/busy (SOGoUserHomePage.m readFreeBusyAction)

function freeBusyOf(uid: string, from: number, to: number, now: number): Json {
  const busy: { start: number; end: number }[] = [];
  if (uid === BUSY_UID) {
    busy.push(...busyBlocks(uid, from, to));
  } else {
    const candidates = uid === DEMO_UID ? [...calendars.values()].filter((c) => c.owner === DEMO_UID && c.includeInFreeBusy) : [...calendars.values()].filter((c) => c.owner === uid && c.kind === 'shared');
    for (const cal of candidates) {
      for (const comp of componentsOf(cal, 'vevent')) {
        for (const occ of occurrencesOf(comp, { from, to }, now)) {
          const core = occ.core;
          const mine = core.attendees.find((a) => sameEmail(a.email, uid));
          // c_isopaque, c_status and the user's own partstat decide whether the slot counts as busy
          if (core.transparent || eventStatusCode(core) === 0 || (mine && ['declined', 'tentative', 'delegated'].includes(mine.partstat))) continue;
          if (occ.start !== null) busy.push({ start: occ.start, end: occ.end ?? occ.start + 900 });
        }
      }
    }
  }
  const result: Record<string, Record<string, Record<string, number>>> = {};
  for (const block of busy) {
    for (let q = Math.floor(block.start / QUARTER) * QUARTER; q < block.end; q += QUARTER) {
      if (q + QUARTER <= block.start || q < from || q > to) continue;
      const d = utcDate(q);
      const dayKey = shortDate(q);
      const hourKey = String(d.getUTCHours());
      const hour = ((result[dayKey] ??= {})[hourKey] ??= { '0': 0, '15': 0, '30': 0, '45': 0 });
      hour[String(d.getUTCMinutes())] = 1;
    }
  }
  return result;
}

// ---------------------------------------------------------------------------------------------------------------
// ACLs (UIxAclEditor.m, UIxUserRightsEditor.m, UIxCalUserRightsEditor.m, UIxObjectActions.m)

function aclKeyFor(uid: string): string | null {
  if (uid === DEFAULT_USER || uid === 'anonymous') return uid;
  const user = findDirectoryUser(uid.replace(/^@/, ''));
  if (!user) return null;
  return user.isGroup ? `@${user.uid}` : user.uid;
}

function aclsJson(cal: CalendarState): Json {
  const users: Record<string, Json> = {};
  for (const key of cal.acls.keys()) {
    if (key === cal.owner || key === DEFAULT_USER || key === 'anonymous') continue;
    const info: DirectoryUser | undefined = findDirectoryUser(key.replace(/^@/, ''));
    const entry: Json = { uid: key, userClass: key.startsWith('@') ? 'normal-group' : 'normal-user', isSubscribed: bit(cal.subscribers.has(key)) };
    if (info) {
      entry['cn'] = info.cn;
      entry['c_email'] = info.c_email;
    } else {
      entry['inactive'] = 1;
    }
    users[key] = entry;
  }
  users[DEFAULT_USER] = { uid: DEFAULT_USER, cn: 'Any Authenticated User', userClass: 'public-user' };
  // SOGoEnablePublicAccess = YES in mailcow's sogo.conf, and calendars can be subscribed
  users['anonymous'] = { uid: 'anonymous', cn: 'Public Access', userClass: 'public-user' };
  return { users };
}

function rightsJson(acl: CalendarAcl): Json {
  return {
    Public: acl.Public,
    Confidential: acl.Confidential,
    Private: acl.Private,
    canCreateObjects: bit(acl.canCreateObjects),
    canEraseObjects: bit(acl.canEraseObjects),
  };
}

function updateRights(acl: CalendarAcl, incoming: Json, anonymous: boolean): void {
  const allowed: Right[] = anonymous ? ['None', 'DAndTViewer', 'Viewer'] : ['None', 'DAndTViewer', 'Viewer', 'Responder', 'Modifier'];
  for (const type of ['Public', 'Confidential', 'Private'] as const) {
    const value = asString(incoming[type]);
    const match = allowed.find((r) => r === value);
    if (match) acl[type] = match;
  }
  acl.canCreateObjects = asFlag(incoming['canCreateObjects']) ?? false;
  acl.canEraseObjects = asFlag(incoming['canEraseObjects']) ?? false;
}

function noSuchUser(ctx: MockContext): true {
  ctx.json(403, { message: 'No such user.' });
  return true;
}

function aclRoute(ctx: MockContext, cal: CalendarState, action: string, query: URLSearchParams, body: string): boolean {
  if (cal.owner !== DEMO_UID) return false;
  const uid = query.get('uid') ?? '';
  if (action === 'acls') {
    ctx.json(200, aclsJson(cal));
    return true;
  }
  if (action === 'addUserInAcls' || action === 'removeUserFromAcls') {
    const user = findDirectoryUser(uid);
    if (!user) return noSuchUser(ctx);
    const key = user.isGroup ? `@${user.uid}` : user.uid;
    if (action === 'addUserInAcls') {
      if (!cal.acls.has(key)) cal.acls.set(key, { ...aclFor(cal, DEFAULT_USER) });
    } else {
      cal.acls.delete(key);
      cal.subscribers.delete(key);
    }
    ctx.empty(204);
    return true;
  }
  if (action === 'userRights') {
    const key = uid ? aclKeyFor(uid) : null;
    if (!key) return noSuchUser(ctx);
    ctx.json(200, rightsJson(aclFor(cal, key)));
    return true;
  }
  if (action === 'saveUserRights') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(body || '[]');
    } catch {
      parsed = [];
    }
    for (const item of asRecords(parsed) ?? []) {
      const key = aclKeyFor(asString(item['uid']) ?? '');
      if (!key) return noSuchUser(ctx);
      const acl = { ...aclFor(cal, key) };
      updateRights(acl, isRecord(item['rights']) ? item['rights'] : {}, key === 'anonymous');
      cal.acls.set(key, acl);
    }
    ctx.empty(200);
    return true;
  }
  if (action === 'subscribeUsers') {
    const uids = query.get('uids') ?? '';
    if (!uids) {
      ctx.json(400, { message: "missing 'uids' parameter" });
      return true;
    }
    for (const id of uids.split(',')) {
      const key = aclKeyFor(id);
      if (key) cal.subscribers.add(key);
    }
    ctx.empty(204);
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------------------------
// Web calendars (UIxCalFolderActions.m reloadAction / setCredentialsAction)

function reloadWebCalendar(cal: CalendarState, ctx: MockContext): void {
  if (cal.webUrl.includes('broken')) {
    ctx.json(500, { error: 'http-error' });
    return;
  }
  if (cal.webUrl.includes('secret') && !cal.credentials) {
    ctx.json(401, { error: 'need-auth' });
    return;
  }
  const existing = componentsOf(cal);
  if (existing.length === 0) {
    const day = workDay(10);
    makeComponent(cal.id, `${newGuid()}.ics`, 'vevent', { summary: 'Imported web event', allDay: true, transparent: true, start: day, end: day + DAY });
  }
  ctx.json(200, { imported: componentsOf(cal).length });
}

function webCalendarName(url: string): string {
  try {
    const parsed = new URL(url);
    const last = parsed.pathname.split('/').filter(Boolean).at(-1)?.replace(/\.ics$/i, '');
    return last ? last : parsed.hostname;
  } catch {
    return url;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Responses

function sendText(res: ServerResponse, status: number, contentType: string, content: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': contentType, ...headers });
  res.end(content);
}

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

/**
 * The client sniffs this page (UI/Templates/SchedulerUI/UIxAppointmentEditorTemplate.wox, UIxReminderEditor.wox): the
 * e-mail alarm radio button appears when SOGoEnableEMailAlarms is YES and the Jitsi button when it is enabled; mailcow
 * sets SOGoEnableEMailAlarms = YES, so both markers are present here.
 */
const EDITOR_TEMPLATE = `<md-dialog class="sg-event-editor">
  <md-radio-group ng-model="editor.component.alarm.action">
    <md-radio-button value="display">Display</md-radio-button>
    <md-radio-button value="email">Email</md-radio-button>
  </md-radio-group>
  <md-button class="md-icon-button" type="button" ng-click="editor.addJitsiUrl($event)">Jitsi</md-button>
</md-dialog>
`;

// ---------------------------------------------------------------------------------------------------------------
// Routes

interface Request {
  method: string;
  res: ServerResponse;
  ctx: MockContext;
  query: URLSearchParams;
  contentType: string | undefined;
}

function copyOrMove(ctx: MockContext, cal: CalendarState, comp: Component, moving: boolean, body: Json): boolean {
  const destinationId = asString(body['destination']) || 'personal';
  const destination = visibleCalendars().find((c) => c.id === destinationId);
  if (!destination) {
    ctx.json(404, { message: "Can't find destination calendar." });
    return true;
  }
  if (!canCreateIn(destination)) {
    ctx.json(403, { message: "Can't add event to destination calendar." });
    return true;
  }
  if (moving) {
    if (cal.id !== destination.id && !accessOf(cal, comp.classification).erasable) {
      ctx.json(403, { message: 'Insufficient rights to remove the component from its calendar.' });
      return true;
    }
    comp.folder = destination.id;
  } else {
    // Remove attendees, recurrence exceptions and alarms from the copy
    const copy = makeComponent(destination.id, `${newGuid()}.ics`, comp.kind, cloneCore(comp));
    copy.attendees = [];
    copy.organizer = null;
    copy.alarm = null;
    copy.repeat = comp.repeat ? { ...comp.repeat, days: [...comp.repeat.days] } : null;
    copy.rdates = [...comp.rdates];
  }
  ctx.empty(204);
  return true;
}

function adjust(ctx: MockContext, cal: CalendarState, comp: Component, occurrenceId: string | null, body: Json): boolean {
  const days = asNumber(body['days']);
  const start = asNumber(body['start']);
  const duration = asNumber(body['duration']);
  if (days === undefined && start === undefined && duration === undefined) {
    ctx.json(400, { message: "missing 'days', 'start' and/or 'duration' parameters" });
    return true;
  }
  const occ = occurrenceId === null ? { core: comp as Core, recId: null as number | null } : occurrenceById(comp, occurrenceId);
  if (!occ || occ.core.start === null) {
    ctx.json(404, { message: 'Unknown occurrence.' });
    return true;
  }
  const core = occurrenceId === null ? comp : cloneCore(occ.core);
  const oldEnd = core.end ?? core.start ?? 0;
  const first = occ.core.start;
  const previousEnd = occ.core.end ?? first;
  if (core.allDay) {
    const newStart = first + (days ?? 0) * DAY;
    const length = Math.max(1, Math.round((Math.abs(previousEnd - first) + (duration ?? 0) * 60) / DAY));
    core.start = newStart;
    core.end = newStart + length * DAY;
  } else {
    const newStart = first + (days ?? 0) * DAY + (start ?? 0) * 60;
    core.start = newStart;
    core.end = newStart + (previousEnd - first) + (duration ?? 0) * 60;
  }
  if (occurrenceId === null && comp.repeat?.until) comp.repeat.until += core.end - oldEnd;
  const failure = checkAttendees(core, [], asFlag(body['ignoreConflicts']) === true);
  if (failure) {
    ctx.json(failure.status, failure.body);
    return true;
  }
  if (occurrenceId !== null && occ.recId !== null) comp.overrides.set(occ.recId, core);
  const destinationId = asString(body['destination']);
  const destination = destinationId ? visibleCalendars().find((c) => c.id === destinationId) : undefined;
  if (destination && destination.id !== cal.id && canCreateIn(destination)) comp.folder = destination.id;
  ctx.empty(204);
  return true;
}

function rsvp(ctx: MockContext, cal: CalendarState, comp: Component, occurrenceId: string | null, body: Json): boolean {
  const reply = asNumber(body['reply']) ?? 0;
  const delegatedTo = (asString(body['delegatedTo']) ?? '').trim();
  const states = ['needs-action', 'accepted', 'declined', 'tentative', 'delegated'];
  const state = states[reply] ?? 'delegated';
  if (state === 'delegated' && !delegatedTo) {
    ctx.json(400, { status: 'failure', message: "missing 'delegatedTo' parameter" });
    return true;
  }
  const target = occurrenceId === null ? comp : occurrenceById(comp, occurrenceId)?.core;
  const occ = occurrenceId === null ? undefined : occurrenceById(comp, occurrenceId);
  if (!target || (occurrenceId !== null && !occ)) {
    ctx.json(404, { message: 'Unknown occurrence.' });
    return true;
  }
  const working = occurrenceId === null ? comp : cloneCore(target);
  const classification = asString(body['classification'])?.toLowerCase();
  if (classification === 'public' || classification === 'private' || classification === 'confidential') working.classification = classification;
  const mine = working.attendees.find((a) => sameEmail(a.email, cal.owner));
  if (!mine) {
    ctx.json(403, { message: 'The calendar owner is not an attendee of this component.' });
    return true;
  }
  mine.partstat = state;
  if (state === 'delegated') {
    mine.delegatedTo = delegatedTo;
    if (!working.attendees.some((a) => sameEmail(a.email, delegatedTo))) {
      working.attendees.push({
        name: findDirectoryUser(delegatedTo)?.cn ?? '',
        email: delegatedTo,
        partstat: 'needs-action',
        role: 'req-participant',
        delegatedTo: null,
        delegatedFrom: cal.owner,
      });
    }
  }
  const alarm = parseAlarm(body['alarm']);
  if (isRecord(body['alarm'])) working.alarm = alarm;
  if (occurrenceId !== null && occ?.recId != null) comp.overrides.set(occ.recId, working);
  ctx.empty(204);
  return true;
}

function deleteComponent(ctx: MockContext, cal: CalendarState, comp: Component, occurrenceId: string | null): boolean {
  if (!accessOf(cal, comp.classification).erasable || cal.kind === 'web' && cal.owner !== DEMO_UID) {
    ctx.json(403, { message: 'Insufficient rights to delete this component.' });
    return true;
  }
  if (occurrenceId === null) {
    removeComponent(comp);
  } else {
    const occ = occurrenceById(comp, occurrenceId);
    if (!occ || occ.recId === null) {
      ctx.empty(404);
      return true;
    }
    // Deleting an occurrence adds an exclusion date to the series
    comp.overrides.delete(occ.recId);
    if (!comp.exdates.includes(occ.recId)) comp.exdates.push(occ.recId);
  }
  ctx.empty(204);
  return true;
}

function componentRoute(r: Request, cal: CalendarState, id: string, occurrenceId: string | null, action: string, rawBody: string): boolean {
  const { ctx, res, query, method } = r;
  const now = Math.floor(Date.now() / 1000);
  const body = method === 'POST' ? parseJson(rawBody) : {};
  const comp = findComponent(cal, id);
  if (method === 'POST' && (action === 'save' || action === 'saveAsAppointment' || action === 'saveAsTask')) {
    // UIxAppointmentEditor.m / UIxTaskEditor.m saveAction
    const failure = saveComponent(cal, id, occurrenceId, action, body);
    if (failure) ctx.json(failure.status, failure.body);
    else ctx.json(200, { status: 'success' });
    return true;
  }
  if (!comp) {
    ctx.empty(404);
    return true;
  }
  const occ: Occurrence | undefined =
    occurrenceId === null ? { core: comp, start: comp.start, end: comp.end, recId: null, isException: false } : occurrenceById(comp, occurrenceId);
  if (!occ) {
    ctx.empty(404);
    return true;
  }
  if (method === 'GET' && action === 'view') {
    // UIxAppointmentEditor.m / UIxTaskEditor.m viewAction
    if (!accessOf(cal, comp.classification).viewable) ctx.empty(403);
    else ctx.json(200, viewJson(cal, comp, occ, occurrenceId, query, now));
    return true;
  }
  if (method === 'GET' && action === 'delete') return deleteComponent(ctx, cal, comp, occurrenceId);
  if (method === 'POST' && action === 'rsvpAppointment') return rsvp(ctx, cal, comp, occurrenceId, body);
  if (method === 'POST' && (action === 'copy' || action === 'move')) return copyOrMove(ctx, cal, comp, action === 'move', body);
  if (method === 'POST' && action === 'adjust') return adjust(ctx, cal, comp, occurrenceId, body);
  if (method === 'POST' && action === 'raw') {
    // UIxComponentEditor.m rawAction (the content is HTML-escaped there)
    sendText(res, 200, 'text/plain; charset=utf-8', escapeHtml(icsCalendar(cal.name, [comp])));
    return true;
  }
  return false;
}

function folderRoute(r: Request, cal: CalendarState, action: string, rawBody: string): boolean {
  const { ctx, res, method, query } = r;
  if (aclRoute(ctx, cal, action, query, rawBody)) return true;
  if (method === 'POST' && action === 'save') {
    // UIxCalendarProperties.m savePropertiesAction
    const body = parseJson(rawBody);
    const name = asString(body['name']);
    if (name !== undefined) cal.name = name;
    const color = asString(body['color']);
    if (color !== undefined) cal.color = color;
    const free = asFlag(body['includeInFreeBusy']);
    if (free !== undefined) cal.includeInFreeBusy = free;
    const alarms = asFlag(body['showCalendarAlarms']);
    if (alarms !== undefined) cal.showCalendarAlarms = alarms;
    const tasks = asFlag(body['showCalendarTasks']);
    if (tasks !== undefined) cal.showCalendarTasks = tasks;
    const sync = asFlag(body['synchronize']);
    if (sync !== undefined) cal.synchronize = sync;
    const reload = asFlag(body['reloadOnLogin']);
    if (reload !== undefined && cal.kind === 'web') cal.reloadOnLogin = reload;
    if (isRecord(body['notifications'])) {
      const n = body['notifications'];
      cal.notifyOnPersonalModifications = asFlag(n['notifyOnPersonalModifications']) ?? cal.notifyOnPersonalModifications;
      cal.notifyOnExternalModifications = asFlag(n['notifyOnExternalModifications']) ?? cal.notifyOnExternalModifications;
      cal.notifyUserOnPersonalModifications = asFlag(n['notifyUserOnPersonalModifications']) ?? cal.notifyUserOnPersonalModifications;
    }
    const notified = asString(body['notifiedUserOnPersonalModifications']);
    if (notified !== undefined) cal.notifiedUserOnPersonalModifications = notified;
    ctx.empty(204);
    return true;
  }
  if (method === 'GET' && action === 'delete') {
    // UIxObjectActions.m deleteAction; the default calendar cannot be removed
    if (cal.owner !== DEMO_UID || cal.id === 'personal') {
      ctx.json(403, { message: 'The personal calendar cannot be deleted.' });
      return true;
    }
    for (const comp of componentsOf(cal)) removeComponent(comp);
    calendars.delete(cal.id);
    foldersOrder = foldersOrder?.filter((id) => id !== cal.id) ?? null;
    ctx.empty(204);
    return true;
  }
  if (method === 'GET' && (action === 'subscribe' || action === 'unsubscribe')) {
    // UIxFolderActions.m _subscribeAction answers with the subscription entry for both directions
    if (cal.owner === DEMO_UID) {
      ctx.json(403, { message: 'You cannot (un)subscribe to a folder that you own!' });
      return true;
    }
    const folder = findSharedFolder('calendar', cal.owner, cal.folderName);
    if (!folder) return false;
    if (action === 'unsubscribe') unsubscribe('calendar', folder.id);
    else subscribe('calendar', folder);
    ctx.json(200, subscriptionEntry('calendar', folder));
    return true;
  }
  if (method === 'GET' && (action === 'activateFolder' || action === 'deactivateFolder')) {
    cal.active = action === 'activateFolder';
    ctx.empty(204);
    return true;
  }
  if (method === 'GET' && action === 'canAccessContent') {
    ctx.empty(204);
    return true;
  }
  if (method === 'GET' && action === 'newguid') {
    // UIxFolderActions.m newguidAction
    ctx.json(200, { id: `${newGuid()}.ics`, pid: canCreateIn(cal) ? cal.id : 'personal' });
    return true;
  }
  if (method === 'GET' && action === 'reload' && cal.kind === 'web') {
    reloadWebCalendar(cal, ctx);
    return true;
  }
  if (method === 'POST' && action === 'set-credentials' && cal.kind === 'web') {
    const body = parseJson(rawBody);
    const username = (asString(body['username']) ?? '').trim();
    const password = (asString(body['password']) ?? '').trim();
    if (username && password) {
      cal.credentials = { username, password };
      ctx.empty(204);
    } else {
      ctx.json(400, { message: "missing 'username' and/or 'password' parameters" });
    }
    return true;
  }
  if (method === 'GET' && action === 'export') {
    // UIxCalFolderActions.m exportAction
    sendText(res, 200, 'text/calendar; charset=utf-8', icsCalendar(cal.name, exportableComponents(cal)), {
      'Content-Disposition': `attachment; filename="${cal.name.replaceAll('"', '')}.ics"`,
    });
    return true;
  }
  if (method === 'POST' && action === 'import') {
    // UIxCalFolderActions.m importAction: always 200 text/html; a file that does not start with BEGIN: imports nothing
    if (!canCreateIn(cal)) {
      ctx.json(403, { message: 'Insufficient rights to add components to this calendar.' });
      return true;
    }
    const content = extractUpload(rawBody, r.contentType);
    const imported = content.startsWith('BEGIN:') ? importIcs(cal, content) : 0;
    sendText(res, 200, 'text/html', JSON.stringify({ imported }));
    return true;
  }
  if (method === 'POST' && action === 'batchDelete') {
    // UIxFolderActions.m batchDeleteAction
    const ids = asStringArray(parseJson(rawBody)['uids']);
    if (!ids || ids.length === 0) {
      ctx.json(400, { message: 'At least 1 id required.' });
      return true;
    }
    for (const comp of componentsOf(cal).filter((c) => ids.includes(c.id) && accessOf(cal, c.classification).erasable)) removeComponent(comp);
    ctx.empty(204);
    return true;
  }
  return false;
}

function moduleRoute(r: Request, action: string, rawBody: string): boolean {
  const { ctx, res, method, query } = r;
  const now = Math.floor(Date.now() / 1000);
  if (method === 'GET' && action === 'calendarslist') {
    // UIxCalendarSelector.m calendarsListAction
    ctx.json(200, { calendars: visibleCalendars().map(calendarEntry) });
    return true;
  }
  if (method === 'GET' && action === 'eventsblocks') {
    ctx.json(200, eventsBlocks(query, now));
    return true;
  }
  if (method === 'GET' && action === 'eventslist') {
    ctx.json(200, eventsList(query, now));
    return true;
  }
  if (method === 'GET' && action === 'taskslist') {
    ctx.json(200, tasksList(query, now));
    return true;
  }
  if (method === 'GET' && action === 'alarmslist') {
    ctx.json(200, alarmsList(query, now));
    return true;
  }
  if (method === 'GET' && action === 'activeTasks') {
    // UIxCalListingActions.m activeTasksAction
    const counts: Json = {};
    for (const cal of visibleCalendars()) counts[cal.id] = activeTasks(cal);
    ctx.json(200, counts);
    return true;
  }
  if (method === 'GET' && action === 'UIxAppointmentEditorTemplate') {
    sendText(res, 200, 'text/html; charset=utf-8', EDITOR_TEMPLATE);
    return true;
  }
  if (method !== 'POST') return false;
  const body = parseJson(rawBody);
  if (action === 'createFolder') {
    // UIxParentFolderActions.m createFolderAction
    const name = (asString(body['name']) ?? '').replaceAll(/[<>]/g, '');
    if (!name) {
      ctx.json(400, { message: 'The name is missing' });
    } else if (visibleCalendars().some((c) => c.owner === DEMO_UID && c.name === name)) {
      ctx.json(409, { message: 'That name already exists' });
    } else {
      const created = newCalendarState({ id: newGuid(), name, owner: DEMO_UID, kind: 'own', includeInFreeBusy: true });
      ctx.json(201, { id: created.id });
    }
    return true;
  }
  if (action === 'saveFoldersActivation') {
    for (const [id, value] of Object.entries(body)) {
      const cal = visibleCalendars().find((c) => c.id === id);
      const flag = asFlag(value);
      if (cal && flag !== undefined) cal.active = flag;
    }
    ctx.empty(204);
    return true;
  }
  if (action === 'saveFoldersOrder') {
    // UIxCalMainView.m saveFoldersOrderAction
    foldersOrder = asStringArray(body['folders']) ?? null;
    ctx.empty(204);
    return true;
  }
  if (action === 'saveSelectedList') {
    ctx.empty(204);
    return true;
  }
  if (action === 'addWebCalendar') {
    // UIxCalMainActions.m addWebCalendarAction
    const url = (asString(body['url']) ?? '').trim();
    if (!url) {
      ctx.json(500, { status: 'failure', message: "Missing 'url' parameter" });
      return true;
    }
    const created = newCalendarState({ id: newGuid(), name: webCalendarName(url), owner: DEMO_UID, kind: 'web', webUrl: url });
    ctx.json(200, { name: created.name, id: created.id });
    return true;
  }
  return false;
}

async function calendarRoute(r: Request): Promise<boolean> {
  const { ctx } = r;
  const segments = ctx.segments.slice(1);
  if (r.method === 'GET' && segments.length === 1 && segments[0] === 'UIxAppointmentEditorTemplate') return moduleRoute(r, 'UIxAppointmentEditorTemplate', '');
  const rawBody = r.method === 'POST' ? await ctx.readBody() : '';
  if (segments.length === 1 && segments[0] !== undefined) {
    if (ctx.owner !== DEMO_UID) return false;
    return moduleRoute(r, segments[0], rawBody);
  }
  const [first, second, third, fourth] = segments;
  if (first === undefined || second === undefined) return false;
  const cal = resolveCalendar(ctx, first);
  if (!cal) {
    ctx.json(404, { message: 'Unknown calendar.' });
    return true;
  }
  const exportLike = second === 'export' && ctx.segments[1] !== undefined;
  if (segments.length === 2 || exportLike) return folderRoute(r, cal, second, rawBody);
  if (ctx.owner !== DEMO_UID) return false;
  if (segments.length === 3 && third !== undefined) {
    if (second === 'batchDelete') return folderRoute(r, cal, second, rawBody);
    return componentRoute(r, cal, second, null, third, rawBody);
  }
  if (segments.length === 4 && third !== undefined && fourth !== undefined) return componentRoute(r, cal, second, third, fourth, rawBody);
  return false;
}

export const handle: MockHandler = async (req, res, ctx, url) => {
  const request: Request = {
    method: req.method ?? 'GET',
    res,
    ctx,
    query: url.searchParams,
    contentType: req.headers['content-type'],
  };
  const [first, second] = ctx.segments;
  if (first === 'Calendar') return calendarRoute(request);
  if (request.method === 'GET' && first === 'freebusy.ifb' && second === 'ajaxRead' && ctx.segments.length === 2) {
    // UIxCalendarSelector-independent: SOGoUserHomePage.m readFreeBusyAction
    const sday = request.query.get('sday');
    const eday = request.query.get('eday');
    const from = parseShortDay(sday);
    const to = parseShortDay(eday);
    const now = Math.floor(Date.now() / 1000);
    if (from === null) ctx.json(403, { status: 'failure', message: 'Invalid start date.' });
    else if (to === null) ctx.json(403, { status: 'failure', message: 'Invalid end date.' });
    else if (from > endOfDay(to)) ctx.json(403, { status: 'failure', message: 'Start date is later than end date.' });
    else ctx.json(200, freeBusyOf(request.query.get('uid') ?? ctx.owner, from, endOfDay(to), now));
    return true;
  }
  await Promise.resolve();
  return false;
};

seed();
