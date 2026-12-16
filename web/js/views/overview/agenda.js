/**
 * DOM-free grouping of calendar data for the Overview. Events and tasks arrive already parsed by
 * calendar/listing.js, with times as "wall minutes" on the clock of the user's SOGo time zone.
 */
import { addDays, dayOfWall, dayStartMinutes, diffDays } from '../calendar/dates.js';

/** Days ahead the timeline covers (matches the server filter view_next14). */
const HORIZON_DAYS = 14;
const DONE_STATES = new Set(['completed', 'cancelled']);

/**
 * Events from today on, grouped by the day they start (an event that began before today and is still running is
 * shown under today). Cancelled events and events that already ended are left out. Days without events are not listed.
 * @param {{startWall: number, endWall: number, status: string}[]} events
 * @param {Date} today civil date
 * @param {number} nowWall current wall minutes
 * @returns {{date: Date, offset: number, events: object[]}[]}
 */
export function groupEvents(events, today, nowWall) {
  const todayStart = dayStartMinutes(today);
  const limit = dayStartMinutes(addDays(today, HORIZON_DAYS));
  const groups = new Map();
  const sorted = events
    .filter((event) => event.status !== 'cancelled' && event.startWall < limit && (event.allDay ? event.endWall > todayStart : event.endWall > nowWall || event.startWall >= nowWall))
    .sort((a, b) => a.startWall - b.startWall || a.title.localeCompare(b.title));
  for (const event of sorted) {
    const day = dayOfWall(Math.max(event.startWall, todayStart));
    const key = day.getTime();
    const group = groups.get(key) ?? { date: day, offset: diffDays(today, day), events: [] };
    group.events.push(event);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** Number of events in the group with the given offset from today (0 today, 1 tomorrow). */
export function eventsAtOffset(groups, offset) {
  return groups.find((group) => group.offset === offset)?.events.length ?? 0;
}

/** The first event still to come, or null. */
export function nextEvent(groups) {
  const group = groups[0];
  const event = group?.events[0];
  return group && event ? { event, date: group.date, offset: group.offset } : null;
}

/**
 * Splits open tasks into overdue, due in the next 14 days, due later and without a due date. SOGo marks overdue tasks
 * itself (the status class "overdue" in taskslist); without that class a task is overdue when its due time has passed.
 * @param {{status: string, flag: string, dueWall: number | null}[]} tasks
 * @param {Date} today civil date
 * @param {number} nowWall current wall minutes
 */
export function splitTasks(tasks, today, nowWall) {
  const limit = dayStartMinutes(addDays(today, HORIZON_DAYS));
  const out = { overdue: [], upcoming: [], later: [], undated: [] };
  for (const task of tasks) {
    if (DONE_STATES.has(task.status) || task.flag === 'completed') continue;
    if (task.dueWall === null) out.undated.push(task);
    else if (task.flag === 'overdue' || (task.flag === '' && task.dueWall < nowWall)) out.overdue.push(task);
    else if (task.dueWall < limit) out.upcoming.push(task);
    else out.later.push(task);
  }
  const byDue = (a, b) => (a.dueWall ?? 0) - (b.dueWall ?? 0) || a.title.localeCompare(b.title);
  out.overdue.sort(byDue);
  out.upcoming.sort(byDue);
  return out;
}

/** Whole days between today and the due day of a task (negative when overdue). */
export function dueOffset(task, today) {
  return task.dueWall === null ? null : diffDays(today, dayOfWall(task.dueWall));
}
