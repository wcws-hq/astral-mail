/**
 * The list of calendars (calendarslist, UI/Scheduler/UIxCalendarSelector.m) and the requests that change it.
 * Derived from js/Scheduler/Calendar.service.js and UIxCalendarProperties.m.
 */

const DEFAULT_COLOR = '#AAAAAA';
/** Colours offered in the calendar colour picker. */
export const COLOR_PALETTE = [
  '#8653ED', '#A374FF', '#EE8FD1', '#E4577D', '#F08D5C', '#EEB47F', '#D8B24A',
  '#7ADBB1', '#2EAE82', '#3B9D8F', '#7DD9DA', '#5C9FEA', '#4A63D9', '#8A8396',
];
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const SHORT_HEX_COLOR = /^#[0-9a-f]{3}$/i;

/** Normalises "#abc" and "#AABBCC"; anything else gives the default colour. */
export function normalizeColor(value) {
  const text = String(value ?? '').trim();
  if (HEX_COLOR.test(text)) return text.toUpperCase();
  if (SHORT_HEX_COLOR.test(text)) return `#${[...text.slice(1)].map((char) => char + char).join('')}`.toUpperCase();
  return DEFAULT_COLOR;
}

/**
 * Normalises one entry of calendarslist.
 * @param {object} data
 * @param {string} login signed-in user id
 */
function normalizeCalendar(data, login) {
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

/** @returns {{own: object[], subscriptions: object[], web: object[]}} the calendars in server order, by kind */
export function groupCalendars(response, login) {
  const groups = { own: [], subscriptions: [], web: [] };
  for (const data of response?.calendars ?? []) {
    const calendar = normalizeCalendar(data, login);
    if (calendar.isWeb) groups.web.push(calendar);
    else if (calendar.isSubscription) groups.subscriptions.push(calendar);
    else groups.own.push(calendar);
  }
  return groups;
}

/** Calendars an item can be created in: own calendars and subscriptions with the "create" right (Calendar.$findAll writable). */
export function writableCalendars(groups) {
  return [...groups.own, ...groups.subscriptions.filter((calendar) => calendar.canCreate)];
}

export function allCalendars(groups) {
  return [...groups.own, ...groups.subscriptions, ...groups.web];
}

/** Body of saveFoldersActivation: calendar id to 1 or 0. */
export function activationPayload(calendars) {
  return Object.fromEntries(calendars.map((calendar) => [calendar.id, calendar.active ? 1 : 0]));
}

/** Body of the properties save (UIxCalendarProperties.m savePropertiesAction). */
export function propertiesPayload(form, calendar) {
  const payload = {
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

/**
 * Where to download a calendar from (js/Scheduler/Calendar.service.js export): GET <owner>/Calendar/<id>.ics/export.
 * For a subscription the owner and file name come from its WebDAV ICS URL ".../dav/<owner>/Calendar/<name>.ics".
 * @returns {{path: string[], owner?: string, fileName: string}}
 */
export function exportRequest(calendar) {
  const fileName = `${calendar.name}.ics`;
  if (!calendar.isSubscription) return { path: ['Calendar', `${calendar.id}.ics`, 'export'], fileName };
  const url = calendar.urls.webDavICSURL ?? '';
  const index = url.indexOf('/dav/');
  const parts = index >= 0 ? url.slice(index + 5).split('/').filter(Boolean) : [];
  if (parts.length >= 3) {
    return { path: ['Calendar', decodeURIComponent(parts.at(-1)), 'export'], owner: decodeURIComponent(parts[0]), fileName };
  }
  return { path: ['Calendar', `${calendar.id}.ics`, 'export'], owner: calendar.owner, fileName };
}

/** The CalDAV and feed addresses of a calendar for the links dialog (SOGo's UIxCalendarFolderLinksTemplate shows the same values). */
export function calendarLinks(calendar) {
  const urls = calendar.urls;
  if (calendar.isWeb) return [{ label: 'Web calendar address', url: urls.webCalendarURL ?? '' }];
  return [
    { label: 'CalDAV address', url: urls.calDavURL ?? '', hint: 'For calendar apps on your phone or computer.' },
    { label: 'WebDAV ICS address', url: urls.webDavICSURL ?? '', hint: 'A read-only feed other calendars can subscribe to.' },
    { label: 'WebDAV XML address', url: urls.webDavXMLURL ?? '' },
    { label: 'Public CalDAV address', url: urls.publicCalDavURL ?? '' },
    { label: 'Public WebDAV ICS address', url: urls.publicWebDavICSURL ?? '' },
    { label: 'Public WebDAV XML address', url: urls.publicWebDavXMLURL ?? '' },
  ];
}

/** Colour of an event in the grid: its calendar's colour. */
export function colorFor(calendarsById, pid) {
  return calendarsById.get(pid)?.color ?? DEFAULT_COLOR;
}

/**
 * Text colour that stays readable on a calendar colour. Same brightness rule as SOGo's
 * UIxCalendarSelector.m contrastingTextColor.
 */
export function contrastingText(color) {
  const hex = normalizeColor(color).slice(1);
  const [red, green, blue] = [0, 2, 4].map((index) => Number.parseInt(hex.slice(index, index + 2), 16));
  return 0.299 * red + 0.587 * green + 0.114 * blue < 144 ? '#ffffff' : '#1b1526';
}

/**
 * The calendar new items go to. SOGoDefaultCalendar is "selected", "personal" or "first"; "first" means the
 * first active writable calendar and everything else the personal one (js Calendar.service.js $defaultCalendar).
 * Falls back to any writable calendar.
 */
export function defaultCalendarId(groups, preference) {
  const writable = writableCalendars(groups);
  if (preference === 'first') {
    const first = writable.find((calendar) => calendar.active);
    if (first) return first.id;
  }
  return (writable.find((calendar) => calendar.id === 'personal') ?? writable[0])?.id ?? 'personal';
}

/** Seconds between automatic refreshes for SOGoRefreshViewCheck, or 0 for "manually" and unknown values. */
export function refreshSeconds(value) {
  const table = {
    every_minute: 60,
    every_2_minutes: 120,
    every_5_minutes: 300,
    every_10_minutes: 600,
    every_20_minutes: 1200,
    every_30_minutes: 1800,
    once_per_hour: 3600,
  };
  return table[value] ?? 0;
}
