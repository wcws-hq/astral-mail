/**
 * Date and time labels for the calendar. Civil dates (UTC midnight) and wall minutes are formatted with
 * the zone fixed to UTC, because they already hold the clock of the user's SOGo time zone. The user's
 * language and date/time format preferences (SOGoShortDateFormat, SOGoLongDateFormat, SOGoTimeFormat) are honoured.
 */
import { languageTag, strftime } from '../../core/format.js';
import { dayOfWall, minuteOfDay } from './dates.js';

const MS_PER_MINUTE = 60_000;

function custom(value) {
  return value && value !== 'default' ? value : null;
}

/** @param {object} defaults preferences `defaults` object */
export function makeCalendarFormat(defaults = {}) {
  const language = languageTag(defaults.SOGoLanguage);
  const timePattern = custom(defaults.SOGoTimeFormat);
  const shortPattern = custom(defaults.SOGoShortDateFormat);
  const longPattern = custom(defaults.SOGoLongDateFormat);
  const options = { timeZone: 'UTC', language };
  const intl = (config) => new Intl.DateTimeFormat(language, { timeZone: 'UTC', ...config });

  const time = (wall) => {
    const date = new Date(wall * MS_PER_MINUTE);
    return timePattern ? strftime(date, timePattern, options) : intl({ hour: 'numeric', minute: '2-digit' }).format(date);
  };
  const shortDate = (day) => (shortPattern ? strftime(day, shortPattern, options) : intl({ year: 'numeric', month: 'short', day: 'numeric' }).format(day));
  const longDate = (day) => (longPattern ? strftime(day, longPattern, options) : intl({ weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).format(day));

  /** Hour label for the rail of the grids: "8 AM", or the user's own time pattern. */
  const hour = (minutes) => (timePattern ? time(minutes) : intl({ hour: 'numeric' }).format(new Date(minutes * MS_PER_MINUTE)));

  /** A shorter time for tight spots such as month chips: "9:30a" instead of "9:30 AM". */
  const shortTime = (wall) => time(wall).replace(/\s*([AP])M$/i, (_match, letter) => letter.toLowerCase());

  /** Compact label of an event's time: "9:30 AM - 10:00 AM", "All day" or a multi-day range. */
  const eventTimes = (event) => {
    if (event.allDay) return 'All day';
    const startDay = dayOfWall(event.startWall);
    const endDay = dayOfWall(Math.max(event.endWall - 1, event.startWall));
    if (startDay.getTime() === endDay.getTime() || minuteOfDay(event.endWall) === 0) return `${time(event.startWall)} to ${time(event.endWall)}`;
    return `${shortDate(startDay)} ${time(event.startWall)} to ${shortDate(endDay)} ${time(event.endWall)}`;
  };

  return {
    language,
    time,
    hour,
    shortTime,
    shortDate,
    longDate,
    eventTimes,
    monthYear: (day) => intl({ month: 'long', year: 'numeric' }).format(day),
    monthShort: (day) => intl({ month: 'short' }).format(day),
    weekdayShort: (day) => intl({ weekday: 'short' }).format(day),
    weekdayLong: (day) => intl({ weekday: 'long' }).format(day),
    dayMonth: (day) => intl({ month: 'short', day: 'numeric' }).format(day),
    dayHeading: (day) => intl({ weekday: 'long', month: 'long', day: 'numeric' }).format(day),
    /** "Nov 9 to Nov 15, 2026" for a week. */
    weekRange: (first, last) => `${intl({ month: 'short', day: 'numeric' }).format(first)} to ${intl({ month: 'short', day: 'numeric', year: 'numeric' }).format(last)}`,
  };
}
