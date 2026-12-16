/**
 * What changed in an updated invitation. The reader's personal calendar may still hold the version they accepted; when it
 * does, the card is compared with it. Only the personal calendar is asked (one request): another calendar, a missing event
 * or any failure just means no list.
 */
import { fetchItem } from '../../calendar/api.js';
import { parseViewDate, wallFromParts } from '../../calendar/dates.js';
import { cardSpan } from './conflicts.js';
import { userTimeZone } from './format.js';

const PERSONAL = 'personal';

const same = (a, b) => String(a ?? '').trim() === String(b ?? '').trim();

/** The span of a SOGo event view in wall minutes (all-day events cover whole days). */
function viewSpan(view) {
  const start = parseViewDate(view.startDate);
  const end = parseViewDate(view.endDate);
  if (!start) return null;
  const first = wallFromParts(start.date, start.time);
  if (Number(view.isAllDay) === 1) return { start: first, end: wallFromParts(end?.date ?? start.date, '00:00') + 1440 };
  return { start: first, end: end ? wallFromParts(end.date, end.time) : first + 1 };
}

/** The differences between a card and the stored event, as short sentences ("Time changed"). */
export function describeChanges(card, view, timeZone) {
  const changes = [];
  const was = viewSpan(view);
  const now = cardSpan(card, timeZone);
  if (was && now && (was.start !== now.start || (card.dates.end !== undefined && was.end !== now.end))) changes.push('Time changed');
  if (!same(view.location, card.data?.location)) changes.push('Location changed');
  if (!same(view.summary, card.title)) changes.push('Title changed');
  return changes;
}

/** Looks the event up by its UID. Resolves to a list of changes (possibly empty), or rejects when it cannot be found. */
export async function loadChanges(card, { timeZone = userTimeZone() } = {}) {
  const uid = card.ids?.uid;
  if (!uid) return [];
  return describeChanges(card, await fetchItem(PERSONAL, `${uid}.ics`), timeZone);
}
