/** Pure layout logic: splitting events over days and placing overlapping events side by side. */
import { MINUTES_PER_DAY, addDays, dayKey, dayOfWall, dayStartMinutes, diffDays } from './dates.js';

/** Shortest block drawn in a time grid, in minutes. Also used when checking whether two events overlap. */
const MIN_BLOCK_MINUTES = 15;

/**
 * Splits an event into one segment per day it touches. All-day events use SOGo's exclusive end,
 * so an event ending at midnight does not spill into the next day.
 * @param {{startWall: number, endWall: number, allDay: boolean}} event
 * @returns {Array<{day: Date, dayKey: string, startMin: number, endMin: number, first: boolean, last: boolean}>}
 */
export function eventSegments(event) {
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

/**
 * Groups events by the days they appear on, between two civil dates (inclusive).
 * Within a day, all-day and multi-day events come first, then timed events by start time and title.
 * @returns {Map<string, Array<{event: object, segment: object}>>}
 */
export function groupByDay(events, firstDay, lastDay) {
  const first = dayKey(firstDay);
  const last = dayKey(lastDay);
  const groups = new Map();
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

function isBanner(entry) {
  return entry.event.allDay;
}

function compareEntries(a, b) {
  if (isBanner(a) !== isBanner(b)) return isBanner(a) ? -1 : 1;
  return a.segment.startMin - b.segment.startMin || a.event.title.localeCompare(b.event.title);
}

/**
 * Places timed segments of one day in columns so overlapping events sit side by side.
 * @param {Array<{key: string, startMin: number, endMin: number}>} items
 * @returns {Map<string, {column: number, columns: number}>}
 */
export function layoutColumns(items) {
  const sorted = items
    .map((item) => ({ ...item, endMin: Math.max(item.endMin, item.startMin + MIN_BLOCK_MINUTES) }))
    .sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);
  const result = new Map();
  let cluster = [];
  let clusterEnd = -1;

  const flush = () => {
    const columnEnds = [];
    const placed = [];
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

/** CSS position of a block inside a day column as percentages of the grid. */
export function blockStyle(segment, placement, gridStartMin, gridEndMin) {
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

/**
 * Converts a pointer movement in a time grid into whole days and snapped minutes.
 * @param {{dx: number, dy: number, columnWidth: number, hourPx: number, snapMinutes: number}} movement
 */
export function dragDeltas({ dx, dy, columnWidth, hourPx, snapMinutes }) {
  const days = columnWidth > 0 ? Math.round(dx / columnWidth) : 0;
  const minutes = Math.round((dy / hourPx) * (60 / snapMinutes)) * snapMinutes;
  return { days, minutes };
}

/** Minute of the day under a click at `offsetY` inside a column that is `columnHeight` tall, snapped down. */
export function minuteFromOffset(offsetY, columnHeight, snapMinutes) {
  const raw = (Math.max(offsetY, 0) / columnHeight) * MINUTES_PER_DAY;
  return Math.min(Math.floor(raw / snapMinutes) * snapMinutes, MINUTES_PER_DAY - snapMinutes);
}
