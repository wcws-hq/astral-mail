/**
 * Calendar and contacts preferences. Derived from UIxPreferences.wox (calendarsPreferences.html and
 * addressbooksPreferences.html) and Preferences.service.js ($omit merges category names and colours back
 * into SOGoCalendarCategories + SOGoCalendarCategoriesColors; the invitation whitelist becomes {uid: "Name <email>"}).
 */
import { flag, toInt, truthy } from './util.js';

export const DEFAULT_CATEGORY_COLOR = '#aaaaaa';
const WHITELIST_ENTRY = /^(.+)\s<(\S+)>$/;

/** @returns the editable calendar model (defaults and the Calendar part of the settings) */
export function buildCalendarModel(defaults, settings) {
  const names = Array.isArray(defaults.SOGoCalendarCategories) ? defaults.SOGoCalendarCategories : [];
  const colors = defaults.SOGoCalendarCategoriesColors ?? {};
  const calendarSettings = settings.Calendar ?? {};
  return {
    firstDayOfWeek: String(defaults.SOGoFirstDayOfWeek ?? 0),
    dayStartTime: defaults.SOGoDayStartTime ?? '08:00',
    dayEndTime: defaults.SOGoDayEndTime ?? '18:00',
    weekdays: Array.isArray(defaults.SOGoCalendarWeekdays) ? [...defaults.SOGoCalendarWeekdays] : [],
    busyOffHours: truthy(defaults.SOGoBusyOffHours),
    firstWeekOfYear: defaults.SOGoFirstWeekOfYear ?? 'January1',
    defaultCalendar: defaults.SOGoDefaultCalendar ?? 'selected',
    eventsClassification: defaults.SOGoCalendarEventsDefaultClassification ?? 'PUBLIC',
    tasksClassification: defaults.SOGoCalendarTasksDefaultClassification ?? 'PUBLIC',
    defaultReminder: defaults.SOGoCalendarDefaultReminder ?? 'NONE',
    categories: names.map((name) => ({ name, color: colors[name] ?? DEFAULT_CATEGORY_COLOR })),
    invitationNotificationsOnCalDavDisabled: truthy(calendarSettings.InvitationNotificationsOnCalDavDisabled),
    preventInvitations: truthy(calendarSettings.PreventInvitations),
    whitelist: parseWhitelist(calendarSettings.PreventInvitationsWhitelist),
  };
}

/** Whitelist entries as the form shows them: [{uid, name, email}]. */
export function parseWhitelist(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return [];
  return Object.entries(value).map(([uid, text]) => {
    const match = WHITELIST_ENTRY.exec(String(text));
    return match ? { uid, name: match[1], email: match[2] } : { uid, name: String(text), email: '' };
  });
}

/** "Name <email>", the format SOGo's User.$shortFormat() produces and the server stores. */
export function whitelistLabel(entry) {
  if (entry.email === '') return entry.name;
  return entry.name === '' ? entry.email : `${entry.name} <${entry.email}>`;
}

/** Writes the calendar model into copies of defaults and settings. */
export function applyCalendar(defaults, settings, model) {
  defaults.SOGoFirstDayOfWeek = toInt(model.firstDayOfWeek);
  defaults.SOGoDayStartTime = model.dayStartTime;
  defaults.SOGoDayEndTime = model.dayEndTime;
  defaults.SOGoCalendarWeekdays = [...model.weekdays];
  defaults.SOGoBusyOffHours = flag(model.busyOffHours);
  defaults.SOGoFirstWeekOfYear = model.firstWeekOfYear;
  defaults.SOGoDefaultCalendar = model.defaultCalendar;
  defaults.SOGoCalendarEventsDefaultClassification = model.eventsClassification;
  defaults.SOGoCalendarTasksDefaultClassification = model.tasksClassification;
  defaults.SOGoCalendarDefaultReminder = model.defaultReminder;
  defaults.SOGoCalendarCategories = model.categories.map((category) => category.name);
  defaults.SOGoCalendarCategoriesColors = Object.fromEntries(model.categories.map((category) => [category.name, category.color]));

  const calendar = settings.Calendar !== null && typeof settings.Calendar === 'object' ? settings.Calendar : {};
  calendar.InvitationNotificationsOnCalDavDisabled = flag(model.invitationNotificationsOnCalDavDisabled);
  calendar.PreventInvitations = flag(model.preventInvitations);
  calendar.PreventInvitationsWhitelist = Object.fromEntries(model.whitelist.map((entry) => [entry.uid, whitelistLabel(entry)]));
  settings.Calendar = calendar;
}

/** Names must be present and unique ("Duplicate name" in SOGo). */
export function validateNames(names, label) {
  const errors = {};
  const seen = new Map();
  names.forEach((name, index) => {
    const key = name.trim();
    if (key === '') errors[`${label}.${index}`] = 'Enter a name.';
    else if (seen.has(key)) errors[`${label}.${index}`] = 'Duplicate name.';
    seen.set(key, index);
  });
  return errors;
}

export function validateCalendar(model) {
  const errors = validateNames(model.categories.map((category) => category.name), 'categories');
  if (model.weekdays.length === 0) errors.weekdays = 'Choose at least one day.';
  return errors;
}

/** Contacts: categories only (the address book options live in the Mail tab of SOGo's dialog). */
export function buildContactsModel(defaults) {
  const names = Array.isArray(defaults.SOGoContactsCategories) ? defaults.SOGoContactsCategories : [];
  return { categories: names.filter((name) => name !== '') };
}

export function applyContacts(defaults, model) {
  defaults.SOGoContactsCategories = model.categories.map((name) => name.trim());
}

export function validateContacts(model) {
  return validateNames(model.categories, 'categories');
}
