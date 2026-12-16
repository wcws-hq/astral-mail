/**
 * The states every card can be in, whatever its type: the status badge, "Past" and cancelled. The container reads
 * them and styles the card; renderers only ask whether the card is cancelled or past.
 */
import { parseCardDate, wallNow, wallOf } from './format.js';

const DAY_MS = 86_400_000;

export const STATUS_LABELS = {
  confirmed: 'Confirmed',
  cancelled: 'Cancelled',
  updated: 'Updated',
  pending: 'Pending',
  processing: 'Processing',
  'payment-due': 'Payment due',
  'in-transit': 'In transit',
  ready: 'Ready',
  delivered: 'Delivered',
  returned: 'Returned',
  problem: 'Problem',
};

const BAD = new Set(['cancelled', 'problem', 'returned']);

/** When a card is over, as a wall clock in the reader's zone (a whole day ends after its last day), or null for a card with no time. */
function endOf(card, timeZone) {
  const recurrence = card.data?.recurrence;
  const recurring = card.data?.recurring === true;
  const text = recurring ? recurrence?.until : (card.dates.end ?? card.dates.start ?? card.dates.due);
  const parsed = typeof text === 'string' ? parseCardDate(text) : null;
  if (!parsed) return null;
  const wall = wallOf(parsed, timeZone).wall;
  return parsed.kind === 'day' ? wall + DAY_MS : wall;
}

/** Whether the card's end (else its start, else its due date) is behind `now`. A repeating event is over only after its last day. */
export function isPast(card, { now = new Date(), timeZone }) {
  const end = endOf(card, timeZone);
  return end !== null && end <= wallNow(now, timeZone);
}

/**
 * @returns {{cancelled: boolean, past: boolean, badges: {text: string, tone: 'bad'|'neutral'}[]}}
 */
export function cardState(card, options) {
  const cancelled = card.status === 'cancelled';
  const past = !cancelled && isPast(card, options);
  const badges = [];
  // For a calendar part "confirmed" is just the normal state of an event, not news, so it gets no badge.
  if (card.status !== null && !(card.status === 'confirmed' && card.source === 'ical')) badges.push({ text: STATUS_LABELS[card.status], tone: BAD.has(card.status) ? 'bad' : 'neutral' });
  if (past) badges.push({ text: 'Past', tone: 'neutral' });
  return { cancelled, past, badges };
}
