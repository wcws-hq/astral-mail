/** The words of one event in a list: its time on a given day, title and place. Shared by the month's day list, the agenda and the grids. */
import { dayKey } from '../dates';
import type { CalendarFormat } from '../format';
import { groupByDay, type DayEntry, type Segment } from '../layout';
import type { CalendarEvent } from '../listing';

export interface EventRowModel {
  key: string;
  pid: string;
  id: string;
  occurrenceId: string;
  title: string;
  /** 'All day', '9:30 AM to 10:00 AM', 'From 9:30 AM'. */
  time: string;
  location: string;
  color: string;
  cancelled: boolean;
  /** What a screen reader says for the row. */
  label: string;
}

/** The time of an event on one of the days it covers. */
export function timeLabel(event: CalendarEvent, segment: Segment, fmt: CalendarFormat): string {
  if (event.allDay) return 'All day';
  if (segment.first && segment.last) return fmt.eventTimes(event);
  if (segment.first) return `From ${fmt.time(event.startWall)}`;
  if (segment.last) return `Until ${fmt.time(event.endWall)}`;
  return 'All day';
}

export function eventRow(entry: DayEntry<CalendarEvent>, color: string, fmt: CalendarFormat): EventRowModel {
  const { event, segment } = entry;
  const title = event.title.trim() === '' ? 'No title' : event.title;
  const time = timeLabel(event, segment, fmt);
  const parts = [title, time, event.location, event.calendarName, event.status === 'cancelled' ? 'Cancelled' : ''];
  return {
    key: `${event.key}@${segment.dayKey}`,
    pid: event.pid,
    id: event.id,
    occurrenceId: event.occurrenceId ?? '',
    title,
    time,
    location: event.location,
    color,
    cancelled: event.status === 'cancelled',
    label: parts.filter((part) => part !== '').join(', '),
  };
}

/** The events of one civil day, all-day first. */
export function dayEntries(events: readonly CalendarEvent[], day: Date): DayEntry<CalendarEvent>[] {
  return groupByDay(events, day, day).get(dayKey(day)) ?? [];
}
