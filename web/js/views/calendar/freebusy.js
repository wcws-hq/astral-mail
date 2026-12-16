/**
 * Free/busy data of attendees. The response of freebusy.ifb/ajaxRead is {day: {hour: {"0": 0|1, "15": ..., "30": ..., "45": ...}}}
 * (js/Scheduler/Attendees.service.js updateFreeBusyAttendee); here it becomes 96 quarter-hour flags per day.
 */
import { addDays, dayKey } from './dates.js';

export const QUARTERS_PER_DAY = 96;
const QUARTERS_PER_HOUR = 4;
const QUARTER_MINUTES = 15;
const SEARCH_DAYS = 14;

/**
 * @param {object} data response of ajaxRead
 * @param {string[]} days day keys ("YYYYMMDD") to fill
 * @returns {Map<string, number[]>} day key to 96 flags (1 = busy)
 */
export function parseFreeBusy(data, days) {
  const result = new Map();
  for (const day of days) {
    const flags = new Array(QUARTERS_PER_DAY).fill(0);
    const hours = data?.[day] ?? {};
    for (let hour = 0; hour < 24; hour += 1) {
      const quarters = hours[String(hour)];
      if (!quarters) continue;
      for (let quarter = 0; quarter < QUARTERS_PER_HOUR; quarter += 1) {
        flags[hour * QUARTERS_PER_HOUR + quarter] = Number(quarters[String(quarter * QUARTER_MINUTES)]) ? 1 : 0;
      }
    }
    result.set(day, flags);
  }
  return result;
}

/** Day keys from `first` to `last` inclusive (civil dates). */
export function dayKeysBetween(first, last) {
  const keys = [];
  for (let day = first; day.getTime() <= last.getTime(); day = addDays(day, 1)) keys.push(dayKey(day));
  return keys;
}

/** Busy wherever any of the maps is busy. */
export function mergeBusy(maps, days) {
  const merged = new Map();
  for (const day of days) {
    const flags = new Array(QUARTERS_PER_DAY).fill(0);
    for (const map of maps) {
      const source = map.get(day);
      if (source) source.forEach((value, index) => {
        if (value) flags[index] = 1;
      });
    }
    merged.set(day, flags);
  }
  return merged;
}

/**
 * Looks for the next (or previous) free slot, like the attendee editor's "next slot" buttons.
 * @param {{busy: Map<string, number[]>, day: Date, startQuarter: number, durationQuarters: number, direction: 1|-1, windowStart: number, windowEnd: number, weekdays?: Set<number>}} options
 *   windowStart and windowEnd are quarters of the day the slot must fit in.
 * @returns {{day: Date, quarter: number}|null}
 */
export function findSlot({ busy, day, startQuarter, durationQuarters, direction, windowStart, windowEnd, weekdays }) {
  for (let offset = 0; offset <= SEARCH_DAYS; offset += 1) {
    const current = addDays(day, direction * offset);
    if (weekdays && !weekdays.has(current.getUTCDay())) continue;
    const flags = busy.get(dayKey(current));
    if (!flags) continue;
    const last = windowEnd - durationQuarters;
    const quarters = [];
    for (let quarter = windowStart; quarter <= last; quarter += 1) quarters.push(quarter);
    if (direction < 0) quarters.reverse();
    for (const quarter of quarters) {
      if (offset === 0 && (direction > 0 ? quarter <= startQuarter : quarter >= startQuarter)) continue;
      let free = true;
      for (let step = 0; step < durationQuarters; step += 1) {
        if (flags[quarter + step]) {
          free = false;
          break;
        }
      }
      if (free) return { day: current, quarter };
    }
  }
  return null;
}

/** Quarter-hour index of an "HH:MM" time. */
export function quarterOf(time) {
  const [hour, minute] = time.split(':').map(Number);
  return hour * QUARTERS_PER_HOUR + Math.floor(minute / QUARTER_MINUTES);
}

export function quarterTime(quarter) {
  const hour = Math.floor(quarter / QUARTERS_PER_HOUR);
  const minute = (quarter % QUARTERS_PER_HOUR) * QUARTER_MINUTES;
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}
