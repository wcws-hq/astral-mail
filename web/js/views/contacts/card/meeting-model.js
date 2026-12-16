/**
 * DOM-free model of the meetings in the contact card: the two calendar windows that are read, and which events
 * count as "with this person". An event counts when the address is among its attendees (SOGo's c_partmails); events
 * the person organised without being listed as an attendee are not found, and neither are calendars that are
 * switched off in the calendar list.
 */
import { addDays } from '../../calendar/dates.js';

/** Days read before and after today. */
export const WINDOW_DAYS = 90;
/** Meetings listed per group (upcoming, past). */
export const MAX_MEETINGS = 6;

/**
 * The two ranges to ask the calendar for, as civil dates: the days before today and today with the days after.
 * They are two requests so one slow or failing range does not hide the other.
 * @param {Date} today civil date (UTC midnight)
 */
export function meetingWindows(today) {
  return {
    past: { first: addDays(today, -WINDOW_DAYS), last: addDays(today, -1) },
    ahead: { first: today, last: addDays(today, WINDOW_DAYS) },
  };
}

/** True when the address is one of the event's attendees. */
export function hasAttendee(event, email) {
  return event.partmails.some((address) => address.trim().toLowerCase() === email);
}

/**
 * The events with the person, split into what is still to come (or going on now) and what is over. A repeating
 * event is one entry: the next occurrence for upcoming, the latest for past, with the number of other occurrences
 * inside the window.
 * @param {object[]} events parsed events (calendar/listing.js)
 * @param {string} email lower-case address
 * @param {number} nowWall minutes since 1970 on the clock of the user's time zone
 */
export function selectMeetings(events, email, nowWall) {
  const seen = new Set();
  const mine = events.filter((event) => {
    if (!hasAttendee(event, email) || seen.has(event.key)) return false;
    seen.add(event.key);
    return true;
  });
  const isPast = (event) => event.endWall <= nowWall;
  const upcoming = collapse(mine.filter((event) => !isPast(event)).sort((a, b) => a.startWall - b.startWall));
  const past = collapse(mine.filter(isPast).sort((a, b) => b.startWall - a.startWall));
  return {
    upcoming: upcoming.slice(0, MAX_MEETINGS),
    upcomingTotal: upcoming.length,
    past: past.slice(0, MAX_MEETINGS),
    pastTotal: past.length,
  };
}

/** One entry per series, keeping the first occurrence of an already sorted list (oldest first for upcoming, newest first for past). */
function collapse(sorted) {
  const bySeries = new Map();
  for (const event of sorted) {
    const series = `${event.pid}/${event.id}`;
    const entry = bySeries.get(series);
    if (entry) entry.more += 1;
    else bySeries.set(series, { event, more: 0 });
  }
  return [...bySeries.values()];
}
