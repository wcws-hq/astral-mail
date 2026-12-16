/**
 * Vacation auto-reply (defaults.Vacation). Derived from Preferences.service.js (constructor conversions and
 * $omit), UIxPreferences.wox (mailVacationTab) and SOGoSieveManager.m. Dates are sent as epoch seconds of the
 * local midnight of the chosen day and times as "HH:MM", exactly like SOGo's own UI does.
 */
import { flag, isEmail, splitAddresses, toInt, truthy } from './util.js';

const DEFAULT_DAYS_BETWEEN_RESPONSES = 7;
const SECONDS = 1000;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_START_HOUR = '17:00';
const DEFAULT_END_HOUR = '08:00';

/** "YYYY-MM-DD" in the browser's time zone. */
function localDateString(date) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Epoch seconds of the local midnight of "YYYY-MM-DD" (Date.getTime()/1000 of md-datepicker's value). */
export function dateStringToEpoch(text) {
  const [year, month, day] = text.split('-').map(Number);
  return new Date(year, month - 1, day).getTime() / SECONDS;
}

export function epochToDateString(seconds) {
  return localDateString(new Date(Number(seconds) * SECONDS));
}

function hourOf(time, fallback) {
  const hours = toInt(String(time ?? '').split(':')[0], Number.NaN);
  return Number.isNaN(hours) ? fallback : `${String(hours).padStart(2, '0')}:00`;
}

/**
 * @param {object} defaults
 * @param {string[]} defaultEmailAddresses addresses SOGo offers when none are set
 * @param {Date} [today]
 */
export function buildVacationModel(defaults, defaultEmailAddresses, today = new Date()) {
  const vacation = defaults.Vacation ?? {};
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  const dayAfter = new Date(tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate() + 1);
  const addresses = splitAddresses(typeof vacation.autoReplyEmailAddresses === 'string' ? vacation.autoReplyEmailAddresses.split(/, */) : vacation.autoReplyEmailAddresses);
  const startDateEnabled = Boolean(vacation.startDate) && truthy(vacation.startDateEnabled ?? 1);
  const endDateEnabled = Boolean(vacation.endDate) && truthy(vacation.endDateEnabled ?? 1);
  const startTimeEnabled = Boolean(vacation.startTime) && truthy(vacation.startTimeEnabled ?? 1);
  const endTimeEnabled = Boolean(vacation.endTime) && truthy(vacation.endTimeEnabled ?? 1);
  return {
    enabled: truthy(vacation.enabled),
    customSubjectEnabled: truthy(vacation.customSubjectEnabled),
    customSubject: vacation.customSubject ?? '',
    autoReplyText: vacation.autoReplyText ?? '',
    addresses: addresses.length > 0 ? addresses : [...defaultEmailAddresses],
    daysBetweenResponse: toInt(vacation.daysBetweenResponse, DEFAULT_DAYS_BETWEEN_RESPONSES),
    ignoreLists: truthy(vacation.ignoreLists),
    alwaysSend: truthy(vacation.alwaysSend),
    discardMails: truthy(vacation.discardMails),
    startDateEnabled,
    startDate: vacation.startDate ? epochToDateString(vacation.startDate) : localDateString(tomorrow),
    endDateEnabled,
    endDate: vacation.endDate ? epochToDateString(vacation.endDate) : localDateString(dayAfter),
    startTimeEnabled,
    startTime: vacation.startTime ? String(vacation.startTime) : hourOf(defaults.SOGoDayEndTime, DEFAULT_START_HOUR),
    endTimeEnabled,
    endTime: vacation.endTime ? String(vacation.endTime) : hourOf(defaults.SOGoDayStartTime, DEFAULT_END_HOUR),
    weekdaysEnabled: truthy(vacation.weekdaysEnabled),
    days: Array.isArray(vacation.days) ? vacation.days.map((day) => toInt(day, 0)) : [],
  };
}

/**
 * Writes the vacation model into a copy of the defaults ($omit): disabled dates and times lose their keys,
 * an end time is only kept together with a start time. `periodEnabled` is the server's vacation period flag;
 * when it is off the date, time and weekday keys already stored are left alone.
 */
export function applyVacation(defaults, model, periodEnabled) {
  const vacation = { ...(defaults.Vacation ?? {}) };
  vacation.enabled = flag(model.enabled);
  vacation.customSubjectEnabled = flag(model.customSubjectEnabled);
  vacation.customSubject = model.customSubject;
  vacation.autoReplyText = model.autoReplyText;
  vacation.autoReplyEmailAddresses = splitAddresses(model.addresses);
  vacation.daysBetweenResponse = model.daysBetweenResponse;
  vacation.ignoreLists = flag(model.ignoreLists);
  vacation.alwaysSend = flag(model.alwaysSend);
  vacation.discardMails = flag(model.discardMails);
  if (periodEnabled) {
    for (const key of ['startDateEnabled', 'startDate', 'endDateEnabled', 'endDate', 'startTimeEnabled', 'startTime', 'endTimeEnabled', 'endTime']) delete vacation[key];
    if (model.startDateEnabled) Object.assign(vacation, { startDateEnabled: 1, startDate: dateStringToEpoch(model.startDate) });
    if (model.endDateEnabled) Object.assign(vacation, { endDateEnabled: 1, endDate: dateStringToEpoch(model.endDate) });
    if (model.startTimeEnabled) {
      Object.assign(vacation, { startTimeEnabled: 1, startTime: model.startTime });
      if (model.endTimeEnabled) Object.assign(vacation, { endTimeEnabled: 1, endTime: model.endTime });
    }
    vacation.weekdaysEnabled = flag(model.weekdaysEnabled);
    vacation.days = [...model.days];
  }
  defaults.Vacation = vacation;
}

export function validateVacation(model, periodEnabled) {
  const errors = {};
  if (model.customSubjectEnabled && model.customSubject.trim() === '') errors.customSubject = 'Enter a subject or turn the custom subject off.';
  if (model.enabled) {
    if (model.autoReplyText.trim() === '') errors.autoReplyText = 'Enter the auto reply message.';
    if (model.addresses.length === 0) errors.addresses = 'Add at least one address to reply from.';
    const bad = model.addresses.find((address) => !isEmail(address));
    if (bad) errors.addresses = `${bad} is not a valid email address.`;
  }
  if (!periodEnabled) return errors;
  if (model.startDateEnabled && !DATE_PATTERN.test(model.startDate)) errors.startDate = 'Choose a start date.';
  if (model.endDateEnabled && !DATE_PATTERN.test(model.endDate)) errors.endDate = 'Choose an end date.';
  if (model.startDateEnabled && model.endDateEnabled && model.endDate < model.startDate) errors.endDate = 'The last day cannot be before the first day.';
  if (model.startTimeEnabled && !TIME_PATTERN.test(model.startTime)) errors.startTime = 'Enter a time such as 08:00.';
  if (model.startTimeEnabled && model.endTimeEnabled && !TIME_PATTERN.test(model.endTime)) errors.endTime = 'Enter a time such as 17:00.';
  if (model.weekdaysEnabled && model.days.length === 0) errors.days = 'Choose at least one day.';
  return errors;
}
