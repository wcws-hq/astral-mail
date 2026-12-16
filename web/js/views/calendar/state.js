/** The state shared by the calendar views: preferences-derived settings, calendars, loaded items and the current view. */
import { getPreferences } from '../../core/prefs.js';
import { makeCalendarFormat } from './calendar-format.js';
import { allCalendars, groupCalendars } from './calendars.js';
import { parseTime, todayIn, visibleWeekdays } from './dates.js';
import { DEFAULT_TASK_SORT, taskFilterFromStored } from './tasks.js';

const DEFAULT_DAY_START = '08:00';
const DEFAULT_DAY_END = '18:00';
const AGENDA_FILTERS = [
  { id: 'view_next7', label: 'Next 7 days' },
  { id: 'view_today', label: 'Today' },
  { id: 'view_next14', label: 'Next 14 days' },
  { id: 'view_next31', label: 'Next 31 days' },
  { id: 'view_thismonth', label: 'This month' },
  { id: 'view_thisyear', label: 'This year' },
  { id: 'view_future', label: 'All upcoming' },
  { id: 'view_all', label: 'Everything' },
];
export { AGENDA_FILTERS };

function minutesOf(text, fallback) {
  const parsed = parseTime(text) ?? parseTime(fallback);
  return parsed[0] * 60 + parsed[1];
}

/**
 * Reads the settings the views need from SOGo's preferences.
 * @returns {object} state
 */
export function createState(ctx) {
  const { defaults, settings } = getPreferences();
  const timeZone = defaults.SOGoTimeZone || 'UTC';
  const firstDay = Number(defaults.SOGoFirstDayOfWeek) || 0;
  const calendarSettings = settings.Calendar ?? {};
  return {
    ctx,
    defaults,
    timeZone,
    format: makeCalendarFormat(defaults),
    firstDay,
    weekdays: visibleWeekdays(defaults.SOGoCalendarWeekdays, firstDay),
    weekRules: { firstDayOfWeek: firstDay, firstWeekOfYear: defaults.SOGoFirstWeekOfYear || 'January1' },
    dayStart: minutesOf(defaults.SOGoDayStartTime, DEFAULT_DAY_START),
    dayEnd: minutesOf(defaults.SOGoDayEndTime, DEFAULT_DAY_END),
    categories: defaults.SOGoCalendarCategories ?? [],
    categoryColors: defaults.SOGoCalendarCategoriesColors ?? {},
    today: todayIn(timeZone),
    view: 'month',
    date: todayIn(timeZone),
    selectedDay: todayIn(timeZone),
    calendars: { own: [], subscriptions: [], web: [] },
    byId: new Map(),
    events: [],
    tasks: [],
    agendaFilter: AGENDA_FILTERS.some((item) => item.id === calendarSettings.EventsFilterState) ? calendarSettings.EventsFilterState : 'view_next7',
    agendaSearch: '',
    taskFilter: taskFilterFromStored(calendarSettings.TasksFilterState),
    taskSort: DEFAULT_TASK_SORT,
    taskAscending: true,
    status: 'loading',
    error: null,
    login: ctx.session.username,
  };
}

/** Replaces the calendars from a calendarslist response. */
export function setCalendars(state, response) {
  state.calendars = groupCalendars(response, state.login);
  state.byId = new Map(allCalendars(state.calendars).map((calendar) => [calendar.id, calendar]));
}
