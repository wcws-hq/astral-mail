/**
 * text/calendar parts and .ics attachments (RFC 5545, carried in mail by RFC 6047 and used with RFC 5546's methods) to
 * CalendarEntity values, parsed with ical.js. Times are resolved here: a UTC time, a time with a TZID (taken from the
 * file's own VTIMEZONE, else read as an IANA name) or a floating time, with the offset the sender meant. A part that does
 * not parse is skipped. The same event in the text/calendar part and the .ics attachment (the usual shape) becomes one.
 */
import ICAL from 'ical.js';
import type { CalendarEntity, RecurrenceRule, ResolvedTime } from '../model.ts';
import { cleanParagraphs, cleanText } from '../values.ts';

const MAX_PARTS = 8;
const MAX_PART_CHARS = 512 * 1024;
const MAX_EVENTS_PER_PART = 40;
const MAX_ENTITIES = 12;
const MAX_ATTENDEES = 100;
const MIN_YEAR = 1990;
const MAX_YEAR = 2100;
const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const FREQUENCIES: readonly string[] = ['SECONDLY', 'MINUTELY', 'HOURLY', 'DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'];
const DAY_RULE = /^[+-]?\d{0,2}(?:MO|TU|WE|TH|FR|SA|SU)$/;
const EMAIL = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,255}$/;
const CONFERENCE_PROPERTIES: readonly string[] = ['conference', 'x-google-conference', 'x-microsoft-skypeteamsmeetingurl', 'x-microsoft-onlinemeetingconferencelink'];

export interface CalendarPart {
  readonly text: string;
  /** The `method` parameter of the part's Content-Type, used when the calendar has no METHOD line. */
  readonly method: string | null;
}

const pad = (value: number, width = 2): string => String(value).padStart(width, '0');

