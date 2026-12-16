/**
 * Pure logic for reminders kept by the server: snoozed messages that come back, and follow-ups that fire when nobody
 * replied. No I/O and no clock: everything is given in and returned, so the rules can be tested on their own.
 */

const SECOND_MS = 1_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export type JobKind = 'snooze' | 'followup';
/**
 * waiting: not done yet (it may be due). working: being handled right now. returned: a snoozed message is back in its
 * folder (kept briefly so the open app can say so). due: a follow-up whose time passed without a reply. attention:
 * something failed for good and the person has to look.
 */
export type JobStatus = 'waiting' | 'working' | 'returned' | 'due' | 'attention';

/** How far ahead a reminder may be set. */
export const MAX_HORIZON_MS = 366 * DAY_MS;
/** Follow-up days the composer can offer: at least a day, at most a month. */
const MIN_FOLLOW_UP_DAYS = 1;
const MAX_FOLLOW_UP_DAYS = 30;
/** Waits before each new try after a failure, so a job is tried once and then at most this many more times. */
export const RETRY_DELAYS_MS: readonly number[] = [30 * SECOND_MS, MINUTE_MS, 2 * MINUTE_MS, 5 * MINUTE_MS, 15 * MINUTE_MS, 30 * MINUTE_MS, HOUR_MS, 2 * HOUR_MS];
/** How long finished jobs stay listed, by status. */
export const RETENTION_MS: Readonly<Record<'returned' | 'due' | 'attention', number>> = { returned: DAY_MS, due: 30 * DAY_MS, attention: 7 * DAY_MS };
/** A reply may arrive a little before the sent time on the recipient's clock; this much slack is allowed. */
export const CLOCK_SKEW_MS = 5 * MINUTE_MS;

/** When a follow-up fires: the send time plus whole days. */
export function followUpDueAt(sentAt: number, days: number): number {
  return sentAt + days * DAY_MS;
}

/** True for a number of days the composer may ask for. */
export function isFollowUpDays(days: number): boolean {
  return Number.isInteger(days) && days >= MIN_FOLLOW_UP_DAYS && days <= MAX_FOLLOW_UP_DAYS;
}

// ---- message ids and headers -----------------------------------------------------------------------------------

/** "<id@host>" for any spelling of a Message-ID (with or without brackets, any case, stray spaces); undefined when empty. */
export function normalizeMessageId(value: string | undefined): string | undefined {
  const trimmed = (value ?? '').trim().replace(/^<+|>+$/g, '').trim();
  if (trimmed === '' || /\s/.test(trimmed)) return undefined;
  return `<${trimmed.toLowerCase()}>`;
}

/** Every Message-ID in a References or In-Reply-To header value, normalised. */
export function parseMessageIds(value: string | undefined): string[] {
  const found: string[] = [];
  for (const match of (value ?? '').matchAll(/<([^<>\s]+)>/g)) {
    const id = normalizeMessageId(match[1]);
    if (id !== undefined) found.push(id);
  }
  return found;
}

/** Header fields of a header block (folded lines joined), keyed by lower-case name; the first occurrence wins. */
export function parseHeaderBlock(block: string): Map<string, string> {
  const headers = new Map<string, string>();
  const unfolded = block.replace(/\r?\n[ \t]+/g, ' ');
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (!headers.has(name)) headers.set(name, line.slice(colon + 1).trim());
  }
  return headers;
}

// eslint-disable-next-line security/detect-unsafe-regex -- a short fixed prefix list on a bounded subject; no nested repetition of the same characters
const SUBJECT_PREFIX = /^\s*(?:re|fwd?|aw|sv|antw|wg|tr|rv|enc|vs)(?:\[\d+\])?\s*:\s*/i;

