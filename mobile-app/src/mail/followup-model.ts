/**
 * Pure logic for follow-up reminders ("Remind me if no reply"): the days the composer offers, when a follow-up is due,
 * how a reply is recognised, how the sent copy is found among the newest Sent messages, and the wording. DOM-free.
 * The reply rules are the server's (server/mailbox-jobs-model.ts matchReply), repeated here because this runs in the
 * browser when the server cannot look for replies itself; keep the two the same.
 */
import { parseAddress, splitAddressList } from './messages';
import { normalizeMessageId } from './source-headers';

export interface ReplyCandidate {
  messageId?: string;
  inReplyTo?: string;
  references?: string[];
  from?: string[];
  subject: string;
  receivedAt: number;
}

export interface TrackedMessage {
  messageId?: string;
  recipients: string[];
  subject: string;
  sentAt: number;
}

export type ReplyClassification = { kind: 'none' } | { kind: 'thread' } | { kind: 'possible'; from: string };

export interface SentCandidate {
  uid: number;
  subject: string;
  to?: string[];
  cc?: string[];
  messageId?: string;
}

export interface NoReplyJob {
  possibleReplyFrom?: string;
  subject?: string;
  days?: number;
  to?: string[];
}

export const DAY_MS = 86_400_000;
/** "Off" first, then the days offered. The composer default is Off. */
export const FOLLOW_UP_CHOICES = [0, 1, 2, 3, 5, 7];
/** A reply may arrive a little before the sent time on the other side's clock. */
export const CLOCK_SKEW_MS = 5 * 60_000;
/** Recipients a follow-up keeps, matching the server. */
const MAX_RECIPIENTS = 10;
const MAX_SUBJECT = 200;
const SHOWN_NAMES = 2;
const SUBJECT_PREFIX = /^\s*(?:re|fwd?|aw|sv|antw|wg|tr|rv|enc|vs)(?:\[\d+\])?\s*:\s*/i;

export const NUDGE_TEXT =
  'Hello, I wanted to follow up on my message below. Could you let me know where things stand? Thank you.';

export const followUpLabel = (days: number): string => (days === 0 ? 'Off' : `${days} ${days === 1 ? 'day' : 'days'}`);

export const followUpHint = (days: number): string =>
  days === 0
    ? 'Nothing is tracked. Choose a number of days to be reminded when nobody replies.'
    : `If nobody has replied after ${days === 1 ? 'a day' : `${days} days`}, it is listed in Reminders. A message you schedule is not tracked.`;

/** When a follow-up fires: the send time plus whole days. */
export const followUpDueAt = (sentAt: number, days: number): number => sentAt + days * DAY_MS;

/** A choice value from the composer's select as a number of days, 0 for anything that is not offered. */
export function parseFollowUpDays(value: unknown): number {
  const days = Number(value);
  return FOLLOW_UP_CHOICES.includes(days) ? days : 0;
}

/** Plain, lower-cased, repeat-free addresses of the people a message goes to (To, Cc and Bcc entries such as "Dana <d@x.test>"). */
export function trackedRecipients(lists: string[][]): string[] {
  const seen = new Set<string>();
  for (const entry of lists.flat()) {
    for (const part of splitAddressList(entry)) {
      const { email } = parseAddress(part);
      if (email !== '') seen.add(email.toLowerCase());
    }
  }
  return [...seen].slice(0, MAX_RECIPIENTS);
}

