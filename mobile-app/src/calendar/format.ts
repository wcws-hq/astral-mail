/**
 * Date and time labels for the calendar. Civil dates (UTC midnight) and wall minutes are formatted with
 * the zone fixed to UTC, because they already hold the clock of the user's SOGo time zone. The user's
 * language and date/time format preferences (SOGoShortDateFormat, SOGoLongDateFormat, SOGoTimeFormat) are honoured.
 * Port of web/js/views/calendar/calendar-format.js.
 */
import { languageTag, strftime, type FormatDefaults } from '@/mail/format';
import { dayOfWall, minuteOfDay } from './dates';

const MS_PER_MINUTE = 60_000;

const custom = (value: string | undefined): string | null => (value && value !== 'default' ? value : null);

export interface CalendarFormat {
  language: string;
  /** "3:00 PM" from wall minutes. */
  time: (wall: number) => string;
  /** Hour label for the rail of the grids: "8 AM", or the user's own time pattern. */
  hour: (minutes: number) => string;
  /** A shorter time for tight spots such as month chips: "9:30a" instead of "9:30 AM". */
  shortTime: (wall: number) => string;
  shortDate: (day: Date) => string;
  longDate: (day: Date) => string;
  /** Compact label of an event's time: "9:30 AM to 10:00 AM", "All day" or a multi-day range. */
  eventTimes: (event: { allDay: boolean; startWall: number; endWall: number }) => string;
  monthYear: (day: Date) => string;
  monthShort: (day: Date) => string;
  weekdayShort: (day: Date) => string;
  weekdayLong: (day: Date) => string;
  dayMonth: (day: Date) => string;
  dayHeading: (day: Date) => string;
  /** "Nov 9 to Nov 15, 2026" for a week. */
  weekRange: (first: Date, last: Date) => string;
}

export function makeCalendarFormat(defaults: FormatDefaults = {}): CalendarFormat {
  const language = languageTag(defaults.SOGoLanguage);
  const timePattern = custom(defaults.SOGoTimeFormat);
  const shortPattern = custom(defaults.SOGoShortDateFormat);
  const longPattern = custom(defaults.SOGoLongDateFormat);
  const options = { timeZone: 'UTC', language };
  const intl = (config: Intl.DateTimeFormatOptions): Intl.DateTimeFormat =>
    new Intl.DateTimeFormat(language, { timeZone: 'UTC', ...config });

  const time = (wall: number): string => {
    const date = new Date(wall * MS_PER_MINUTE);
    return timePattern
      ? strftime(date, timePattern, options)
      : intl({ hour: 'numeric', minute: '2-digit' }).format(date);
  };
  const shortDate = (day: Date): string =>
    shortPattern
      ? strftime(day, shortPattern, options)
      : intl({ year: 'numeric', month: 'short', day: 'numeric' }).format(day);
  const longDate = (day: Date): string =>
    longPattern
      ? strftime(day, longPattern, options)
      : intl({ weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).format(day);

  return {
    language,
    time,
    hour: (minutes) =>
      timePattern ? time(minutes) : intl({ hour: 'numeric' }).format(new Date(minutes * MS_PER_MINUTE)),
    shortTime: (wall) => time(wall).replace(/\s*([AP])M$/i, (_match, letter: string) => letter.toLowerCase()),
    shortDate,
    longDate,
    eventTimes: (event) => {
      if (event.allDay) return 'All day';
      const startDay = dayOfWall(event.startWall);
      const endDay = dayOfWall(Math.max(event.endWall - 1, event.startWall));
      if (startDay.getTime() === endDay.getTime() || minuteOfDay(event.endWall) === 0) {
        return `${time(event.startWall)} to ${time(event.endWall)}`;
      }
      return `${shortDate(startDay)} ${time(event.startWall)} to ${shortDate(endDay)} ${time(event.endWall)}`;
    },
    monthYear: (day) => intl({ month: 'long', year: 'numeric' }).format(day),
    monthShort: (day) => intl({ month: 'short' }).format(day),
    weekdayShort: (day) => intl({ weekday: 'short' }).format(day),
    weekdayLong: (day) => intl({ weekday: 'long' }).format(day),
    dayMonth: (day) => intl({ month: 'short', day: 'numeric' }).format(day),
    dayHeading: (day) => intl({ weekday: 'long', month: 'long', day: 'numeric' }).format(day),
    weekRange: (first, last) =>
      `${intl({ month: 'short', day: 'numeric' }).format(first)} to ${intl({ month: 'short', day: 'numeric', year: 'numeric' }).format(last)}`,
  };
}
