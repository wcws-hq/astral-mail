/**
 * The list of calendars (calendarslist, UI/Scheduler/UIxCalendarSelector.m) and the payloads of the requests that change
 * it. Derived from js/Scheduler/Calendar.service.js and UIxCalendarProperties.m. Port of web/js/views/calendar/calendars.js.
 */

const DEFAULT_COLOR = '#AAAAAA';
/** Colours offered in the calendar colour picker. */
export const COLOR_PALETTE = [
  '#8653ED',
  '#A374FF',
  '#EE8FD1',
  '#E4577D',
  '#F08D5C',
  '#EEB47F',
  '#D8B24A',
  '#7ADBB1',
  '#2EAE82',
  '#3B9D8F',
  '#7DD9DA',
  '#5C9FEA',
  '#4A63D9',
  '#8A8396',
];
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const SHORT_HEX_COLOR = /^#[0-9a-f]{3}$/i;

/** Normalises "#abc" and "#AABBCC"; anything else gives the default colour. */
export function normalizeColor(value: unknown): string {
  const text = String(value ?? '').trim();
  if (HEX_COLOR.test(text)) return text.toUpperCase();
  if (SHORT_HEX_COLOR.test(text)) return `#${[...text.slice(1)].map((char) => char + char).join('')}`.toUpperCase();
  return DEFAULT_COLOR;
}

/** The CalDAV and feed addresses SOGo reports for a calendar. */
export interface CalendarUrls {
  calDavURL?: string;
  webDavICSURL?: string;
  webDavXMLURL?: string;
  publicCalDavURL?: string;
  publicWebDavICSURL?: string;
  publicWebDavXMLURL?: string;
  webCalendarURL?: string;
}

export interface CalendarInfo {
  id: string;
  name: string;
  /** "#RRGGBB" */
  color: string;
  active: boolean;
  owner: string;
  isWeb: boolean;
  isOwned: boolean;
  isSubscription: boolean;
  canCreate: boolean;
  canErase: boolean;
  includeInFreeBusy: boolean;
  showAlarms: boolean;
  showTasks: boolean;
  /** Whether the calendar is offered to CalDAV clients; null when SOGo does not say. */
  synchronize: boolean | null;
  reloadOnLogin: boolean;
  activeTasks: number;
  notifications: { personal: boolean; external: boolean; notifyUser: boolean } | null;
  notifiedUser: string;
  urls: CalendarUrls;
}

export interface CalendarGroups {
  own: CalendarInfo[];
  subscriptions: CalendarInfo[];
  web: CalendarInfo[];
}

interface RawCalendar {
  id?: unknown;
  name?: unknown;
  color?: unknown;
  active?: unknown;
  owner?: unknown;
  isWebCalendar?: unknown;
  acls?: { objectCreator?: unknown; objectEraser?: unknown };
  includeInFreeBusy?: unknown;
  showCalendarAlarms?: unknown;
  showCalendarTasks?: unknown;
  synchronize?: unknown;
  reloadOnLogin?: unknown;
  activeTasks?: unknown;
  notifications?: {
    notifyOnPersonalModifications?: unknown;
    notifyOnExternalModifications?: unknown;
    notifyUserOnPersonalModifications?: unknown;
  } | null;
  notifiedUserOnPersonalModifications?: unknown;
  urls?: CalendarUrls;
}

/** Normalises one entry of calendarslist; `login` is the signed-in user id. */
function normalizeCalendar(data: RawCalendar, login: string): CalendarInfo {
  const isWeb = Boolean(Number(data.isWebCalendar));
  const owned = data.owner === login;
  const notifications = data.notifications ?? null;
  return {
    id: String(data.id),
    name: String(data.name ?? data.id),
    color: normalizeColor(data.color),
    active: Boolean(Number(data.active)),
    owner: String(data.owner ?? ''),
    isWeb,
    isOwned: owned,
    isSubscription: !isWeb && !owned,
    canCreate: Boolean(Number(data.acls?.objectCreator)),
    canErase: Boolean(Number(data.acls?.objectEraser)),
    includeInFreeBusy: Boolean(Number(data.includeInFreeBusy)),
    showAlarms: Boolean(Number(data.showCalendarAlarms)),
    showTasks: Boolean(Number(data.showCalendarTasks)),
    synchronize: data.synchronize === undefined ? null : Boolean(Number(data.synchronize)),
    reloadOnLogin: Boolean(Number(data.reloadOnLogin)),
    activeTasks: Number(data.activeTasks) || 0,
    notifications: notifications
      ? {
          personal: Boolean(Number(notifications.notifyOnPersonalModifications)),
          external: Boolean(Number(notifications.notifyOnExternalModifications)),
          notifyUser: Boolean(Number(notifications.notifyUserOnPersonalModifications)),
        }
      : null,
    notifiedUser: String(data.notifiedUserOnPersonalModifications ?? ''),
    urls: data.urls ?? {},
  };
}

/** The calendars of a calendarslist response in server order, by kind. */
export function groupCalendars(response: unknown, login: string): CalendarGroups {
  const groups: CalendarGroups = { own: [], subscriptions: [], web: [] };
  const calendars = (response as { calendars?: RawCalendar[] } | null)?.calendars ?? [];
  for (const data of calendars) {
    const calendar = normalizeCalendar(data, login);
    if (calendar.isWeb) groups.web.push(calendar);
    else if (calendar.isSubscription) groups.subscriptions.push(calendar);
    else groups.own.push(calendar);
  }
  return groups;
}

