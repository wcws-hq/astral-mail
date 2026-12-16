/** The month grid: weekday header, weeks, and per day the dots of its events. Pure. */
import { dayKey, monthGrid, sameDay, weekNumber } from '../dates';
import type { CalendarFormat } from '../format';
import { groupByDay } from '../layout';
import type { CalendarEvent } from '../listing';
import type { CalendarSettings } from '../settings';

/** Dots drawn under a day; more events than this add a small plus. */
export const MAX_DOTS = 3;

export interface MonthCell {
  key: string;
  day: Date;
  number: number;
  inMonth: boolean;
  isToday: boolean;
  isSelected: boolean;
  /** The calendar colors of the first events of the day. */
  dots: string[];
  more: boolean;
  /** What a screen reader says: 'Sunday, November 15, 2 events, today'. */
  label: string;
}

export interface MonthWeek {
  key: string;
  weekNumber: number;
  cells: MonthCell[];
}

export interface MonthModel {
  weekdays: { key: string; label: string }[];
  weeks: MonthWeek[];
}

function countWords(count: number): string {
  if (count === 0) return 'no events';
  return count === 1 ? '1 event' : `${count} events`;
}

/**
 * The weeks of the month that `date` is in, showing only the weekdays the person keeps in SOGo's "calendar weekdays"
 * setting, starting on their first day of the week.
 */
export function buildMonth({
  date,
  selected,
  today,
  events,
  colorOf,
  settings,
  fmt,
}: {
  date: Date;
  selected: Date;
  today: Date;
  events: readonly CalendarEvent[];
  colorOf: (pid: string) => string;
  settings: Pick<CalendarSettings, 'firstDay' | 'weekdays' | 'weekRules'>;
  fmt: CalendarFormat;
}): MonthModel {
  const grid = monthGrid(date, settings.firstDay);
  const first = grid[0]?.[0] ?? date;
  const last = grid.at(-1)?.at(-1) ?? date;
  const groups = groupByDay(events, first, last);
  const month = date.getUTCMonth();

  const weeks = grid.map((days): MonthWeek => {
    const start = days[0] ?? date;
    const cells = days
      .filter((day) => settings.weekdays.includes(day.getUTCDay()))
      .map((day): MonthCell => {
        const entries = groups.get(dayKey(day)) ?? [];
        const isToday = sameDay(day, today);
        const label = [fmt.dayHeading(day), countWords(entries.length), isToday ? 'today' : '']
          .filter(Boolean)
          .join(', ');
        return {
          key: dayKey(day),
          day,
          number: day.getUTCDate(),
          inMonth: day.getUTCMonth() === month,
          isToday,
          isSelected: sameDay(day, selected),
          dots: entries.slice(0, MAX_DOTS).map((entry) => colorOf(entry.event.pid)),
          more: entries.length > MAX_DOTS,
          label,
        };
      });
    return { key: dayKey(start), weekNumber: weekNumber(start, settings.weekRules), cells };
  });

  const weekdays = (weeks[0]?.cells ?? []).map((cell) => ({
    key: String(cell.day.getUTCDay()),
    label: fmt.weekdayShort(cell.day),
  }));
  return { weekdays, weeks };
}
