/**
 * The steps and wording of unsubscribing from a mailing, from the message view (web/js/views/mail/unsubscribe.js). The
 * server reads the message's List-Unsubscribe headers (server/unsubscribe.ts) and says what the message offers:
 *   one-click  the server sends the RFC 8058 POST itself, so the phone never visits the sender;
 *   mailto     the composer opens prefilled and the person sends the message;
 *   web page   opened in the in-app browser after a confirmation that it leaves the app.
 */
import type { ComposeParams } from './links';
import { isRecord } from './cards-model';

export interface UnsubscribeOffer {
  oneClick: { host: string } | null;
  mailto: { to: string[]; cc: string[]; subject: string; body: string } | null;
  web: { url: string; host: string; secure: boolean } | null;
}

export type UnsubscribeStep = 'one-click' | 'choose' | 'email' | 'web';

/** Folders of mail the person wrote or is writing: there is nobody to unsubscribe from. */
const NO_MAIL_FOLDERS = new Set(['sent', 'draft', 'templates']);

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? (value as unknown[]).filter((entry): entry is string => typeof entry === 'string') : [];

/** What the server answered to "inspect", as a checked offer, or null when the message offers nothing. */
export function parseOffer(answer: unknown): UnsubscribeOffer | null {
  const raw = isRecord(answer) ? answer.unsubscribe : null;
  if (!isRecord(raw)) return null;
  const oneClick = isRecord(raw.oneClick) && typeof raw.oneClick.host === 'string' ? { host: raw.oneClick.host } : null;
  const mail = isRecord(raw.mailto) ? raw.mailto : null;
  const mailto = mail
    ? {
        to: strings(mail.to),
        cc: strings(mail.cc),
        subject: typeof mail.subject === 'string' ? mail.subject : '',
        body: typeof mail.body === 'string' ? mail.body : '',
      }
    : null;
  const page = isRecord(raw.web) ? raw.web : null;
  const web =
    page && typeof page.url === 'string' && typeof page.host === 'string'
      ? { url: page.url, host: page.host, secure: page.secure === true }
      : null;
  const usable = { oneClick, mailto: mailto && mailto.to.length > 0 ? mailto : null, web };
  return usable.oneClick || usable.mailto || usable.web ? usable : null;
}

/** Whether a message could be unsubscribed from at all: it has a sender who is not the reader, in a folder of received mail. */
export function canUnsubscribe(input: { senderEmail: string; ownEmail: string; folderType: string }): boolean {
  const sender = input.senderEmail.trim().toLowerCase();
  return sender !== '' && sender !== input.ownEmail.trim().toLowerCase() && !NO_MAIL_FOLDERS.has(input.folderType);
}

/** The step a person starts at; one-click comes first because nothing leaves the phone. */
export function firstStep(offer: UnsubscribeOffer): UnsubscribeStep {
  if (offer.oneClick) return 'one-click';
  return afterOneClick(offer) ?? 'choose';
}

/** Where to go when one-click did not work, or null when it was the only way. */
export function afterOneClick(offer: UnsubscribeOffer): UnsubscribeStep | null {
  if (offer.mailto && offer.web) return 'choose';
  if (offer.mailto) return 'email';
  return offer.web ? 'web' : null;
}

/** The quiet line under "Stop getting mail from X?". */
export function methodNote(offer: UnsubscribeOffer): string {
  if (offer.oneClick) return 'One tap. Nothing opens on your phone.';
  if (offer.mailto) return 'Opens a message to the sender for you to send.';
  return "Opens the sender's page after you confirm.";
}

export interface StepCopy {
  title: string;
  message: string;
  confirmLabel: string;
}

export function stepCopy(step: Exclude<UnsubscribeStep, 'choose'>, offer: UnsubscribeOffer, name: string): StepCopy {
  if (step === 'one-click') {
    return {
      title: `Unsubscribe from ${name}?`,
      message: `Astral Mail sends the unsubscribe request to ${offer.oneClick?.host ?? 'the sender'} for you. Your phone never visits the sender, and the request carries nothing about you except what the message already contains.`,
      confirmLabel: 'Unsubscribe',
    };
  }
  if (step === 'email') {
    return {
      title: 'Unsubscribe by email',
      message: `This opens a new message to ${(offer.mailto?.to ?? []).join(', ')} asking to be taken off the list. You send it yourself.`,
      confirmLabel: 'Open message',
    };
  }
  const web = offer.web;
  return {
    title: "Open the sender's page?",
    message: `This leaves Astral Mail and opens ${web?.host ?? 'the page'} in the in-app browser. The sender will see your visit.${web?.secure === false ? ' The page is not encrypted.' : ''}`,
    confirmLabel: 'Open page',
  };
}

export const chooseMessage = (host: string): string =>
  `${host} gives two ways to unsubscribe. Sending an email does not open the sender's website; the page opens in the browser and the sender sees your visit.`;

/** The composer's parameters for an unsubscribe mailto. */
export function composeParamsFor(mailto: NonNullable<UnsubscribeOffer['mailto']>): ComposeParams {
  const params: ComposeParams = { mode: 'new', to: mailto.to.join(',') };
  if (mailto.cc.length > 0) params.cc = mailto.cc.join(',');
  if (mailto.subject !== '') params.subject = mailto.subject;
  if (mailto.body !== '') params.body = mailto.body;
  return params;
}
