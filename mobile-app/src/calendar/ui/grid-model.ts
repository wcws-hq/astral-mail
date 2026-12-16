/** The week and day time grid: day columns, all-day events, positioned blocks, the current-time line and where a tap lands. Pure. */
import { MINUTES_PER_DAY, dayKey, partsFromWall, sameDay } from '../dates';
import type { CalendarFormat } from '../format';
import { blockStyle, groupByDay, layoutColumns, minuteFromOffset, type DayEntry } from '../layout';
import type { CalendarEvent } from '../listing';
import { eventRow, type EventRowModel } from './row-model';

/** A tap on empty space snaps to this many minutes. */
export const SNAP_MINUTES = 30;
/** How far above the first event the grid scrolls, so it is not glued to the top edge. */
const SCROLL_LEAD_MINUTES = 30;
/** All-day events shown per day before the rest fold into a count. */
export const MAX_ALL_DAY = 3;

export interface GridBlock {
  key: string;
  row: EventRowModel;
  startMin: number;
  endMin: number;
  /** Percent of the day column. */
  top: number;
  height: number;
  left: number;
  width: number;
}

export interface GridDay {
  key: string;
  day: Date;
  weekday: string;
  number: number;
  isToday: boolean;
  label: string;
  allDay: EventRowModel[];
  blocks: GridBlock[];
  /** Percent of the column where the current-time line sits; null on other days. */
  nowPercent: number | null;
}

export interface TimeGridModel {
  days: GridDay[];
  hours: { minutes: number; label: string }[];
  hasAllDay: boolean;
}

const HOURS = Array.from({ length: 24 }, (_, hour) => hour * 60);
const MS_PER_MINUTE = 60_000;

/**
 * The label of an hour on the rail: just the hour, '8 AM' or '08', so it never wraps. The person's own time pattern would
 * give '08:00 AM', which does not fit the rail; only its 12 or 24 hour clock is followed.
 */
function railLabel(minutes: number, fmt: CalendarFormat): string {
  const twelveHour = /[ap]\.?\s?m/i.test(fmt.time(0));
  return new Intl.DateTimeFormat(fmt.language, {
    timeZone: 'UTC',
    hour: 'numeric',
    hourCycle: twelveHour ? 'h12' : 'h23',
  }).format(new Date(minutes * MS_PER_MINUTE));
}

export function buildTimeGrid({
  days,
  events,
  today,
  nowMinute,
  colorOf,
  fmt,
}: {
  days: readonly Date[];
  events: readonly CalendarEvent[];
  today: Date;
  nowMinute: number;
  colorOf: (pid: string) => string;
  fmt: CalendarFormat;
}): TimeGridModel {
  const first = days[0];
  const last = days.at(-1);
  const groups = first && last ? groupByDay(events, first, last) : new Map<string, DayEntry<CalendarEvent>[]>();
  const columns = days.map((day): GridDay => {
    const entries = groups.get(dayKey(day)) ?? [];
    const timed = entries.filter((entry) => !entry.event.allDay);
    const placements = layoutColumns(
      timed.map((entry) => ({ key: entry.event.key, startMin: entry.segment.startMin, endMin: entry.segment.endMin })),
    );
    const isToday = sameDay(day, today);
    return {
      key: dayKey(day),
      day,
      weekday: fmt.weekdayShort(day),
      number: day.getUTCDate(),
      isToday,
      label: `${fmt.dayHeading(day)}${isToday ? ', today' : ''}`,
      allDay: entries
        .filter((entry) => entry.event.allDay)
        .map((entry) => eventRow(entry, colorOf(entry.event.pid), fmt)),
      blocks: timed.flatMap((entry) => {
        const placement = placements.get(entry.event.key);
        if (!placement) return [];
        return [
          {
            key: `${entry.event.key}@${entry.segment.dayKey}`,
            row: eventRow(entry, colorOf(entry.event.pid), fmt),
            startMin: entry.segment.startMin,
            endMin: entry.segment.endMin,
            ...blockStyle(entry.segment, placement, 0, MINUTES_PER_DAY),
          },
        ];
      }),
      nowPercent: isToday ? (nowMinute / MINUTES_PER_DAY) * 100 : null,
    };
  });
  return {
    days: columns,
    hours: HOURS.map((minutes) => ({ minutes, label: railLabel(minutes, fmt) })),
    hasAllDay: columns.some((column) => column.allDay.length > 0),
  };
}

/** The minute of the day the grid scrolls to when it opens: just before the first event, or the start of the working day. */
export function scrollMinute(model: TimeGridModel, dayStart: number): number {
  const starts = model.days.flatMap((day) => day.blocks.map((block) => block.startMin));
  const target = starts.length > 0 ? Math.min(dayStart, ...starts) : dayStart;
  return Math.max(target - SCROLL_LEAD_MINUTES, 0);
}

/** The day and "HH:MM" under a tap at `offsetY` in a column `columnHeight` tall. */
export function slotAt(day: Date, offsetY: number, columnHeight: number): { day: Date; time: string } {
  return { day, time: partsFromWall(minuteFromOffset(offsetY, columnHeight, SNAP_MINUTES)).time };
}

/** The all-day events of a column that fit, and how many are left over. */
export function foldAllDay(rows: readonly EventRowModel[]): { shown: EventRowModel[]; hidden: number } {
  return { shown: rows.slice(0, MAX_ALL_DAY), hidden: Math.max(rows.length - MAX_ALL_DAY, 0) };
}
