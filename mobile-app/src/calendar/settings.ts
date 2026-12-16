/** The settings the calendar views need, read from SOGo's preferences. Mirrors web/js/views/calendar/state.js createState without the UI state. */
import { effectiveTimeZone } from '@/mail/compose-schedule';
import { languageTag } from '@/mail/format';
import { parseTime, visibleWeekdays, type WeekRules } from './dates';
import type { SogoDefaults } from './event-model';

const DEFAULT_DAY_START = '08:00';
const DEFAULT_DAY_END = '18:00';
const DEFAULT_FILTER = 'view_next7';

/** Time filters of the agenda (the `filterpopup` values of eventslist). */
export const AGENDA_FILTERS = [
  { id: 'view_next7', label: 'Next 7 days' },
  { id: 'view_today', label: 'Today' },
  { id: 'view_next14', label: 'Next 14 days' },
  { id: 'view_next31', label: 'Next 31 days' },
  { id: 'view_thismonth', label: 'This month' },
  { id: 'view_thisyear', label: 'This year' },
  { id: 'view_future', label: 'All upcoming' },
  { id: 'view_all', label: 'Everything' },
] as const;

export interface CalendarSettings {
  /** IANA zone of the SOGo preference, else the device's. */
  timeZone: string;
  /** 0 (Sunday) to 6. */
  firstDay: number;
  /** Weekdays shown, 0 = Sunday, in display order. */
  weekdays: number[];
  weekRules: WeekRules;
  /** Minutes after midnight. */
  dayStart: number;
  dayEnd: number;
  /** The SOGo defaults object, the base of new events (reminder, classification, ...). */
  defaults: SogoDefaults;
  language: string;
  /** SOGoDefaultCalendar: "selected", "personal" or "first". */
  defaultCalendarPreference: string;
  categories: string[];
  categoryColors: Record<string, string>;
  /** The agenda's stored time filter id, one of AGENDA_FILTERS. */
  agendaFilter: string;
}

function minutesOf(text: unknown, fallback: string): number {
  const [hour = 0, minute = 0] = parseTime(text) ?? parseTime(fallback) ?? [];
  return hour * 60 + minute;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

export function calendarSettingsFrom(prefs: {
  defaults: SogoDefaults;
  settings: Record<string, unknown>;
}): CalendarSettings {
  const { defaults, settings } = prefs;
  const firstDay = Number(defaults.SOGoFirstDayOfWeek) || 0;
  const stored = (settings.Calendar as { EventsFilterState?: unknown } | undefined)?.EventsFilterState;
  const colors = defaults.SOGoCalendarCategoriesColors;
  return {
    timeZone: effectiveTimeZone(typeof defaults.SOGoTimeZone === 'string' ? defaults.SOGoTimeZone : undefined),
    firstDay,
    weekdays: visibleWeekdays(strings(defaults.SOGoCalendarWeekdays), firstDay),
    weekRules: {
      firstDayOfWeek: firstDay,
      firstWeekOfYear:
        typeof defaults.SOGoFirstWeekOfYear === 'string' && defaults.SOGoFirstWeekOfYear !== ''
          ? defaults.SOGoFirstWeekOfYear
          : 'January1',
    },
    dayStart: minutesOf(defaults.SOGoDayStartTime, DEFAULT_DAY_START),
    dayEnd: minutesOf(defaults.SOGoDayEndTime, DEFAULT_DAY_END),
    defaults,
    language: languageTag(typeof defaults.SOGoLanguage === 'string' ? defaults.SOGoLanguage : undefined),
    defaultCalendarPreference:
      typeof defaults.SOGoDefaultCalendar === 'string' && defaults.SOGoDefaultCalendar !== ''
        ? defaults.SOGoDefaultCalendar
        : 'selected',
    categories: strings(defaults.SOGoCalendarCategories),
    categoryColors: colors && typeof colors === 'object' ? (colors as Record<string, string>) : {},
    agendaFilter: AGENDA_FILTERS.find((item) => item.id === stored)?.id ?? DEFAULT_FILTER,
  };
}
