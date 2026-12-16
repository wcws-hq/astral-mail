/**
 * An iCalendar event (RFC 5545), as carried in mail by RFC 6047 and used with RFC 5546's methods, to a card.
 * Required: UID and DTSTART (the extractor refuses an event without them). The method decides the state:
 * CANCEL, or STATUS:CANCELLED, is cancelled; REQUEST or PUBLISH with SEQUENCE above zero (iTIP has no UPDATE method; a changed
 * meeting is a REQUEST with a higher sequence, and a literal METHOD:UPDATE is read the same way) is updated; a REPLY has no
 * state of its own, it reports one attendee's answer.
 */
import type { CalendarEntity, Card, CardAction, CardStatus } from '../model.ts';
import { defineNormalizer } from '../model.ts';
import { linkAction, linksMatchSender } from '../schema.ts';
import { cleanParagraphs, cleanText, cleanUrl, hostOf, previousDay } from '../values.ts';

const MAX_ATTENDEES = 50;
const URL_IN_TEXT = /https?:\/\/[^\s<>"'`)\]}]+/gi;
const MAX_SCAN = 20_000;
const MAX_FOUND = 10;
const PARTSTATS: readonly string[] = ['accepted', 'declined', 'tentative', 'needs-action', 'delegated'];
const ROLES: readonly string[] = ['chair', 'req-participant', 'opt-participant', 'non-participant'];
const SUBTITLES: Readonly<Record<string, string>> = {
  REQUEST: 'Invitation',
  PUBLISH: 'Event',
  REPLY: 'Reply',
  CANCEL: 'Cancelled event',
  COUNTER: 'Proposed new time',
  DECLINECOUNTER: 'Proposal declined',
  ADD: 'Added to event',
  REFRESH: 'Update requested',
  UPDATE: 'Updated invitation',
};

type Provider = 'meet' | 'zoom' | 'teams' | 'webex' | 'other';

/** Which conferencing service an address belongs to, or null when it is none of the well-known ones. */
function providerOf(host: string): Provider | null {
  if (host === 'meet.google.com') return 'meet';
  if (host === 'zoom.us' || host.endsWith('.zoom.us') || host.endsWith('.zoomgov.com')) return 'zoom';
  if (host === 'teams.microsoft.com' || host === 'teams.live.com' || host.endsWith('.teams.microsoft.us')) return 'teams';
  if (host === 'webex.com' || host.endsWith('.webex.com')) return 'webex';
  return null;
}

function urlsIn(text: string): string[] {
  const found: string[] = [];
  for (const match of text.slice(0, MAX_SCAN).matchAll(URL_IN_TEXT)) {
    found.push(match[0].replace(/[.,;:!?]+$/, ''));
    if (found.length >= MAX_FOUND) break;
  }
  return found;
}

/** The meeting address: a CONFERENCE (or vendor) property first, else the first Meet, Zoom, Teams or Webex address in URL, LOCATION or DESCRIPTION. */
function findJoin(event: CalendarEntity): { readonly url: string; readonly provider: Provider; readonly host: string } | null {
  for (const candidate of event.conferenceUrls) {
    const url = cleanUrl(candidate);
    if (url !== undefined) return { url, provider: providerOf(hostOf(url)) ?? 'other', host: hostOf(url) };
  }
  for (const text of [event.url, event.location, event.description]) {
    for (const candidate of [text, ...urlsIn(text)]) {
      const url = cleanUrl(candidate);
      const provider = url === undefined ? null : providerOf(hostOf(url));
      if (url !== undefined && provider !== null) return { url, provider, host: hostOf(url) };
    }
  }
  return null;
}

function statusOf(event: CalendarEntity): CardStatus | null {
  if (event.method === 'CANCEL' || event.status === 'CANCELLED') return 'cancelled';
  if (event.method === 'REPLY') return null;
  if ((event.method === 'REQUEST' || event.method === 'PUBLISH' || event.method === 'UPDATE' || event.method === null) && event.sequence > 0) return 'updated';
  return event.status === 'TENTATIVE' ? 'pending' : 'confirmed';
}

function subtitleOf(method: string | null, status: CardStatus | null): string {
  if (status === 'cancelled') return 'Cancelled event';
  if (status === 'updated' && method !== 'PUBLISH') return 'Updated invitation';
  return method !== null && Object.hasOwn(SUBTITLES, method) ? (SUBTITLES[method] ?? 'Event') : 'Event';
}

const RSVP: readonly { readonly label: string; readonly response: 'accept' | 'decline' | 'tentative' }[] = [
  { label: 'Yes', response: 'accept' },
  { label: 'No', response: 'decline' },
  { label: 'Maybe', response: 'tentative' },
];

export const normalizer = defineNormalizer({
  type: 'calendar',
  accepts: (entity): entity is CalendarEntity => entity.kind === 'ical',
  normalize(event, context): Card | null {
    if (!event.start) return null;
    const method = event.method;
    const status = statusOf(event);
    const join = findJoin(event);
    const location = cleanText(event.location, 300);
    const attendees = event.attendees.map((person) => ({
      name: cleanText(person.name, 80) ?? '',
      email: person.email,
      status: PARTSTATS.includes(person.partstat) ? person.partstat : 'needs-action',
      role: ROLES.includes(person.role) ? person.role : '',
      self: person.email === context.selfEmail,
    }));
    const actions: CardAction[] = [];
    if (join) actions.push(linkAction('Join meeting', join.url, context, { type: 'join' }));
    if (method === 'REQUEST' && status !== 'cancelled') {
      for (const entry of RSVP) {
        actions.push({ label: entry.label, kind: entry.response === 'accept' ? 'primary' : 'secondary', type: 'rsvp', url: null, host: null, sameDomain: true, response: entry.response });
      }
    }
    let end: string | undefined;
    if (event.end && event.end.ms > event.start.ms) end = event.start.allDay && event.end.allDay ? previousDay(event.end.iso) : event.end.iso;
    if (end === event.start.iso) end = undefined;
    const eventUrl = cleanUrl(event.url);
    const organizerName = event.organizer ? (cleanText(event.organizer.name, 80) ?? '') : '';
    return {
      id: `calendar:${event.uid}${event.recurrenceId ? ':override' : ''}`,
      type: 'calendar',
      title: event.summary === '' ? 'Untitled event' : event.summary,
      subtitle: subtitleOf(method, status),
      status,
      dates: { start: event.start.iso, ...(end === undefined ? {} : { end }) },
      timeZone: event.start.zone,
      allDay: event.start.allDay,
      fields: [
        ...(location !== undefined && location !== join?.url ? [{ label: 'Where', kind: 'text' as const, value: location }] : []),
        ...(eventUrl !== undefined ? [{ label: 'Link', kind: 'link' as const, value: eventUrl }] : []),
      ],
      image: null,
      actions,
      source: 'ical',
      sources: ['ical'],
      confidence: { hasAllRequired: true, duplicates: 0 },
      ids: { uid: event.uid },
      sender: { domain: context.senderDomain, matchesLinks: linksMatchSender(actions) },
      data: {
        method,
        uid: event.uid,
        sequence: event.sequence,
        organizer: event.organizer ? { name: organizerName, email: event.organizer.email } : null,
        attendees: attendees.slice(0, MAX_ATTENDEES),
        attendeeCount: attendees.length,
        location: location !== undefined && location !== join?.url ? location : null,
        join,
        description: cleanParagraphs(event.description, 600, 12) ?? null,
        recurrence: event.recurrence,
        recurring: event.recurrence !== null,
      },
    };
  },
});