/** A subject without reply and forward prefixes, whitespace collapsed and lower-cased. */
export function normalizeSubject(subject: unknown): string {
  let text = String(subject ?? '');
  for (let guard = 0; guard < 10 && SUBJECT_PREFIX.test(text); guard += 1) text = text.replace(SUBJECT_PREFIX, '');
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

const sameId = (left: unknown, right: unknown): boolean => {
  const a = normalizeMessageId(left).toLowerCase();
  return a !== '' && a === normalizeMessageId(right).toLowerCase();
};

/**
 * Whether `candidate` answers `tracked`. candidate: {messageId, inReplyTo, references[], from[], subject, receivedAt}.
 * tracked: {messageId?, recipients[], subject, sentAt}. Returns 'thread' (In-Reply-To or References name the message),
 * 'sender' (a recipient wrote with the same subject) or null. Mail from before the message was sent never matches.
 */
export function matchReply(candidate: ReplyCandidate, tracked: TrackedMessage): 'thread' | 'sender' | null {
  if (!Number.isFinite(candidate.receivedAt) || candidate.receivedAt < tracked.sentAt - CLOCK_SKEW_MS) return null;
  if (tracked.messageId) {
    if (sameId(candidate.messageId, tracked.messageId)) return null;
    if (
      sameId(candidate.inReplyTo, tracked.messageId) ||
      (candidate.references ?? []).some((id) => sameId(id, tracked.messageId))
    )
      return 'thread';
  }
  const subject = normalizeSubject(tracked.subject);
  if (subject === '' || normalizeSubject(candidate.subject) !== subject) return null;
  const recipients = new Set(tracked.recipients.map((address) => address.trim().toLowerCase()));
  return (candidate.from ?? []).some((address) => recipients.has(address.trim().toLowerCase())) ? 'sender' : null;
}

/**
 * What a look at the mailbox found (the server's classifyReplies): {kind: 'thread'} when a message answers the sent one
 * through In-Reply-To or References, {kind: 'possible', from} when only a message from a recipient with the same subject
 * was found (a From header is not authenticated, so that never cancels a follow-up), or {kind: 'none'}.
 */
export function classifyReplies(candidates: ReplyCandidate[], tracked: TrackedMessage): ReplyClassification {
  let possible: ReplyClassification = { kind: 'none' };
  const recipients = new Set(tracked.recipients.map((address) => address.trim().toLowerCase()));
  for (const candidate of candidates) {
    const match = matchReply(candidate, tracked);
    if (match === 'thread') return { kind: 'thread' };
    if (match === 'sender' && possible.kind === 'none') {
      const from = (candidate.from ?? [])
        .map((address) => address.trim().toLowerCase())
        .find((address) => recipients.has(address));
      if (from !== undefined) possible = { kind: 'possible', from };
    }
  }
  return possible;
}

/**
 * Picks the sent copy of a message among the newest Sent messages (SOGo's send answer does not name it). A candidate is
 * {uid, subject, to[], cc[], messageId}. It must have the same subject; among those the newest that went to one of the
 * recipients wins, and when only Bcc recipients are known a single same-subject message is accepted.
 */
export function pickSentCopy<T extends SentCandidate>(
  candidates: T[],
  tracked: { subject: string; recipients: string[] },
): T | null {
  const subject = String(tracked.subject).trim().toLowerCase();
  const same = [...candidates]
    .filter((entry) => String(entry.subject).trim().toLowerCase() === subject)
    .sort((a, b) => b.uid - a.uid);
  const recipients = new Set(tracked.recipients);
  const addressed = same.find((entry) =>
    [...(entry.to ?? []), ...(entry.cc ?? [])].some((address) => recipients.has(address)),
  );
  if (addressed) return addressed;
  return same.length === 1 ? (same[0] ?? null) : null;
}

/**
 * The follow-up as the server and the settings store keep it (see server/mailbox-jobs.ts followUpBody): subject cut to
 * MAX_SUBJECT, recipients limited. Never a body.
 */
export function followUpRequest({
  sentAt,
  days,
  subject,
  recipients,
  messageId,
  sent,
}: {
  sentAt: number;
  days: number;
  subject?: unknown;
  recipients: string[];
  messageId?: string;
  sent?: { path: string; uid: number };
}) {
  return {
    kind: 'followup' as const,
    sentAt: new Date(sentAt).toISOString(),
    days,
    subject: String(subject ?? '')
      .trim()
      .slice(0, MAX_SUBJECT),
    to: recipients.slice(0, MAX_RECIPIENTS),
    ...(messageId ? { messageId } : {}),
    ...(sent ? { sent: { path: sent.path, uid: sent.uid } } : {}),
  };
}

/** "bob@x.test", "bob@x.test and carol@x.test", "bob@x.test, carol@x.test and 2 others". */
export function recipientsLabel(addresses: string[]): string {
  const shown = addresses.slice(0, SHOWN_NAMES);
  const extra = addresses.length - shown.length;
  if (extra > 0) return `${shown.join(', ')} and ${extra} ${extra === 1 ? 'other' : 'others'}`;
  return shown.join(' and ');
}

/**
 * "No reply from bob@x.test to Contract draft after 3 days", or, when only a message that looks like a reply was found,
 * "A reply that looks like it came from bob@x.test arrived (to "Contract draft")".
 */
export function noReplyText(job: NoReplyJob): string {
  if (job.possibleReplyFrom)
    return `A reply that looks like it came from ${job.possibleReplyFrom} arrived${job.subject ? ` (to "${job.subject}")` : ''}`;
  const days = job.days === 1 ? '1 day' : `${job.days} days`;
  return `No reply from ${recipientsLabel(job.to ?? []) || 'the recipients'} to ${job.subject ? `"${job.subject}"` : 'your message'} after ${days}`;
}

/** The nudge as the first lines of a reply draft, in plain text or HTML, followed by what SOGo already put there. */
export function prependNudge(text: string, isHtml: boolean): string {
  return isHtml ? `<p>${NUDGE_TEXT}</p><p><br></p>${text}` : `${NUDGE_TEXT}\n\n${text}`;
}