/** Calendars an event can be created in: own calendars and subscriptions with the "create" right (Calendar.$findAll writable). */
export function writableCalendars(groups: CalendarGroups): CalendarInfo[] {
  return [...groups.own, ...groups.subscriptions.filter((calendar) => calendar.canCreate)];
}

export function allCalendars(groups: CalendarGroups): CalendarInfo[] {
  return [...groups.own, ...groups.subscriptions, ...groups.web];
}

/** Body of saveFoldersActivation: calendar id to 1 or 0. */
export function activationPayload(calendars: readonly Pick<CalendarInfo, 'id' | 'active'>[]): Record<string, number> {
  return Object.fromEntries(calendars.map((calendar) => [calendar.id, calendar.active ? 1 : 0]));
}

/** The calendar properties form. */
export interface CalendarForm {
  name: string;
  color: string;
  includeInFreeBusy: boolean;
  showAlarms: boolean;
  showTasks: boolean;
  synchronize: boolean;
  reloadOnLogin: boolean;
  notifyPersonal: boolean;
  notifyExternal: boolean;
  notifyUser: boolean;
  notifiedUser: string;
}

export interface PropertiesPayload {
  name: string;
  color: string;
  includeInFreeBusy: number;
  showCalendarAlarms: number;
  showCalendarTasks: number;
  synchronize?: number;
  reloadOnLogin?: number;
  notifications?: {
    notifyOnPersonalModifications: number;
    notifyOnExternalModifications: number;
    notifyUserOnPersonalModifications: number;
  };
  notifiedUserOnPersonalModifications?: string;
}

/** Body of the properties save (UIxCalendarProperties.m savePropertiesAction). */
export function propertiesPayload(form: CalendarForm, calendar: CalendarInfo): PropertiesPayload {
  const payload: PropertiesPayload = {
    name: form.name.trim(),
    color: normalizeColor(form.color),
    includeInFreeBusy: form.includeInFreeBusy ? 1 : 0,
    showCalendarAlarms: form.showAlarms ? 1 : 0,
    showCalendarTasks: form.showTasks ? 1 : 0,
  };
  if (calendar.synchronize !== null && !calendar.isWeb) payload.synchronize = form.synchronize ? 1 : 0;
  if (calendar.isWeb) payload.reloadOnLogin = form.reloadOnLogin ? 1 : 0;
  if (calendar.notifications && calendar.isOwned && !calendar.isWeb) {
    payload.notifications = {
      notifyOnPersonalModifications: form.notifyPersonal ? 1 : 0,
      notifyOnExternalModifications: form.notifyExternal ? 1 : 0,
      notifyUserOnPersonalModifications: form.notifyUser ? 1 : 0,
    };
    payload.notifiedUserOnPersonalModifications = form.notifyUser ? form.notifiedUser.trim() : '';
  }
  return payload;
}

/** The CalDAV and feed addresses of a calendar for the links screen (SOGo's UIxCalendarFolderLinksTemplate shows the same values). */
export function calendarLinks(calendar: CalendarInfo): { label: string; url: string; hint?: string }[] {
  const urls = calendar.urls;
  if (calendar.isWeb) return [{ label: 'Web calendar address', url: urls.webCalendarURL ?? '' }];
  return [
    { label: 'CalDAV address', url: urls.calDavURL ?? '', hint: 'For calendar apps on your phone or computer.' },
    {
      label: 'WebDAV ICS address',
      url: urls.webDavICSURL ?? '',
      hint: 'A read-only feed other calendars can subscribe to.',
    },
    { label: 'WebDAV XML address', url: urls.webDavXMLURL ?? '' },
    { label: 'Public CalDAV address', url: urls.publicCalDavURL ?? '' },
    { label: 'Public WebDAV ICS address', url: urls.publicWebDavICSURL ?? '' },
    { label: 'Public WebDAV XML address', url: urls.publicWebDavXMLURL ?? '' },
  ];
}

/** Colour of an event in the grid: its calendar's colour. */
export function colorFor(calendarsById: ReadonlyMap<string, CalendarInfo>, pid: string): string {
  return calendarsById.get(pid)?.color ?? DEFAULT_COLOR;
}

/**
 * Text colour that stays readable on a calendar colour. Same brightness rule as SOGo's
 * UIxCalendarSelector.m contrastingTextColor.
 */
export function contrastingText(color: string): string {
  const hex = normalizeColor(color).slice(1);
  const [red = 0, green = 0, blue = 0] = [0, 2, 4].map((index) => Number.parseInt(hex.slice(index, index + 2), 16));
  return 0.299 * red + 0.587 * green + 0.114 * blue < 144 ? '#ffffff' : '#1b1526';
}

/**
 * The calendar new events go to. SOGoDefaultCalendar is "selected", "personal" or "first"; "first" means the
 * first active writable calendar and everything else the personal one (js Calendar.service.js $defaultCalendar).
 * Falls back to any writable calendar.
 */
export function defaultCalendarId(groups: CalendarGroups, preference: string | undefined): string {
  const writable = writableCalendars(groups);
  if (preference === 'first') {
    const first = writable.find((calendar) => calendar.active);
    if (first) return first.id;
  }
  return (writable.find((calendar) => calendar.id === 'personal') ?? writable[0])?.id ?? 'personal';
}
