/** What the calendar screen is showing: the view, the period it holds, the selected day, the title and the range to load. Pure. */
import type { CalendarFormat } from '../format';
import { addDays, addMonths, beginOfWeek, civil, minuteOfDay, monthGrid, todayIn, wallMinutes } from '../dates';
import type { CalendarView } from '../route';

const WEEK = 7;
const MS_PER_SECOND = 1000;

export interface CalendarState {
  view: CalendarView;
  /**
   * The day the person is on: the tapped day of the month, the day a day view shows, the day a new event starts on, the
   * day another view opens on. The period on show follows from it (see periodDate).
   */
  selected: Date;
}

/** The first day of the month or week on show, or the day itself. */
export function periodDate(state: CalendarState, firstDay: number): Date {
  if (state.view === 'month') return civil(state.selected.getUTCFullYear(), state.selected.getUTCMonth() + 1, 1);
  if (state.view === 'week') return beginOfWeek(state.selected, firstDay);
  return state.selected;
}

/** One period forward or back. The selected day moves with it (same day of the month, same weekday), so switching views stays put. */
export function stepState(state: CalendarState, direction: -1 | 1): CalendarState {
  if (state.view === 'month') return { ...state, selected: addMonths(state.selected, direction) };
  if (state.view === 'week') return { ...state, selected: addDays(state.selected, direction * WEEK) };
  if (state.view === 'day') return { ...state, selected: addDays(state.selected, direction) };
  return state;
}

/** Today and the minute of the day in a time zone, for the "today" mark and the current-time line. */
export function clockIn(nowMs: number, timeZone: string): { today: Date; minute: number } {
  return {
    today: todayIn(timeZone, new Date(nowMs)),
    minute: minuteOfDay(wallMinutes(nowMs / MS_PER_SECOND, timeZone)),
  };
}

/** The first and last civil day a view needs events for; the agenda asks by filter and has none. */
export function visibleRange(view: CalendarView, date: Date, firstDay: number): { first: Date; last: Date } | null {
  if (view === 'agenda') return null;
  if (view === 'day') return { first: date, last: date };
  if (view === 'week') return { first: date, last: addDays(date, WEEK - 1) };
  const weeks = monthGrid(date, firstDay);
  const first = weeks[0]?.[0] ?? date;
  const last = weeks.at(-1)?.at(-1) ?? date;
  return { first, last };
}

/** The title of the header: 'November 2026', 'Nov 9 to 15', 'Sunday 15 Nov', 'Agenda'. */
export function periodTitle(view: CalendarView, date: Date, fmt: CalendarFormat): string {
  if (view === 'month') return fmt.monthYear(date);
  if (view === 'week') {
    const last = addDays(date, WEEK - 1);
    const end = last.getUTCMonth() === date.getUTCMonth() ? String(last.getUTCDate()) : fmt.dayMonth(last);
    return `${fmt.dayMonth(date)} to ${end}`;
  }
  if (view === 'day') return `${fmt.weekdayLong(date)} ${date.getUTCDate()} ${fmt.monthShort(date)}`;
  return 'Agenda';
}

const STEP_UNIT: Record<Exclude<CalendarView, 'agenda'>, string> = { month: 'month', week: 'week', day: 'day' };

/** 'Previous month', 'Next week' for the arrows. */
export function stepLabel(view: Exclude<CalendarView, 'agenda'>, direction: -1 | 1): string {
  return `${direction < 0 ? 'Previous' : 'Next'} ${STEP_UNIT[view]}`;
}