function isIana(zone: string): boolean {
  if (zone.length > 64 || !/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(zone)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Offset in seconds that `zone` (an IANA name) has at the local wall-clock time `wall` (milliseconds, read as UTC). */
function ianaOffset(zone: string, wall: number): number {
  const format = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  const offsetAt = (instant: number): number => {
    const parts = Object.fromEntries(format.formatToParts(new Date(instant)).map((part) => [part.type, Number(part.value)]));
    return (Date.UTC(parts['year'] ?? 0, (parts['month'] ?? 1) - 1, parts['day'] ?? 1, parts['hour'] ?? 0, parts['minute'] ?? 0, parts['second'] ?? 0) - instant) / MS_PER_SECOND;
  };
  const first = offsetAt(wall);
  return offsetAt(wall - first * MS_PER_SECOND);
}

function offsetText(seconds: number): string {
  const minutes = Math.abs(seconds) / SECONDS_PER_MINUTE;
  return `${seconds < 0 ? '-' : '+'}${pad(Math.floor(minutes / 60))}:${pad(Math.round(minutes % 60))}`;
}

type Zones = ReadonlyMap<string, { readonly timezone: ICAL.Timezone; readonly location: string | null }>;

const MAX_ZONE_PARTS = 16;
const MAX_ZONE_DATES = 40;
/** The rule parts a real time zone uses to name its one changeover day of the year, with the most values each may list. */
const ZONE_RULE_PARTS: Readonly<Record<string, number>> = { BYMONTH: 1, BYDAY: 1, BYMONTHDAY: 7 };

/**
 * Whether a file's own VTIMEZONE reads like a real time zone: a few STANDARD and DAYLIGHT parts, each changing over at most
 * once a year on one named day (FREQ=YEARLY with BYMONTH, BYDAY or BYMONTHDAY) or on a few listed dates. ical.js expands
 * such a rule from its first year to the year of the event, so a rule that repeats every day or every second (a 600 byte
 * invitation) would keep it busy for minutes or hours and use up the memory. Such a zone is not used: the time then
 * falls back to the IANA name, or to a floating time.
 */
function isPlainZone(component: ICAL.Component): boolean {
  const parts = component.getAllSubcomponents();
  if (parts.length === 0 || parts.length > MAX_ZONE_PARTS) return false;
  return parts.every((part) => {
    const dates = part.getAllProperties('rdate').reduce((count, property) => count + property.getValues().length, 0);
    const rules = part.getAllProperties('rrule');
    if (dates > MAX_ZONE_DATES || rules.length > 1) return false;
    const rule: unknown = rules[0]?.getFirstValue();
    if (rule === undefined) return true;
    if (!(rule instanceof ICAL.Recur) || rule.freq !== 'YEARLY') return false;
    return Object.entries(rule.parts as Record<string, unknown[]>).every(([name, values]) => values.length <= (ZONE_RULE_PARTS[name] ?? 0));
  });
}

function readZones(calendar: ICAL.Component): Map<string, { timezone: ICAL.Timezone; location: string | null }> {
  const zones = new Map<string, { timezone: ICAL.Timezone; location: string | null }>();
  for (const component of calendar.getAllSubcomponents('vtimezone').slice(0, 20)) {
    const tzid = component.getFirstPropertyValue('tzid');
    if (typeof tzid !== 'string' || !isPlainZone(component)) continue;
    const location = component.getFirstPropertyValue('x-lic-location');
    zones.set(tzid, { timezone: new ICAL.Timezone({ component, tzid }), location: typeof location === 'string' && isIana(location) ? location : null });
  }
  return zones;
}

function resolveTime(property: ICAL.Property | null, zones: Zones): ResolvedTime | null {
  const tzid = property?.getParameter('tzid');
  return resolveValue(property?.getFirstValue(), typeof tzid === 'string' ? tzid : null, zones);
}

function resolveValue(value: unknown, tzid: string | null, zones: Zones): ResolvedTime | null {
  if (!(value instanceof ICAL.Time)) return null;
  const { year, month, day, hour, minute, second } = value;
  if (year < MIN_YEAR || year > MAX_YEAR) return null;
  const date = `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
  const wall = Date.UTC(year, month - 1, day, value.isDate ? 0 : hour, value.isDate ? 0 : minute, value.isDate ? 0 : second);
  if (value.isDate) return { iso: date, zone: null, allDay: true, floating: false, ms: wall };
  const clock = `${date}T${pad(hour)}:${pad(minute)}:${pad(second)}`;
  if (value.zone === ICAL.Timezone.utcTimezone) return { iso: `${clock}Z`, zone: 'UTC', allDay: false, floating: false, ms: wall };
  if (typeof tzid === 'string') {
    const own = zones.get(tzid);
    let offset: number | undefined;
    let name: string | null = null;
    if (own) {
      offset = own.timezone.utcOffset(value);
      name = isIana(tzid) ? tzid : own.location;
    } else if (isIana(tzid)) {
      offset = ianaOffset(tzid, wall);
      name = tzid;
    }
    if (offset !== undefined && Number.isFinite(offset)) return { iso: `${clock}${offsetText(offset)}`, zone: name, allDay: false, floating: false, ms: wall - offset * MS_PER_SECOND };
  }
  // No zone, or one nobody can resolve: the wall clock of whoever reads it.
  return { iso: clock, zone: null, allDay: false, floating: true, ms: wall };
}

function text(component: ICAL.Component, name: string): string {
  const value = component.getFirstPropertyValue(name);
  return typeof value === 'string' ? value : '';
}

function person(property: ICAL.Property): { name: string; email: string; partstat: string; role: string } | null {
  const value = property.getFirstValue();
  if (typeof value !== 'string' || !/^mailto:/i.test(value)) return null;
  const email = decodeURIComponent(value.slice('mailto:'.length).split('?')[0] ?? '').trim().toLowerCase();
  if (!EMAIL.test(email)) return null;
  const param = (name: string): string => {
    const raw = property.getParameter(name);
    return typeof raw === 'string' ? raw : '';
  };
  return { name: param('cn').slice(0, 200), email, partstat: param('partstat').toLowerCase() || 'needs-action', role: param('role').toLowerCase() };
}

function readRule(event: ICAL.Component, zones: Zones): RecurrenceRule | null {
  const rule = event.getFirstPropertyValue('rrule');
  if (!(rule instanceof ICAL.Recur) || !FREQUENCIES.includes(rule.freq)) return null;
  const parts = rule.parts as Record<string, (string | number)[] | undefined>;
  const byDay = (parts['BYDAY'] ?? []).map(String).filter((entry) => DAY_RULE.test(entry)).slice(0, 7);
  const numbers = (key: string, low: number, high: number): number[] =>
    (parts[key] ?? []).map(Number).filter((entry) => Number.isInteger(entry) && entry >= low && entry <= high).slice(0, 31);
  const until = rule.until instanceof ICAL.Time ? (resolveValue(rule.until, null, zones)?.iso ?? null) : null;
  return {
    freq: rule.freq as RecurrenceRule['freq'],
    interval: Math.min(Math.max(rule.interval || 1, 1), 999),
    byDay,
    byMonthDay: numbers('BYMONTHDAY', -31, 31),
    byMonth: numbers('BYMONTH', 1, 12),
    count: typeof rule.count === 'number' && rule.count > 0 && rule.count < 100_000 ? rule.count : null,
    until,
    complex: Object.keys(parts).some((key) => key !== 'BYDAY' && key !== 'BYMONTHDAY' && key !== 'BYMONTH'),
  };
}

function readEvent(event: ICAL.Component, method: string | null, zones: Zones): CalendarEntity | null {
  const uid = cleanText(text(event, 'uid'), 255);
  const start = resolveTime(event.getFirstProperty('dtstart'), zones);
  if (uid === undefined || !start) return null;
  let end = resolveTime(event.getFirstProperty('dtend'), zones);
  if (!end) {
    const duration = event.getFirstPropertyValue('duration');
    const seconds = duration instanceof ICAL.Duration ? duration.toSeconds() : 0;
    if (!start.allDay && seconds > 0 && seconds < 366 * 86_400) end = shifted(start, seconds);
  }
  const sequence = Number(event.getFirstPropertyValue('sequence'));
  const attendees = event
    .getAllProperties('attendee')
    .slice(0, MAX_ATTENDEES)
    .map(person)
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  const organizerProperty = event.getFirstProperty('organizer');
  const organizer = organizerProperty ? person(organizerProperty) : null;
  const conferenceUrls = CONFERENCE_PROPERTIES.flatMap((name) => event.getAllProperties(name).map((property) => property.getFirstValue()))
    .filter((value): value is string => typeof value === 'string')
    .slice(0, 5);
  return {
    kind: 'ical',
    method,
    uid,
    sequence: Number.isInteger(sequence) && sequence >= 0 && sequence < 1_000_000 ? sequence : 0,
    summary: cleanText(text(event, 'summary'), 200) ?? '',
    description: cleanParagraphs(text(event, 'description'), 2000, 40) ?? '',
    location: cleanText(text(event, 'location'), 300) ?? '',
    url: text(event, 'url').slice(0, 2048),
    status: text(event, 'status').toUpperCase().slice(0, 16),
    start,
    end,
    organizer: organizer ? { name: organizer.name, email: organizer.email } : null,
    attendees,
    recurrence: readRule(event, zones),
    recurrenceId: event.hasProperty('recurrence-id'),
    conferenceUrls,
  };
}

/** The start moved on by `seconds`, written in the start's own shape: the same zone offset, `Z`, or floating. */
function shifted(start: ResolvedTime, seconds: number): ResolvedTime {
  const ms = start.ms + seconds * MS_PER_SECOND;
  if (start.floating) return { iso: new Date(ms).toISOString().slice(0, 19), zone: null, allDay: false, floating: true, ms };
  const match = /([+-])(\d{2}):(\d{2})$/.exec(start.iso);
  const offset = match ? (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3])) * SECONDS_PER_MINUTE : 0;
  const local = new Date(ms + offset * MS_PER_SECOND).toISOString().slice(0, 19);
  return { iso: `${local}${match ? offsetText(offset) : 'Z'}`, zone: start.zone, allDay: false, floating: false, ms };
}

function readCalendar(part: CalendarPart): CalendarEntity[] {
  let parsed: unknown;
  try {
    parsed = ICAL.parse(part.text);
  } catch {
    return [];
  }
  const calendars = Array.isArray(parsed) && typeof parsed[0] === 'string' ? [parsed] : Array.isArray(parsed) ? (parsed as unknown[]) : [];
  const found: CalendarEntity[] = [];
  for (const jcal of calendars.slice(0, 4)) {
    try {
      const calendar = new ICAL.Component(jcal as unknown[]);
      const zones = readZones(calendar);
      const methodLine = calendar.getFirstPropertyValue('method');
      const method = (typeof methodLine === 'string' && methodLine !== '' ? methodLine : (part.method ?? '')).toUpperCase().slice(0, 16) || null;
      for (const event of calendar.getAllSubcomponents('vevent').slice(0, MAX_EVENTS_PER_PART)) {
        const entity = readEvent(event, method, zones);
        if (entity) found.push(entity);
      }
    } catch {
      continue;
    }
  }
  return found;
}

/**
 * The events of the given calendar parts. The same event (UID and recurrence override) in several parts, or twice, is kept once,
 * as the copy with the highest SEQUENCE.
 */
export function extractCalendars(parts: readonly CalendarPart[]): CalendarEntity[] {
  const byKey = new Map<string, CalendarEntity>();
  for (const part of parts.slice(0, MAX_PARTS)) {
    if (part.text.length > MAX_PART_CHARS) continue;
    for (const entity of readCalendar(part)) {
      const key = `${entity.uid}|${entity.recurrenceId ? 'override' : 'master'}`;
      const kept = byKey.get(key);
      if (!kept || entity.sequence > kept.sequence) byKey.set(key, entity);
    }
  }
  return [...byKey.values()].slice(0, MAX_ENTITIES);
}
