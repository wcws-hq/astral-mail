/** What the contact and group screens show: which sections exist, their rows, and what the Call, Message and Email buttons do. */
import { addressLines, safeHref, typeLabel, type ParsedCard } from '../card-form';
import { formatAddress, type Typed } from '../cards';
import { listRecipients, type ListForm, type ListMember } from '../lists';
import { mapsHref, smsHref, telHref } from '../phone';

/** Types that say nothing a person would want to read next to a number. */
const PLAIN_TYPES: Record<string, true> = { pref: true, voice: true, internet: true, 'x-inet': true, text: true };

/** "Mobile", "Work" and so on for a stored type such as "cell" or "work,pref"; the fallback when there is none. */
export function labelFor(type: string, fallback: string): string {
  const tokens = type.split(/[,;\s]+/).filter(Boolean);
  const chosen = tokens.find((token) => !Object.hasOwn(PLAIN_TYPES, token)) ?? tokens[0] ?? '';
  return typeLabel(chosen) || fallback;
}

export interface ValueRow {
  key: string;
  label: string;
  value: string;
  /** The link the row opens; '' for text that must not be a link. */
  href: string;
}

export interface AddressRow {
  key: string;
  label: string;
  lines: string[];
  href: string;
}

export interface CardDetail {
  name: string;
  /** Organisation and job title, one per line. */
  heroLines: string[];
  phones: ValueRow[];
  emails: ValueRow[];
  addresses: AddressRow[];
  urls: ValueRow[];
  /** A long date such as "December 10, 1815", or ''. */
  birthday: string;
  notes: string;
  categories: string[];
}

function rows(list: Typed[], kind: string, fallback: string, href: (value: string) => string): ValueRow[] {
  return list.map((entry, index) => ({
    key: `${kind}-${index}`,
    label: labelFor(entry.type, fallback),
    value: entry.value,
    href: href(entry.value),
  }));
}

/** A YYYY-MM-DD civil date as words. It is read as UTC so the day never shifts with the time zone. */
export function formatBirthday(birthday: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birthday);
  if (!match) return '';
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}

/** The sections of a contact. An empty section stays empty, so the screen can leave it out. */
export function cardDetail(card: ParsedCard): CardDetail {
  return {
    name: card.name,
    heroLines: [card.org, card.title].filter((line) => line !== ''),
    phones: rows(card.phones, 'phone', 'Phone', telHref),
    emails: rows(card.emails, 'email', 'Email', (value) => value),
    addresses: card.addresses
      .map((address, index) => ({
        key: `address-${index}`,
        label: labelFor(address.type, 'Address'),
        lines: addressLines(address),
        href: mapsHref(address),
      }))
      .filter((address) => address.lines.length > 0),
    urls: rows(card.urls, 'url', 'Web', safeHref),
    birthday: formatBirthday(card.birthday),
    notes: card.notes
      .map((note) => note.trim())
      .filter(Boolean)
      .join('\n\n'),
    categories: card.categories,
  };
}

export type ActionKind = 'call' | 'message' | 'email';

export interface ActionOption {
  key: string;
  /** "Mobile" or "Work". */
  label: string;
  /** The number or the address as written. */
  value: string;
  /** What opens: a tel: or sms: link, or the "Name <address>" for the composer. */
  target: string;
}

export interface ActionPlan {
  kind: ActionKind;
  label: string;
  enabled: boolean;
  options: ActionOption[];
  /** More than one choice: the person is asked which, otherwise the action runs at once. */
  choose: boolean;
}

function plan(kind: ActionKind, label: string, options: ActionOption[]): ActionPlan {
  return { kind, label, enabled: options.length > 0, options, choose: options.length > 1 };
}

/**
 * The three buttons under the name. Call and Message use the numbers (Message prefers mobile numbers when there are
 * some, since only they receive texts); Email uses the addresses. A button without anything to use is disabled.
 */
export function actionPlans(card: ParsedCard): ActionPlan[] {
  const numbers = card.phones
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry }) => telHref(entry.value) !== '');
  const call = numbers.map(({ entry, index }) => ({
    key: `phone-${index}`,
    label: labelFor(entry.type, 'Phone'),
    value: entry.value,
    target: telHref(entry.value),
  }));
  const mobiles = numbers.filter(({ entry }) => entry.type.split(/[,;\s]+/).includes('cell'));
  const texts = (mobiles.length > 0 ? mobiles : numbers)
    .filter(({ entry }) => smsHref(entry.value) !== '')
    .map(({ entry, index }) => ({
      key: `phone-${index}`,
      label: labelFor(entry.type, 'Phone'),
      value: entry.value,
      target: smsHref(entry.value),
    }));
  const email = card.emails.map((entry, index) => ({
    key: `email-${index}`,
    label: labelFor(entry.type, 'Email'),
    value: entry.value,
    target: formatAddress(card.name, entry.value),
  }));
  return [plan('call', 'Call', call), plan('message', 'Message', texts), plan('email', 'Email', email)];
}

export interface MemberRow {
  key: string;
  name: string;
  email: string;
  /** The member is a card of this address book that can be opened. */
  openable: boolean;
  id: string;
}

export interface GroupDetail {
  name: string;
  description: string;
  members: MemberRow[];
  countLabel: string;
  /** "Name <address>" for every member that has an address, for Email everyone. */
  recipients: string[];
}

function memberRow(member: ListMember, index: number, openable: boolean): MemberRow {
  return {
    key: `${member.id || member.email}-${index}`,
    name: member.name || member.email,
    email: member.email,
    openable: openable && member.id !== '',
    id: member.id,
  };
}

/** The group screen's content. `openable` is false for a directory group, whose member ids are not cards of the book. */
export function groupDetail(name: string, description: string, members: ListMember[], openable: boolean): GroupDetail {
  return {
    name,
    description,
    members: members.map((member, index) => memberRow(member, index, openable)),
    countLabel: members.length === 1 ? '1 member' : `${members.length} members`,
    recipients: listRecipients(members),
  };
}

export function listDetail(list: ListForm): GroupDetail {
  return groupDetail(list.name, list.description, list.members, true);
}
