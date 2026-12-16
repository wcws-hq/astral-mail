/**
 * SOGo's own reading of a calendar invitation (the iMIP part of the message view: what it offers to do, and who it lists)
 * and the cards the server built from the same message are two views of one thing. This pairs them, so the calendar card
 * can offer SOGo's actions, and builds a card from the invitation alone when the server found none (port of
 * web/js/views/mail/cards/invitations.js).
 */
import type { Invitation } from '../parts';
import { isDrawnType, isRecord, type Card, type CardData } from './cards-model';

export type Answer = 'accepted' | 'declined' | 'tentative' | 'needs-action' | 'delegated';
const ANSWERS: readonly Answer[] = ['accepted', 'declined', 'tentative', 'needs-action', 'delegated'];
const TITLE_LABELS = new Set(['summary', 'title']);

const lower = (value: unknown): string => (typeof value === 'string' ? value : '').trim().toLowerCase();

/** The answer words used by iCalendar, lower case, or null for anything else. */
export function normalizeAnswer(value: unknown): Answer | null {
  const answer = lower(value).replace(/_/g, '-');
  return ANSWERS.find((entry) => entry === answer) ?? null;
}

/** A card together with the invitation SOGo offers actions for (null when none), and whether the app made the card itself. */
export interface CardItem {
  card: Card;
  invitation: Invitation | null;
  fallback: boolean;
}

const people = (card: Card): Record<string, unknown>[] => {
  const attendees = Array.isArray(card.data.attendees) ? (card.data.attendees as unknown[]) : [];
  return [...attendees, card.data.organizer].filter(isRecord);
};

function overlap(card: Card, invitation: Invitation): number {
  const emails = new Set(
    people(card)
      .map((person) => lower(person.email))
      .filter(Boolean),
  );
  return invitation.participants.filter((person) => emails.has(lower(person.email))).length;
}

/**
 * Pairs the calendar cards that came from an iCalendar part with the invitations of the message view: first by how many
 * participants they share, then in order. An invitation is used by at most one card.
 * `forCard` has, for each card, the index of its invitation (null when none); `unmatched` the invitations no card took.
 */
export function matchInvitations(
  cards: readonly Card[],
  invitations: readonly Invitation[],
): { forCard: (number | null)[]; unmatched: number[] } {
  const forCard: (number | null)[] = cards.map(() => null);
  const taken = new Set<number>();
  const eligible = cards.flatMap((card, index) => (card.type === 'calendar' && card.source === 'ical' ? [index] : []));
  const pairs: { cardIndex: number; invitationIndex: number; score: number }[] = [];
  for (const cardIndex of eligible) {
    const card = cards[cardIndex];
    if (!card) continue;
    invitations.forEach((invitation, invitationIndex) => {
      const score = overlap(card, invitation);
      if (score > 0) pairs.push({ cardIndex, invitationIndex, score });
    });
  }
  pairs.sort((a, b) => b.score - a.score || a.cardIndex - b.cardIndex || a.invitationIndex - b.invitationIndex);
  for (const { cardIndex, invitationIndex } of pairs) {
    if (forCard[cardIndex] !== null || taken.has(invitationIndex)) continue;
    forCard[cardIndex] = invitationIndex;
    taken.add(invitationIndex);
  }
  for (const cardIndex of eligible) {
    if (forCard[cardIndex] !== null) continue;
    const free = invitations.findIndex((_invitation, index) => !taken.has(index));
    if (free === -1) break;
    forCard[cardIndex] = free;
    taken.add(free);
  }
  return { forCard, unmatched: invitations.flatMap((_invitation, index) => (taken.has(index) ? [] : [index])) };
}

/** The answer the signed-in person has given: what SOGo lists for them, else what the card's attendee list says. */
export function currentAnswer(card: Card, invitation: Invitation | null, ownEmail: string): Answer | null {
  const own = lower(ownEmail);
  const listed = invitation?.participants.find((person) => own !== '' && lower(person.email) === own);
  const attendees = Array.isArray(card.data.attendees) ? (card.data.attendees as unknown[]).filter(isRecord) : [];
  const attendee = attendees.find((person) => person.self === true || (own !== '' && lower(person.email) === own));
  return normalizeAnswer(listed?.status) ?? normalizeAnswer(attendee?.status);
}

/**
 * A calendar card made from SOGo's invitation alone, for when the server found no card. SOGo's actions say what kind of
 * message it is: only "remove from calendar" means a cancellation, only "update status" a reply.
 */
export function fallbackCard(invitation: Invitation, index: number, ownEmail: string): Card {
  const own = lower(ownEmail);
  const answers = invitation.actions.some((name) => name === 'accept' || name === 'decline' || name === 'tentative');
  let method = 'REQUEST';
  if (!answers && invitation.actions.includes('deleteFromCalendar')) method = 'CANCEL';
  else if (!answers && invitation.actions.includes('updateUserStatus')) method = 'REPLY';
  const titled = invitation.fields.find((entry) => TITLE_LABELS.has(lower(entry.label)));
  const data: CardData = {
    method,
    attendees: invitation.participants.map((person) => ({
      name: person.name,
      email: person.email,
      status: normalizeAnswer(person.status) ?? 'needs-action',
      role: '',
      self: own !== '' && lower(person.email) === own,
    })),
    attendeeCount: invitation.participants.length,
  };
  return {
    id: `calendar:invitation:${index}`,
    type: 'calendar',
    title: titled?.value || 'Calendar invitation',
    subtitle: invitation.notes[0] ?? '',
    status: method === 'CANCEL' ? 'cancelled' : null,
    dates: {},
    timeZone: null,
    allDay: false,
    fields: invitation.fields
      .filter((entry) => entry !== titled)
      .map((entry) => ({ label: entry.label, kind: 'text' as const, value: entry.value })),
    image: null,
    actions: [],
    source: 'ical',
    sources: ['ical'],
    ids: {},
    sender: { domain: '', matchesLinks: false },
    data,
  };
}

/**
 * Everything the cards area shows: the server's cards of a type the app draws, each with its invitation, then a card made
 * from every invitation that no card took.
 */
export function buildCardItems(
  cards: readonly Card[],
  invitations: readonly Invitation[],
  ownEmail: string,
): CardItem[] {
  const drawn = cards.filter((card) => isDrawnType(card.type));
  const { forCard, unmatched } = matchInvitations(drawn, invitations);
  const items: CardItem[] = drawn.map((card, index) => {
    const at = forCard[index];
    return { card, invitation: at === null || at === undefined ? null : (invitations[at] ?? null), fallback: false };
  });
  for (const index of unmatched) {
    const invitation = invitations[index];
    if (invitation) items.push({ card: fallbackCard(invitation, index, ownEmail), invitation, fallback: true });
  }
  return items;
}
