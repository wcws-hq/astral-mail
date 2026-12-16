/**
 * SOGo's own reading of a calendar invitation (the iMIP part of the message view: what it offers to do, and who it lists)
 * and the cards the server built from the same message are two views of one thing. This pairs them, so the calendar card
 * can offer SOGo's actions, and builds a card from the invitation alone when the server found none.
 */

const ANSWERS = new Set(['accepted', 'declined', 'tentative', 'needs-action', 'delegated']);
const TITLE_LABELS = new Set(['summary', 'title']);

const lower = (value) => String(value ?? '').trim().toLowerCase();

/** The answer words used by iCalendar, lower case, or null for anything else. */
export function normalizeAnswer(value) {
  const answer = lower(value).replace(/_/g, '-');
  return ANSWERS.has(answer) ? answer : null;
}

const cardEmails = (card) => {
  const people = [...(Array.isArray(card.data?.attendees) ? card.data.attendees : []), card.data?.organizer];
  return new Set(people.map((person) => lower(person?.email)).filter(Boolean));
};

const overlap = (card, invitation) => {
  const emails = cardEmails(card);
  return invitation.participants.filter((person) => emails.has(lower(person.email))).length;
};

/**
 * Pairs the calendar cards that came from an iCalendar part with the invitations of the message view: first by how many
 * participants they share, then in order. An invitation is used by at most one card.
 * @returns {{forCard: (number|null)[], unmatched: number[]}} for each card the index of its invitation (null when none), and the invitations no card took
 */
export function matchInvitations(cards, invitations) {
  const forCard = cards.map(() => null);
  const taken = new Set();
  const eligible = cards.flatMap((card, index) => (card.type === 'calendar' && card.source === 'ical' ? [index] : []));
  const pairs = [];
  for (const cardIndex of eligible) {
    invitations.forEach((invitation, invitationIndex) => {
      const score = overlap(cards[cardIndex], invitation);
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
export function currentAnswer(card, invitation, ownEmail) {
  const own = lower(ownEmail);
  const listed = invitation?.participants.find((person) => own !== '' && lower(person.email) === own);
  const attendee = (Array.isArray(card.data?.attendees) ? card.data.attendees : []).find((person) => person?.self === true || (own !== '' && lower(person?.email) === own));
  return normalizeAnswer(listed?.status) ?? normalizeAnswer(attendee?.status);
}

/**
 * A calendar card made from SOGo's invitation alone, for when the server found no card. SOGo's actions say what kind of
 * message it is: only "remove from calendar" means a cancellation, only "update status" a reply.
 */
export function fallbackCard(invitation, index, ownEmail) {
  const own = lower(ownEmail);
  const answers = invitation.actions.some((name) => name === 'accept' || name === 'decline' || name === 'tentative');
  let method = 'REQUEST';
  if (!answers && invitation.actions.includes('deleteFromCalendar')) method = 'CANCEL';
  else if (!answers && invitation.actions.includes('updateUserStatus')) method = 'REPLY';
  const titled = invitation.fields.find((entry) => TITLE_LABELS.has(lower(entry.label)));
  return {
    id: `calendar:invitation:${index}`,
    type: 'calendar',
    title: titled?.value || 'Calendar invitation',
    subtitle: invitation.notes[0] ?? '',
    status: method === 'CANCEL' ? 'cancelled' : null,
    dates: {},
    timeZone: null,
    allDay: false,
    fields: invitation.fields.filter((entry) => entry !== titled).map((entry) => ({ label: entry.label, kind: 'text', value: entry.value })),
    image: null,
    actions: [],
    source: 'ical',
    sources: ['ical'],
    ids: {},
    sender: { domain: '', matchesLinks: false },
    data: {
      method,
      attendees: invitation.participants.map((person) => ({ name: person.name, email: person.email, status: normalizeAnswer(person.status) ?? 'needs-action', role: '', self: own !== '' && lower(person.email) === own })),
      attendeeCount: invitation.participants.length,
    },
  };
}
