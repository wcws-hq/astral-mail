/** Hash routes of the calendar area: #/calendar/<view>/<YYYYMMDD>. */
import { addDays, addMonths, beginOfWeek, civil, dayKey, parseDay } from './dates.js';

export const VIEWS = ['month', 'week', 'day', 'agenda', 'tasks'];
const DEFAULT_VIEW = 'month';

export const VIEW_LABELS = {
  month: 'Month',
  week: 'Week',
  day: 'Day',
  agenda: 'List',
  tasks: 'Tasks',
};

/**
 * Reads the route segments after "calendar".
 * @param {string[]} path e.g. ['week', '20261113']
 * @param {Date} today civil date used when the route has no date
 * @returns {{view: string, date: Date}}
 */
export function parseCalendarRoute(path, today) {
  const view = VIEWS.includes(path[0]) ? path[0] : DEFAULT_VIEW;
  const date = parseDay(path[1]) ?? today;
  return { view, date };
}

/** Builds the segments for href('calendar', ...). */
export function calendarSegments(view, date) {
  return [view, dayKey(date)];
}

/** Moves a date by one period of a view in the given direction (-1 or 1). */
export function stepDate(view, date, direction, firstDayOfWeek) {
  if (view === 'month') {
    const target = addMonths(date, direction);
    return civil(target.getUTCFullYear(), target.getUTCMonth() + 1, 1);
  }
  if (view === 'week') return beginOfWeek(addDays(date, direction * 7), firstDayOfWeek);
  return addDays(date, direction);
}

/**
 * The day another view opens on when the person switches views. The week and day views carry the date they show; the
 * month view always holds the first of its month and the list and task views hold no date, so those hand over the
 * selected day (today while the current month is shown, or the day that was clicked).
 */
export function switchDate(view, date, selectedDay) {
  return view === 'week' || view === 'day' ? date : selectedDay;
}
