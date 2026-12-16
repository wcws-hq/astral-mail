/**
 * Does the event of a card clash with something already in the reader's calendar? The question is asked of SOGo after the
 * card is on screen, for the days the event covers (at most a week), and answered as a short list. Times are the calendar's
 * own "wall minutes": minutes since 1970-01-01 on the clock of the reader's zone, so a card date is converted the same way.
 */
import { fetchEventsBlocks } from '../../calendar/api.js';
import { MINUTES_PER_DAY, dayOfWall } from '../../calendar/dates.js';
import { parseEventsBlocks } from '../../calendar/listing.js';
import { parseCardDate, userTimeZone, wallOf } from './format.js';

const MAX_DAYS = 7;
const MAX_FOUND = 20;
const MINUTE_MS = 60_000;

/**
 * The span of a card's event in wall minutes: whole days for an all-day event (the end date counts), else start to end,
 * and one minute long when the card has no end. Null when the card has no usable start.
 */
export function cardSpan(card, timeZone) {
  const start = parseCardDate(card.dates?.start);
  if (!start) return null;
  const first = wallOf(start, timeZone).wall / MINUTE_MS;
  const endDate = parseCardDate(card.dates?.end);
  const last = endDate ? wallOf(endDate, timeZone).wall / MINUTE_MS : null;
  if (card.allDay === true || start.kind === 'day') {
    const dayStart = Math.floor(first / MINUTES_PER_DAY) * MINUTES_PER_DAY;
    const lastDay = last === null ? dayStart : Math.max(dayStart, Math.floor(last / MINUTES_PER_DAY) * MINUTES_PER_DAY);
    return { start: dayStart, end: lastDay + MINUTES_PER_DAY };
  }
  return { start: first, end: last !== null && last > first ? last : first + 1 };
}

/**
 * The events (as the calendar's listing parser returns them) that overlap `span`, left out: the event with the card's own
 * UID, cancelled events, and events marked as free time. Sorted by start, at most MAX_FOUND.
 * @returns {{title: string, start: number, end: number, allDay: boolean}[]}
 */
export function overlapping(events, span, uid) {
  return events
    .filter((event) => event.startWall < span.end && event.endWall > span.start)
    .filter((event) => event.status !== 'cancelled' && event.opaque !== false && (uid === '' || event.id.replace(/\.ics$/i, '') !== uid))
    .sort((a, b) => a.startWall - b.startWall)
    .slice(0, MAX_FOUND)
    .map((event) => ({ title: event.title, start: event.startWall, end: event.endWall, allDay: event.allDay }));
}

/** Asks the reader's calendar about the card's time. Rejects when the calendar cannot be read. */
export async function loadConflicts(card, { timeZone = userTimeZone() } = {}) {
  const span = cardSpan(card, timeZone);
  if (!span) return [];
  const first = dayOfWall(span.start);
  const last = dayOfWall(Math.min(span.end - 1, span.start + MAX_DAYS * MINUTES_PER_DAY - 1));
  const view = first.getTime() === last.getTime() ? 'dayview' : 'weekview';
  const events = parseEventsBlocks(await fetchEventsBlocks(view, first, last), timeZone);
  return overlapping(events, span, card.ids?.uid ?? '');
}
