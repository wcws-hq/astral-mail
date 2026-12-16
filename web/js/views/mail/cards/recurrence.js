/**
 * A repeat rule in plain words, for example "Every 2 weeks on Monday and Wednesday". The rule is the parsed RRULE the
 * server sends (docs/email-cards.md). Weekday and month names come from Intl in the reader's language. Rules this module
 * does not understand are described as "Repeats weekly" and the like; nothing here throws.
 */
import { formatDate, parseCardDate, userLocale } from './format.js';

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const WORK_WEEK = ['MO', 'TU', 'WE', 'TH', 'FR'];
const ORDINALS = new Map([[1, 'first'], [2, 'second'], [3, 'third'], [4, 'fourth'], [5, 'fifth'], [-1, 'last']]);
const UNITS = { DAILY: ['day', 'days'], WEEKLY: ['week', 'weeks'], MONTHLY: ['month', 'months'], YEARLY: ['year', 'years'] };
const FREQUENCY_WORDS = { SECONDLY: 'every second', MINUTELY: 'every minute', HOURLY: 'hourly', DAILY: 'daily', WEEKLY: 'weekly', MONTHLY: 'monthly', YEARLY: 'yearly' };
const BYDAY = /^([+-]?\d{0,2})(SU|MO|TU|WE|TH|FR|SA)$/;

const numbers = (value) => (Array.isArray(value) ? value.filter((entry) => Number.isInteger(entry)) : []);

function weekdayName(code, locale) {
  // 2024-01-07 is a Sunday.
  return new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, 7 + WEEKDAYS.indexOf(code))));
}

function monthName(month, locale) {
  return new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(2024, month - 1, 1)));
}

const join = (items, locale) => new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).format(items);

/** The BYDAY values split into {ordinal, code}; null when any value is not one this module can word. */
function weekdayRules(byDay) {
  const rules = [];
  for (const value of Array.isArray(byDay) ? byDay : []) {
    const match = BYDAY.exec(typeof value === 'string' ? value.toUpperCase() : '');
    if (!match) return null;
    const ordinal = match[1] === '' ? 0 : Number(match[1]);
    if (Number.isNaN(ordinal)) return null;
    rules.push({ ordinal, code: match[2] });
  }
  return rules;
}

function ending(rule, locale) {
  if (Number.isInteger(rule.count) && rule.count > 0) return rule.count === 1 ? ', once' : `, ${rule.count} times`;
  const until = typeof rule.until === 'string' && parseCardDate(rule.until) ? formatDate(rule.until, { locale }) : '';
  return until ? `, until ${until}` : '';
}

function every(interval, freq) {
  const [one, many] = UNITS[freq];
  return interval === 1 ? `Every ${one}` : `Every ${interval} ${many}`;
}

function describeBase(rule, locale, startDate) {
  const freq = String(rule.freq ?? '').toUpperCase();
  if (!UNITS[freq]) return null;
  const interval = Number.isInteger(rule.interval) && rule.interval > 0 ? rule.interval : 1;
  const days = weekdayRules(rule.byDay);
  const monthDays = numbers(rule.byMonthDay);
  const months = numbers(rule.byMonth).filter((month) => month >= 1 && month <= 12);
  const start = startDate ? parseCardDate(startDate) : null;
  const plain = days?.every((entry) => entry.ordinal === 0) ? days.map((entry) => entry.code) : null;
  const weekdaySet = plain ? new Set(plain) : new Set();

  if (freq === 'DAILY' || freq === 'WEEKLY') {
    if (!days || monthDays.length > 0 || months.length > 0 || (days.length > 0 && !plain)) return null;
    if (interval === 1 && plain?.length === 7) return 'Every day';
    if (interval === 1 && plain?.length === 5 && WORK_WEEK.every((code) => weekdaySet.has(code))) return 'Weekdays';
    if (freq === 'DAILY') return plain && plain.length > 0 ? null : every(interval, freq);
    if (plain && plain.length > 0) {
      const ordered = WEEKDAYS.filter((code) => weekdaySet.has(code));
      return `${every(interval, freq)} on ${join(ordered.map((code) => weekdayName(code, locale)), locale)}`;
    }
    return start ? `${every(interval, freq)} on ${weekdayName(WEEKDAYS[new Date(start.wall).getUTCDay()], locale)}` : every(interval, freq);
  }
  if (freq === 'MONTHLY') {
    if (months.length > 0 || !days) return null;
    if (days.length === 1 && days[0].ordinal !== 0 && monthDays.length === 0) {
      const ordinal = ORDINALS.get(days[0].ordinal);
      return ordinal ? `${every(interval, freq)} on the ${ordinal} ${weekdayName(days[0].code, locale)}` : null;
    }
    if (days.length > 0) return null;
    if (monthDays.length > 0) {
      const named = monthDays.map((day) => (day < 0 ? 'the last day' : `day ${day}`));
      return `${every(interval, freq)} on ${join(named, locale)}`;
    }
    return start ? `${every(interval, freq)} on day ${start.day}` : every(interval, freq);
  }
  if (days.length > 0 || monthDays.length > 1 || months.length > 1) return null;
  const month = months[0] ?? start?.month;
  const day = monthDays[0] ?? start?.day;
  if (month === undefined || day === undefined || day < 1) return every(interval, freq);
  return `${every(interval, freq)} on ${monthName(month, locale)} ${day}`;
}

/**
 * @param {{freq?: string, interval?: number, byDay?: string[], byMonthDay?: number[], byMonth?: number[], count?: number|null, until?: string|null}} rule
 * @param {{locale?: string, startDate?: string}} [options] `startDate` is the first occurrence, for rules that leave the day to it
 */
export function describeRecurrence(rule, { locale = userLocale(), startDate } = {}) {
  try {
    if (rule === null || typeof rule !== 'object') return 'Repeats';
    const base = rule.complex === true ? null : describeBase(rule, locale, startDate);
    if (base === null) {
      const word = FREQUENCY_WORDS[String(rule.freq ?? '').toUpperCase()];
      return word ? `Repeats ${word}` : 'Repeats';
    }
    return base + ending(rule, locale);
  } catch {
    return 'Repeats';
  }
}
