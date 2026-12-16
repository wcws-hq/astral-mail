/** Pure layout logic: splitting events over days and placing overlapping events side by side. Port of web/js/views/calendar/layout.js. */
import { MINUTES_PER_DAY, addDays, dayKey, dayOfWall, dayStartMinutes, diffDays } from './dates';

/** Shortest block drawn in a time grid, in minutes. Also used when checking whether two events overlap. */
const MIN_BLOCK_MINUTES = 15;

export interface Segment {
  day: Date;
  dayKey: string;
  startMin: number;
  endMin: number;
  first: boolean;
  last: boolean;
}

export interface Placement {
  column: number;
  columns: number;
}

/**
 * Splits an event into one segment per day it touches. All-day events use SOGo's exclusive end,
 * so an event ending at midnight does not spill into the next day.
 */
export function eventSegments(event: { startWall: number; endWall: number; allDay: boolean }): Segment[] {
  const effectiveEnd = Math.max(event.endWall, event.startWall + 1);
  const firstDay = dayOfWall(event.startWall);
  const lastDay = dayOfWall(effectiveEnd - 1);
  const count = Math.max(diffDays(firstDay, lastDay), 0) + 1;
  return Array.from({ length: count }, (_, index) => {
    const day = addDays(firstDay, index);
    const origin = dayStartMinutes(day);
    return {
      day,
      dayKey: dayKey(day),
      startMin: event.allDay ? 0 : Math.max(event.startWall - origin, 0),
      endMin: event.allDay ? MINUTES_PER_DAY : Math.min(effectiveEnd - origin, MINUTES_PER_DAY),
      first: index === 0,
      last: index === count - 1,
    };
  });
}

interface Sortable {
  title: string;
  startWall: number;
  endWall: number;
  allDay: boolean;
}

export interface DayEntry<E> {
  event: E;
  segment: Segment;
}

function compareEntries(a: DayEntry<Sortable>, b: DayEntry<Sortable>): number {
  if (a.event.allDay !== b.event.allDay) return a.event.allDay ? -1 : 1;
  return a.segment.startMin - b.segment.startMin || a.event.title.localeCompare(b.event.title);
}

/**
 * Groups events by the days they appear on, between two civil dates (inclusive), keyed by "YYYYMMDD".
 * Within a day, all-day events come first, then timed events by start time and title.
 */
export function groupByDay<E extends Sortable>(
  events: readonly E[],
  firstDay: Date,
  lastDay: Date,
): Map<string, DayEntry<E>[]> {
  const first = dayKey(firstDay);
  const last = dayKey(lastDay);
  const groups = new Map<string, DayEntry<E>[]>();
  for (const event of events) {
    for (const segment of eventSegments(event)) {
      if (segment.dayKey < first || segment.dayKey > last) continue;
      const list = groups.get(segment.dayKey) ?? [];
      list.push({ event, segment });
      groups.set(segment.dayKey, list);
    }
  }
  for (const list of groups.values()) list.sort(compareEntries);
  return groups;
}

/** Places timed segments of one day in columns so overlapping events sit side by side. */
export function layoutColumns(
  items: readonly { key: string; startMin: number; endMin: number }[],
): Map<string, Placement> {
  const sorted = items
    .map((item) => ({ ...item, endMin: Math.max(item.endMin, item.startMin + MIN_BLOCK_MINUTES) }))
    .sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);
  const result = new Map<string, Placement>();
  let cluster: typeof sorted = [];
  let clusterEnd = -1;

  const flush = (): void => {
    const columnEnds: number[] = [];
    const placed: { key: string; column: number }[] = [];
    for (const item of cluster) {
      let column = columnEnds.findIndex((end) => end <= item.startMin);
      if (column < 0) {
        column = columnEnds.length;
        columnEnds.push(item.endMin);
      } else {
        columnEnds[column] = item.endMin;
      }
      placed.push({ key: item.key, column });
    }
    for (const { key, column } of placed) result.set(key, { column, columns: columnEnds.length });
    cluster = [];
    clusterEnd = -1;
  };

  for (const item of sorted) {
    if (cluster.length > 0 && item.startMin >= clusterEnd) flush();
    cluster.push(item);
    clusterEnd = Math.max(clusterEnd, item.endMin);
  }
  if (cluster.length > 0) flush();
  return result;
}

/** Position of a block inside a day column as percentages (0 to 100) of the grid. */
export function blockStyle(
  segment: Pick<Segment, 'startMin' | 'endMin'>,
  placement: Placement,
  gridStartMin: number,
  gridEndMin: number,
): { top: number; height: number; left: number; width: number } {
  const span = gridEndMin - gridStartMin;
  const top = Math.max(segment.startMin, gridStartMin);
  const bottom = Math.min(Math.max(segment.endMin, segment.startMin + MIN_BLOCK_MINUTES), gridEndMin);
  const width = 100 / placement.columns;
  return {
    top: ((top - gridStartMin) / span) * 100,
    height: (Math.max(bottom - top, MIN_BLOCK_MINUTES) / span) * 100,
    left: placement.column * width,
    width,
  };
}

/** Minute of the day under a tap at `offsetY` inside a column that is `columnHeight` tall, snapped down. */
export function minuteFromOffset(offsetY: number, columnHeight: number, snapMinutes: number): number {
  const raw = (Math.max(offsetY, 0) / columnHeight) * MINUTES_PER_DAY;
  return Math.min(Math.floor(raw / snapMinutes) * snapMinutes, MINUTES_PER_DAY - snapMinutes);
}
