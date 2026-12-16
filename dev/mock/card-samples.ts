/**
 * Sample messages for the email cards (dev only): the real-shaped sources in test/fixtures/email-cards, with their dates moved
 * so invitations are always upcoming. They are served as the message source (viewsource and export), so the card route reads
 * exactly what a mail server would hand it. The mock's /view answer carries the same invitation the way SOGo renders it
 * (UIxMailPartICalViewer), so Yes, No and Maybe go through the same iMIP actions as a real invitation.
 */
import { loadFixture } from '../../test/fixtures/email-cards/load.ts';
import type { MockMessage } from './mail-data.ts';

type Person = { name: string; email: string };
type Sample = Omit<MockMessage, 'uid' | 'attachments' | 'flags' | 'cc' | 'size'>;

const HOUR = 3_600_000;
const person = (name: string, email: string): Person => ({ name, email });
const SOPHIE = person('Sophie Moore', 'sophie@copperfield.example');

interface Entry {
  readonly fixture: string;
  readonly subject: string;
  readonly from: Person;
  readonly hoursAgo: number;
  readonly text: string;
  readonly invite?: MockMessage['invite'];
}

const ENTRIES: readonly Entry[] = [
  { fixture: 'order-jsonld.eml', subject: 'Your Northwind order 114-2847561 is confirmed', from: person('Northwind Store', 'orders@northwind.example'), hoursAgo: 1, text: 'Thanks for your order, Demo. Order 114-2847561 totals EUR 289.97.' },
  { fixture: 'order-microdata.eml', subject: 'Receipt for order A-90417 from Fjord Outfitters', from: person('Fjord Outfitters', 'receipts@fjord-outfitters.example'), hoursAgo: 3, text: 'Your order has arrived. Thank you for shopping with us.' },
  { fixture: 'order-both-formats.eml', subject: 'Order confirmation BB-5521 (markup in both formats)', from: person('Brightside Books', 'hello@brightside-books.example'), hoursAgo: 4, text: 'Thanks for your order.' },
  { fixture: 'parcel-jsonld.eml', subject: 'Your Northwind order is on its way', from: person('Northwind Store', 'shipping@northwind.example'), hoursAgo: 2, text: 'Your parcel has shipped.' },
  { fixture: 'invite-request.eml', subject: 'Invitation: Design review @ 15:00 (Europe/Berlin)', from: SOPHIE, hoursAgo: 5, text: 'Sophie Moore has invited you to Design review.', invite: { summary: 'Design review', start: '15:00 to 16:00 (Europe/Berlin)', location: 'Studio B, Kastanienallee 12, Berlin', organizer: 'Sophie Moore', organizerEmail: SOPHIE.email, status: 'needs-action', method: 'REQUEST' } },
  { fixture: 'invite-cancel.eml', subject: 'Cancelled: Design review @ 15:00 (Europe/Berlin)', from: SOPHIE, hoursAgo: 6, text: 'This event has been cancelled.', invite: { summary: 'Design review', start: '15:00 to 16:00 (Europe/Berlin)', location: 'Studio B, Kastanienallee 12, Berlin', organizer: 'Sophie Moore', organizerEmail: SOPHIE.email, status: 'accepted', method: 'CANCEL' } },
  { fixture: 'invite-update.eml', subject: 'Updated invitation: Quarterly planning @ 15:00 (Europe/Berlin)', from: SOPHIE, hoursAgo: 7, text: 'Quarterly planning has changed. Please check the new time.', invite: { summary: 'Quarterly planning', start: '15:00 to 16:00 (Europe/Berlin)', location: 'Studio B, Kastanienallee 12, Berlin', organizer: 'Sophie Moore', organizerEmail: SOPHIE.email, status: 'needs-action', method: 'REQUEST' } },
  { fixture: 'invite-reply.eml', subject: 'Accepted: Design review @ 15:00 (Europe/Berlin)', from: person('Noah Williams', 'noah@atlascreative.example'), hoursAgo: 8, text: 'Noah Williams accepted this invitation.', invite: { summary: 'Design review', start: '15:00 to 16:00 (Europe/Berlin)', location: 'Studio B, Kastanienallee 12, Berlin', organizer: 'Sophie Moore', organizerEmail: SOPHIE.email, status: 'accepted', method: 'REPLY' } },
  { fixture: 'invite-weekly.eml', subject: 'Invitation: Weekly sync @ 10:00 (Europe/London)', from: person('Noah Williams', 'noah@atlascreative.example'), hoursAgo: 9, text: 'Noah Williams has invited you to a weekly sync.', invite: { summary: 'Weekly sync', start: 'Mondays, Wednesdays and Fridays 10:00 to 10:30 (Europe/London)', location: 'Google Meet', organizer: 'Noah Williams', organizerEmail: 'noah@atlascreative.example', status: 'needs-action', method: 'REQUEST' } },
  { fixture: 'multi-cards.eml', subject: 'Your trip to Lisbon: order and meetings', from: person('Atlas Travel', 'trips@atlas-travel.example'), hoursAgo: 10, text: 'Your trip is booked. Meetings are attached.', invite: { summary: 'Airport transfer briefing', start: 'in nine days, 09:00 UTC', location: '', organizer: 'Atlas Travel', organizerEmail: 'trips@atlas-travel.example', status: 'needs-action', method: 'REQUEST' } },
  { fixture: 'broken-markup.eml', subject: 'Your order (the markup is broken)', from: person('Sloppy Shop', 'noreply@sloppy-shop.example'), hoursAgo: 11, text: 'Thanks for ordering.' },
  { fixture: 'invite-past.eml', subject: 'Invitation: Kickoff workshop', from: SOPHIE, hoursAgo: 12, text: 'Sophie Moore has invited you to Kickoff workshop.', invite: { summary: 'Kickoff workshop', start: 'Monday, March 10, 2025, 9:00 AM to 10:00 AM (UTC)', location: '', organizer: 'Sophie Moore', organizerEmail: SOPHIE.email, status: 'needs-action', method: 'REQUEST' } },
  { fixture: 'invite-allday-utc.eml', subject: 'Company offsite (all day) and standup (UTC)', from: person('Team Calendar', 'calendar@atlascreative.example'), hoursAgo: 13, text: 'Calendar entries from the team.' },
  { fixture: 'invite-outlook-base64.eml', subject: 'Einladung: Prüfung Q3 Budget', from: person('Jürgen Müller', 'j.mueller@contoso.example'), hoursAgo: 14, text: 'Jürgen Müller hat Sie zu einer Besprechung eingeladen.', invite: { summary: 'Prüfung Q3 Budget', start: 'Tuesday, July 20, 2027, 10:00 AM to 11:30 AM (CEST)', location: 'Microsoft Teams Meeting', organizer: 'Jürgen Müller', organizerEmail: 'j.mueller@contoso.example', status: 'needs-action', method: 'REQUEST' } },
];

/** The card samples, dated relative to `now`; `me` is the demo user (the recipient). */
export function cardSamples(now: number, me: readonly Person[]): Sample[] {
  return ENTRIES.map((entry) => ({
    folder: 'INBOX',
    subject: entry.subject,
    from: entry.from,
    to: [...me],
    date: new Date(now - entry.hoursAgo * HOUR),
    text: entry.text,
    source: loadFixture(entry.fixture, now),
    ...(entry.invite ? { invite: entry.invite } : {}),
  }));
}
