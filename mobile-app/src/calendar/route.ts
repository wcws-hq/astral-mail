/** Route params of the calendar screen: `view` and `date` (YYYYMMDD). Port of web/js/views/calendar/route.js. */
import { addDays, addMonths, beginOfWeek, civil, parseDay } from './dates';

export const VIEWS = ['month', 'week', 'day', 'agenda'] as const;
export type CalendarView = (typeof VIEWS)[number];
const DEFAULT_VIEW: CalendarView = 'month';

export const VIEW_LABELS: Record<CalendarView, string> = {
  month: 'Month',
  week: 'Week',
  day: 'Day',
  agenda: 'Agenda',
};

/** Reads the `view` and `date` params; a missing or invalid value gives the month view and `today` (a civil date). */
export function parseCalendarParams(
  view: string | undefined,
  date: string | undefined,
  today: Date,
): { view: CalendarView; date: Date } {
  return { view: VIEWS.find((item) => item === view) ?? DEFAULT_VIEW, date: parseDay(date) ?? today };
}

/** Moves a date by one period of a view in the given direction (-1 or 1). */
export function stepDate(view: CalendarView, date: Date, direction: -1 | 1, firstDayOfWeek: number): Date {
  if (view === 'month') {
    const target = addMonths(date, direction);
    return civil(target.getUTCFullYear(), target.getUTCMonth() + 1, 1);
  }
  if (view === 'week') return beginOfWeek(addDays(date, direction * 7), firstDayOfWeek);
  return addDays(date, direction);
}

/**
 * The day another view opens on when the person switches views. The week and day views carry the date they show; the
 * month view always holds the first of its month and the agenda holds no date, so those hand over the
 * selected day (today while the current month is shown, or the day that was tapped).
 */
export function switchDate(view: CalendarView, date: Date, selectedDay: Date): Date {
  return view === 'week' || view === 'day' ? date : selectedDay;
}