/** A subject without reply and forward prefixes, whitespace collapsed and lower-cased, so "RE: Re: Plan" equals "plan". */
export function normalizeSubject(subject: string): string {
  let text = subject;
  for (let guard = 0; guard < 10 && SUBJECT_PREFIX.test(text); guard += 1) text = text.replace(SUBJECT_PREFIX, '');
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

// ---- reply matching ---------------------------------------------------------------------------------------------

export interface ReplyCandidate {
  readonly messageId?: string | undefined;
  readonly inReplyTo?: string | undefined;
  readonly references: readonly string[];
  /** Plain addresses of the From header. */
  readonly from: readonly string[];
  readonly subject: string;
  /** When the message arrived (epoch ms). */
  readonly receivedAt: number;
}

export interface TrackedMessage {
  /** Unknown when the sent copy could not be found; matching then relies on sender and subject. */
  readonly messageId?: string | undefined;
  /** Plain addresses the message went to. */
  readonly recipients: readonly string[];
  readonly subject: string;
  readonly sentAt: number;
}

/** `thread`: it answers the message through In-Reply-To or References. `sender`: it comes from a recipient with the same subject. */
export type ReplyMatch = 'thread' | 'sender';

/**
 * Whether `candidate` is a reply to `tracked`. A message that arrived before the tracked one was sent is never a reply,
 * and the tracked message itself (for example a copy to the sender) is not its own reply.
 */
export function matchReply(candidate: ReplyCandidate, tracked: TrackedMessage): ReplyMatch | undefined {
  if (candidate.receivedAt < tracked.sentAt - CLOCK_SKEW_MS) return undefined;
  const own = normalizeMessageId(tracked.messageId);
  if (own !== undefined) {
    if (normalizeMessageId(candidate.messageId) === own) return undefined;
    if (normalizeMessageId(candidate.inReplyTo) === own || candidate.references.some((id) => normalizeMessageId(id) === own)) return 'thread';
  }
  const subject = normalizeSubject(tracked.subject);
  if (subject === '' || normalizeSubject(candidate.subject) !== subject) return undefined;
  const recipients = new Set(tracked.recipients.map((address) => address.trim().toLowerCase()));
  return candidate.from.some((address) => recipients.has(address.trim().toLowerCase())) ? 'sender' : undefined;
}

/**
 * What a look at the mailbox found. `thread`: a message answers the sent one through In-Reply-To or References, so the
 * follow-up is cancelled. `possible`: only a message that merely looks like a reply was found (a recipient's address and the
 * same subject). The From header of a message is not authenticated, so anyone can forge one, and such a message never
 * cancels a follow-up on its own: the person is told and decides. `from` is the address that matched.
 */
export type ReplyFinding = { readonly kind: 'none' } | { readonly kind: 'thread' } | { readonly kind: 'possible'; readonly from: string };

export function classifyReplies(candidates: readonly ReplyCandidate[], tracked: TrackedMessage): ReplyFinding {
  let possible: ReplyFinding = { kind: 'none' };
  const recipients = new Set(tracked.recipients.map((address) => address.trim().toLowerCase()));
  for (const candidate of candidates) {
    const match = matchReply(candidate, tracked);
    if (match === 'thread') return { kind: 'thread' };
    if (match === 'sender' && possible.kind === 'none') {
      const from = candidate.from.map((address) => address.trim().toLowerCase()).find((address) => recipients.has(address));
      if (from !== undefined) possible = { kind: 'possible', from };
    }
  }
  return possible;
}

/**
 * Up to `limit` of `jobs` (oldest first, as given), taken one person at a time in turn, so one person with many due jobs
 * cannot use up a whole pass while others wait. Each person's own jobs keep their order.
 */
export function fairShare<T extends { readonly owner: string }>(jobs: readonly T[], limit: number): T[] {
  const queues = new Map<string, T[]>();
  for (const job of jobs) {
    const queue = queues.get(job.owner);
    if (queue) queue.push(job);
    else queues.set(job.owner, [job]);
  }
  const turns = [...queues.values()];
  const chosen: T[] = [];
  for (let round = 0; chosen.length < limit; round += 1) {
    let any = false;
    for (const queue of turns) {
      const job = queue[round];
      if (job === undefined) continue;
      any = true;
      chosen.push(job);
      if (chosen.length === limit) break;
    }
    if (!any) break;
  }
  return chosen;
}

// ---- state machine ----------------------------------------------------------------------------------------------

/** What happened when the server tried to finish a job. */
export type Outcome =
  | { readonly kind: 'moved' }
  | { readonly kind: 'missing' }
  | { readonly kind: 'replied' }
  /** Only a message that looks like a reply (see ReplyFinding): the follow-up is listed with that note, never cancelled. */
  | { readonly kind: 'possible_reply'; readonly from: string }
  | { readonly kind: 'no_reply' }
  /** Nothing was changed and the cause may pass (connection, server busy). */
  | { readonly kind: 'failed' }
  /** The Snoozed folder does not exist (any more). Retrying cannot help. */
  | { readonly kind: 'no_folder' }
  /** The mail server refused the app password. The job waits until the app password works again. */
  | { readonly kind: 'auth' }
  /** The shared login limits are spent: wait instead of logging in. */
  | { readonly kind: 'throttled'; readonly retryAfterMs: number };

export type Plan =
  | { readonly do: 'returned' }
  | { readonly do: 'remove' }
  | { readonly do: 'due'; readonly possibleReplyFrom?: string }
  | { readonly do: 'retry'; readonly notBefore: number }
  | { readonly do: 'hold'; readonly notBefore?: number }
  | { readonly do: 'attention'; readonly error: string };

export const NO_FOLDER_TEXT = 'The Snoozed folder no longer exists, so the message could not be brought back. Look for it in the folder it was moved to, or create the folder again and choose Try again.';
export const GAVE_UP_TEXT = 'The mail server could not be reached after several tries. Choose Try again to start over.';

/**
 * The next step for a job after an attempt. A snooze that finds its message gone is simply finished (someone moved it
 * by hand). Failures that changed nothing are retried with growing waits, RETRY_DELAYS_MS.length times at most.
 * `attempts` is the number of failed tries so far, before this one.
 */
export function planAfter(kind: JobKind, outcome: Outcome, attempts: number, now: number): Plan {
  switch (outcome.kind) {
    case 'moved':
      return { do: 'returned' };
    case 'missing':
    case 'replied':
      return { do: 'remove' };
    case 'no_reply':
      return kind === 'followup' ? { do: 'due' } : { do: 'remove' };
    case 'possible_reply':
      return kind === 'followup' ? { do: 'due', possibleReplyFrom: outcome.from } : { do: 'remove' };
    case 'no_folder':
      return { do: 'attention', error: NO_FOLDER_TEXT };
    case 'auth':
      return { do: 'hold' };
    case 'throttled':
      return { do: 'hold', notBefore: now + Math.max(retryDelay(0) ?? SECOND_MS, outcome.retryAfterMs) };
    case 'failed': {
      const delay = retryDelay(attempts);
      return delay === undefined ? { do: 'attention', error: GAVE_UP_TEXT } : { do: 'retry', notBefore: now + delay };
    }
  }
}

/** The wait before try number `attempts + 1`, or undefined when there are no tries left. */
export function retryDelay(attempts: number): number | undefined {
  return RETRY_DELAYS_MS[attempts];
}

/** True when a job in this state is expected to be handled by the server at `now`. */
export function isDue(job: { readonly status: JobStatus; readonly dueAt: number; readonly notBefore?: number | undefined }, now: number): boolean {
  return job.status === 'waiting' && job.dueAt <= now && (job.notBefore ?? 0) <= now;
}

/** True once a finished job has been listed long enough to be forgotten. */
export function isExpired(job: { readonly status: JobStatus; readonly finishedAt?: number | undefined; readonly dueAt: number }, now: number): boolean {
  if (job.status !== 'returned' && job.status !== 'due' && job.status !== 'attention') return false;
  return now - (job.finishedAt ?? job.dueAt) > RETENTION_MS[job.status];
}
