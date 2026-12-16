/** The agenda: events grouped by day under headers that say 'Today', 'Tomorrow' or 'Mon 16 Nov'. Pure. */
import { dayKey, dayOfWall, diffDays } from '../dates';
import type { CalendarFormat } from '../format';
import { groupByDay } from '../layout';
import type { CalendarEvent } from '../listing';
import { eventRow, type EventRowModel } from './row-model';

export interface AgendaSection {
  key: string;
  day: Date;
  title: string;
  isToday: boolean;
  data: EventRowModel[];
}

export function dayLabel(day: Date, today: Date, fmt: CalendarFormat): string {
  const offset = diffDays(today, day);
  if (offset === 0) return 'Today';
  if (offset === 1) return 'Tomorrow';
  if (offset === -1) return 'Yesterday';
  const base = `${fmt.weekdayShort(day)} ${day.getUTCDate()} ${fmt.monthShort(day)}`;
  return day.getUTCFullYear() === today.getUTCFullYear() ? base : `${base} ${day.getUTCFullYear()}`;
}

/** One section per day that has events; a multi-day event appears on each day it covers. */
export function agendaSections({
  events,
  today,
  colorOf,
  fmt,
}: {
  events: readonly CalendarEvent[];
  today: Date;
  colorOf: (pid: string) => string;
  fmt: CalendarFormat;
}): AgendaSection[] {
  if (events.length === 0) return [];
  let firstWall = Infinity;
  let lastWall = -Infinity;
  for (const event of events) {
    firstWall = Math.min(firstWall, event.startWall);
    lastWall = Math.max(lastWall, event.endWall - 1, event.startWall);
  }
  const groups = groupByDay(events, dayOfWall(firstWall), dayOfWall(lastWall));
  return [...groups.keys()].sort().flatMap((key) => {
    const entries = groups.get(key) ?? [];
    const head = entries[0];
    if (!head) return [];
    const day = head.segment.day;
    return [
      {
        key,
        day,
        title: dayLabel(day, today, fmt),
        isToday: dayKey(day) === dayKey(today),
        data: entries.map((entry) => eventRow(entry, colorOf(entry.event.pid), fmt)),
      },
    ];
  });
}
