/** What every calendar screen needs to speak: settings, formats, calendar colors and the clock of the person's time zone. */
import { useMemo } from 'react';
import { useNow } from '@/settings/use-now';
import { allCalendars, colorFor, type CalendarGroups, type CalendarInfo } from '../calendars';
import { makeCalendarFormat, type CalendarFormat } from '../format';
import { useCalendarSettings, useCalendars } from '../queries';
import type { CalendarSettings } from '../settings';
import { clockIn } from './calendar-model';

export interface CalendarContext {
  settings: CalendarSettings;
  fmt: CalendarFormat;
  groups: CalendarGroups | undefined;
  byId: ReadonlyMap<string, CalendarInfo>;
  colorOf: (pid: string) => string;
  today: Date;
  /** Minute of the day now, for the current-time line. */
  nowMinute: number;
}

export function useCalendarContext(): CalendarContext {
  const settings = useCalendarSettings();
  const { data: groups } = useCalendars();
  const now = useNow();
  const fmt = useMemo(() => makeCalendarFormat(settings.defaults), [settings.defaults]);
  const byId = useMemo(
    () =>
      new Map(
        allCalendars(groups ?? { own: [], subscriptions: [], web: [] }).map((calendar) => [calendar.id, calendar]),
      ),
    [groups],
  );
  const colorOf = useMemo(() => (pid: string) => colorFor(byId, pid), [byId]);
  const { today, minute } = clockIn(now, settings.timeZone);
  return { settings, fmt, groups, byId, colorOf, today, nowMinute: minute };
}
