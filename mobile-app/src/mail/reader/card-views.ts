/**
 * What each kind of card shows, as plain data the screen draws (the logic of web/js/views/mail/cards/types/*.js and
 * states.js without any markup). A card's body values come from the server's `data`, each checked for its type.
 */
import type { IconName } from '@/ui';
import type { Invitation } from '../parts';
import {
  describeRecurrence,
  formatDate,
  formatDateRange,
  formatDateTime,
  formatMoney,
  parseCardDate,
  relativeHint,
  wallNow,
  wallOf,
  type FormatContext,
} from './card-format';
import { currentAnswer, normalizeAnswer, type Answer } from './card-invitations';
import { isRecord, type Card, type CardAction, type CardStatus } from './cards-model';

const DAY_MS = 86_400_000;
const MAX_GUESTS = 6;
const MAX_ITEMS = 3;

export interface CardEnvironment extends FormatContext {
  ownEmail: string;
}

export const STATUS_LABELS: Record<CardStatus, string> = {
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
const BAD: readonly CardStatus[] = ['cancelled', 'problem', 'returned'];

const str = (value: unknown): string => (typeof value === 'string' ? value : '');

/** When a card is over, as a wall clock in the reader's zone (a whole day ends after its last day), or null for a card with no time. */
function endOf(card: Card, timeZone: string): number | null {
  const recurrence = isRecord(card.data.recurrence) ? card.data.recurrence : null;
  const recurring = card.data.recurring === true;
  const when = recurring ? recurrence?.until : (card.dates.end ?? card.dates.start ?? card.dates.due);
  const parsed = typeof when === 'string' ? parseCardDate(when) : null;
  if (!parsed) return null;
  const wall = wallOf(parsed, timeZone).wall;
  return parsed.kind === 'day' ? wall + DAY_MS : wall;
}

export interface Badge {
  text: string;
  tone: 'bad' | 'neutral';
}

export interface CardState {
  cancelled: boolean;
  past: boolean;
  badges: Badge[];
}

/** The states every card can be in: the status badge, "Past" and cancelled. */
export function cardState(card: Card, env: FormatContext): CardState {
  const cancelled = card.status === 'cancelled';
  const end = endOf(card, env.timeZone);
  const past = !cancelled && end !== null && end <= wallNow(env.now, env.timeZone);
  const badges: Badge[] = [];
  // For a calendar part "confirmed" is just the normal state of an event, not news, so it gets no badge.
  if (card.status !== null && !(card.status === 'confirmed' && card.source === 'ical'))
    badges.push({ text: STATUS_LABELS[card.status], tone: BAD.includes(card.status) ? 'bad' : 'neutral' });
  if (past) badges.push({ text: 'Past', tone: 'neutral' });
  return { cancelled, past, badges };
}

/** The icon of a card's tile, by card type. */
export const CARD_ICONS: Record<string, IconName> = { calendar: 'calendar', order: 'package', parcel: 'package' };

// ---- calendar ----

const ANSWER_TEXT: Record<Answer, string> = {
  accepted: 'Accepted',
  declined: 'Declined',
  tentative: 'Tentative',
  'needs-action': 'No reply',
  delegated: 'Delegated',
};
const ANSWER_ICON: Record<Answer, IconName> = {
  accepted: 'check',
  declined: 'x',
  tentative: 'help',
  'needs-action': 'clock',
  delegated: 'user',
};
const REPLY_TEXT: Record<Answer, string> = {
  accepted: 'accepted',
  declined: 'declined',
  tentative: 'replied tentatively',
  'needs-action': 'has not answered',
  delegated: 'delegated this invitation',
};
const PROVIDERS: Record<string, string> = {
  meet: 'Google Meet',
  zoom: 'Zoom',
  teams: 'Microsoft Teams',
  webex: 'Webex',
};

export type RsvpAction = 'accept' | 'tentative' | 'decline';
export type ImipLink = 'addToCalendar' | 'updateUserStatus' | 'deleteFromCalendar';
const RSVP: readonly { action: RsvpAction; label: string; answer: Answer }[] = [
  { action: 'accept', label: 'Accept', answer: 'accepted' },
  { action: 'tentative', label: 'Tentative', answer: 'tentative' },
  { action: 'decline', label: 'Decline', answer: 'declined' },
];
const LINKS: readonly { action: ImipLink; label: string }[] = [
  { action: 'addToCalendar', label: 'Add to calendar' },
  { action: 'updateUserStatus', label: 'Update status' },
  { action: 'deleteFromCalendar', label: 'Remove from calendar' },
];

export interface Guest {
  name: string;
  status: Answer;
  statusText: string;
  icon: IconName;
  self: boolean;
}

export interface CalendarView {
  when: string;
  hint: string | null;
  recurrence: string;
  location: string;
  organizer: string;
  /** The server's own fields, shown only when the card has no date. */
  fields: { label: string; value: string }[];
  join: { label: string; action: CardAction } | null;
  reply: { text: string; icon: IconName } | null;
  guests: Guest[];
  moreGuests: number;
  description: string;
  revision: number | null;
  cancelled: boolean;
  past: boolean;
  rsvp: { action: RsvpAction; label: string; chosen: boolean }[];
  links: { action: ImipLink; label: string }[];
}

interface Person {
  name: string;
  email: string;
  status: string;
  self: boolean;
}

function person(value: unknown): Person | null {
  if (!isRecord(value)) return null;
  const email = str(value.email);
  const name = str(value.name) || email;
  return name === '' ? null : { name, email, status: str(value.status), self: value.self === true };
}

const present = <T>(value: T | null): value is T => value !== null;

export function calendarView(card: Card, invitation: Invitation | null, env: CardEnvironment): CalendarView {
  const state = cardState(card, env);
  const data = card.data;
  const method = str(data.method).toUpperCase();
  const attendees = (Array.isArray(data.attendees) ? (data.attendees as unknown[]) : []).map(person).filter(present);
  const attendeeCount =
    typeof data.attendeeCount === 'number' &&
    Number.isInteger(data.attendeeCount) &&
    data.attendeeCount >= attendees.length
      ? data.attendeeCount
      : attendees.length;
  const organizer = person(data.organizer);
  const provider = isRecord(data.join) ? str(data.join.provider) : '';
  const answer = currentAnswer(card, invitation, env.ownEmail);
  const when = card.dates.start
    ? formatDateRange({ start: card.dates.start, end: card.dates.end, allDay: card.allDay }, env)
    : '';
  const joinAction = state.cancelled ? undefined : card.actions.find((entry) => entry.type === 'join');
  const guests = attendees.slice(0, MAX_GUESTS).map<Guest>((entry) => {
    const status = entry.self && answer ? answer : (normalizeAnswer(entry.status) ?? 'needs-action');
    return { name: entry.name, status, statusText: ANSWER_TEXT[status], icon: ANSWER_ICON[status], self: entry.self };
  });
  const first = attendees[0];
  const replyStatus = first ? (normalizeAnswer(first.status) ?? 'needs-action') : 'needs-action';
  const offered = invitation?.actions ?? [];
  const sequence = typeof data.sequence === 'number' && Number.isInteger(data.sequence) ? data.sequence : 0;
  const wanted: readonly ImipLink[] = state.cancelled
    ? ['deleteFromCalendar']
    : method === 'REPLY'
      ? ['updateUserStatus']
      : LINKS.map((entry) => entry.action);
  return {
    when,
    hint: card.dates.start && !state.cancelled ? relativeHint(card.dates.start, env) : null,
    recurrence: isRecord(data.recurrence) ? describeRecurrence(data.recurrence, env.locale, card.dates.start) : '',
    location: str(data.location),
    organizer: organizer ? `Organized by ${organizer.name}` : '',
    fields:
      when === '' ? card.fields.map((entry) => ({ label: entry.label, value: [entry.value].flat().join(', ') })) : [],
    join: joinAction
      ? { label: PROVIDERS[provider] ? `Join with ${PROVIDERS[provider]}` : 'Join meeting', action: joinAction }
      : null,
    reply:
      method === 'REPLY' && first
        ? { text: `${first.name} ${REPLY_TEXT[replyStatus]}`, icon: ANSWER_ICON[replyStatus] }
        : null,
    guests: method === 'REPLY' ? [] : guests,
    moreGuests: method === 'REPLY' ? 0 : Math.max(0, attendeeCount - guests.length),
    description: str(data.description),
    revision: card.status === 'updated' && sequence > 0 ? sequence : null,
    cancelled: state.cancelled,
    past: state.past,
    // SOGo stops offering the answer already given; it is still shown (pressed), so the reader sees where they stand.
    // A past event keeps its answers, but the screen does not let them be pressed.
    rsvp:
      method === 'REPLY' || state.cancelled
        ? []
        : RSVP.filter((entry) => offered.includes(entry.action) || answer === entry.answer).map((entry) => ({
            action: entry.action,
            label: entry.label,
            chosen: answer === entry.answer,
          })),
    links: LINKS.filter((entry) => wanted.includes(entry.action) && offered.includes(entry.action)),
  };
}

// ---- order and parcel ----

export interface OrderView {
  items: { name: string; quantity: number | null; price: string }[];
  more: number;
  total: string;
  meta: string;
  open: CardAction | null;
}

const money = (value: unknown): { amount: string | number; currency: string } | null =>
  isRecord(value) && (typeof value.amount === 'string' || typeof value.amount === 'number')
    ? { amount: value.amount, currency: str(value.currency) }
    : null;

export function orderView(card: Card, env: FormatContext): OrderView {
  const data = card.data;
  const items = (Array.isArray(data.items) ? (data.items as unknown[]) : [])
    .filter(isRecord)
    .map((item) => ({
      name: str(item.name),
      quantity:
        typeof item.quantity === 'number' && Number.isInteger(item.quantity) && item.quantity > 0
          ? item.quantity
          : null,
      price: item.price === undefined ? null : money(item.price),
    }))
    .filter((item) => item.name !== '');
  const shown = items.slice(0, MAX_ITEMS);
  const moreItems =
    typeof data.moreItems === 'number' && Number.isInteger(data.moreItems) && data.moreItems > 0 ? data.moreItems : 0;
  const total = money(data.total);
  const orderDate = str(data.orderDate) || card.dates.ordered || '';
  const placed = orderDate ? formatDate(orderDate, env) : '';
  const orderNumber = str(data.orderNumber);
  const meta = [
    card.subtitle === '' && orderNumber !== '' ? `Order ${orderNumber}` : '',
    placed ? `Placed ${placed}` : '',
  ]
    .filter(Boolean)
    .join(', ');
  return {
    items: shown.map((item) => ({
      name: item.name,
      quantity: item.quantity,
      price: item.price ? formatMoney(item.price.amount, item.price.currency, env.locale) : '',
    })),
    more: moreItems + items.length - shown.length,
    total: total ? formatMoney(total.amount, total.currency, env.locale) : '',
    meta,
    open:
      card.actions.find((entry) => entry.type === 'link' && entry.kind === 'primary') ??
      card.actions.find((entry) => entry.type === 'link') ??
      null,
  };
}

export interface ParcelView {
  expected: string;
  hint: string;
  facts: { label: string; value: string }[];
  track: CardAction | null;
}

export function parcelView(card: Card, env: FormatContext): ParcelView {
  const expected = card.dates.expected ?? '';
  return {
    expected: expected ? (card.allDay ? formatDate(expected, env) : formatDateTime(expected, env)) : '',
    hint: expected ? (relativeHint(expected, env) ?? '') : '',
    facts: card.fields.flatMap((entry) =>
      entry.kind === 'text' && typeof entry.value === 'string' ? [{ label: entry.label, value: entry.value }] : [],
    ),
    track: card.actions.find((entry) => entry.type === 'track') ?? null,
  };
}

/** "Order: Acme Store" style label read by screen readers for a whole card. */
export const cardLabel = (card: Card): string =>
  `${card.type.charAt(0).toUpperCase()}${card.type.slice(1).replace(/-/g, ' ')}: ${card.title}`;
