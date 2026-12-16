/** What the reader's header says: who sent the message, who got it, its labels and tags, its date. Pure. */
import { relativeAge } from '../format';
import { addressLabel, type Address, type Label } from '../messages';
import type { HeaderAddresses } from '../parts';

const NO_SENDER: Address = { name: '', email: '' };
const SHOWN_RECIPIENTS = 3;
/** The priority level below which SOGo calls a message high priority (1 highest, 3 normal, 5 lowest). */
const NORMAL_PRIORITY = 3;
export const SOURCE_PREVIEW_LIMIT = 100_000;

export const senderOf = (addresses: HeaderAddresses): Address => addresses.from[0] ?? NO_SENDER;

export const senderName = (sender: Address): string => addressLabel(sender) || 'Unknown sender';

/** "me" for the reader's own address, else the name, else the address. */
export const recipientName = (address: Address, ownEmail: string): string =>
  ownEmail !== '' && address.email.toLowerCase() === ownEmail.toLowerCase() ? 'me' : addressLabel(address);

/** "to me, Dana Reyes and 2 more", or "to undisclosed recipients" when the message lists nobody. */
export function recipientSummary(to: readonly Address[], ownEmail: string): string {
  if (to.length === 0) return 'to undisclosed recipients';
  const names = to.slice(0, SHOWN_RECIPIENTS).map((address) => recipientName(address, ownEmail));
  const more = to.length - names.length;
  const listed =
    more > 0
      ? names.join(', ')
      : names.length > 1
        ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
        : (names[0] ?? '');
  return `to ${listed}${more > 0 ? ` and ${more} more` : ''}`;
}

export interface RecipientLine {
  label: 'To' | 'Cc' | 'Bcc' | 'Reply-to';
  people: Address[];
}

/** The recipient lines shown when the details are open; lines with nobody in them are left out. */
export function recipientLines(addresses: HeaderAddresses): RecipientLine[] {
  const lines: RecipientLine[] = [
    { label: 'To', people: addresses.to },
    { label: 'Cc', people: addresses.cc },
    { label: 'Bcc', people: addresses.bcc },
    { label: 'Reply-to', people: addresses.replyTo },
  ];
  return lines.filter((line) => line.people.length > 0);
}

/** One person as "Name <address>", or whichever of the two there is. */
export function personText(address: Address): string {
  return address.name && address.email && address.name !== address.email
    ? `${address.name} <${address.email}>`
    : addressLabel(address);
}

/** The labels of a message: the definitions whose id is among the message's flags, in definition order. */
export function messageLabels(flags: readonly string[], definitions: readonly Label[]): Label[] {
  const set = new Set(flags);
  return definitions.filter((label) => set.has(label.id));
}

export interface ReaderTag {
  id: 'attachments' | 'priority' | 'draft';
  text: string;
}

export const attachmentCountText = (count: number): string => `${count} ${count === 1 ? 'attachment' : 'attachments'}`;

/** The small tags under the subject. */
export function readerTags(input: {
  attachmentCount: number;
  priorityLevel: number | undefined;
  isDraft: boolean;
}): ReaderTag[] {
  const tags: ReaderTag[] = [];
  if (input.attachmentCount > 0) tags.push({ id: 'attachments', text: attachmentCountText(input.attachmentCount) });
  if (input.priorityLevel !== undefined && input.priorityLevel < NORMAL_PRIORITY)
    tags.push({ id: 'priority', text: 'High priority' });
  if (input.isDraft) tags.push({ id: 'draft', text: 'Draft' });
  return tags;
}

export const subjectOf = (view: Record<string, unknown>): string => {
  const subject = typeof view.subject === 'string' ? view.subject.trim() : '';
  return subject === '' ? '(no subject)' : subject;
};

/** "Monday, November 9, 2026 3:14 PM (2 days ago)": SOGo's date text and, when it can be read, how long ago it was. */
export function dateText(view: Record<string, unknown>, now: number = Date.now()): string {
  const date = typeof view.date === 'string' ? view.date : '';
  const age = date === '' ? '' : relativeAge(Date.parse(date), now);
  return age === '' ? date : `${date} (${age})`;
}

/** The start of a message source for the source sheet, and whether it was cut. */
export function sourcePreview(
  source: string,
  limit: number = SOURCE_PREVIEW_LIMIT,
): { text: string; truncated: boolean } {
  return source.length > limit ? { text: source.slice(0, limit), truncated: true } : { text: source, truncated: false };
}
