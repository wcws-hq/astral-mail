import { z } from 'zod';
import { classifyReplies, fairShare, followUpDueAt, isFollowUpDays, MAX_HORIZON_MS, planAfter, type JobStatus, type Outcome, type Plan } from './mailbox-jobs-model.ts';
import type { ChangeResult, JobSnapshot, NewMeta, ReminderStore } from './mailbox-jobs-store.ts';
import { ImapFailure, type MailboxAccess } from './schedule-imap.ts';
import type { ScheduleStore } from './schedule-store.ts';
import type { LoginThrottle } from './throttle.ts';

const SECOND_MS = 1_000;
const MINUTE_MS = 60_000;
const TICK_MS = 15 * SECOND_MS;
/** Jobs handled in one pass; the rest wait for the next one. */
const MAX_PER_TICK = 20;
/** One job must be done by now, or it is treated as failed and tried again later. */
const JOB_DEADLINE_MS = 90 * SECOND_MS;
/** A time a little in the past is accepted, for a request that was slow to arrive. */
const PAST_SLACK_MS = 5 * MINUTE_MS;
/** The client name the logins of this worker are counted under in the shared login throttle (the same as the scheduler's, since mailcow sees one address). */
const THROTTLE_CLIENT = 'scheduler';
const MAX_TEXT_CHARS = 200;
const MAX_ADDRESSES = 10;
const ADDRESS = /^[^\s<>@,;"]+@[^\s<>@,;"]+$/;
const ATTENTION_TEXT = 'This reminder was stored with a different encryption key and cannot be read. Remove it.';

const truncated = z
  .string()
  .max(2_000)
  .transform((value) => value.trim().slice(0, MAX_TEXT_CHARS));
const mailboxName = z.string().min(1).max(512);
const messageId = z.string().min(3).max(512);
const uid = z.number().int().positive();

const snoozeBody = z.strictObject({
  kind: z.literal('snooze'),
  dueAt: z.iso.datetime(),
  subject: truncated,
  from: truncated,
  /** Where the message returns to. */
  folder: mailboxName,
  snoozed: z.strictObject({ path: mailboxName, uid: uid.optional() }),
  messageId: messageId.optional(),
  flag: z.boolean().default(false),
});
const followUpBody = z.strictObject({
  kind: z.literal('followup'),
  sentAt: z.iso.datetime(),
  days: z.number().int(),
  subject: truncated,
  to: z
    .array(z.string().max(254))
    .max(100)
    .transform((list) => list.filter((address) => ADDRESS.test(address)).slice(0, MAX_ADDRESSES))
    .refine((list) => list.length > 0),
  messageId: messageId.optional(),
  sent: z.strictObject({ path: mailboxName, uid }).optional(),
});
export const registerBody = z.discriminatedUnion('kind', [snoozeBody, followUpBody]);
export type RegisterInput = z.infer<typeof registerBody>;

export const changeBody = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('reschedule'), dueAt: z.iso.datetime() }),
  /** A follow-up whose time has passed and for which the open app found no reply, or only a message that looks like one (the address it came from). */
  z.strictObject({ action: z.literal('mark_due'), possibleReplyFrom: z.string().max(254).regex(ADDRESS).optional() }),
  /** Where a snoozed message landed in the Snoozed folder. */
  z.strictObject({ action: z.literal('locate'), uid }),
]);
export type ChangeInput = z.infer<typeof changeBody>;

/**
 * `ready`: the server can move mail and look for replies on its own. Otherwise `reason` says what is missing: `no_imap`
 * (IMAP_HOST is not set), `no_credential`, `unreadable` (stored under another key), `rejected` (the mail server refused
 * the app password for SMTP), `imap_rejected` (refused for IMAP: the app password lacks that permission) or
 * `imap_unchecked` (IMAP was not reachable the last time it was checked).
 */
type BackgroundReason = 'ready' | 'no_imap' | 'no_credential' | 'unreadable' | 'rejected' | 'imap_rejected' | 'imap_unchecked';
export interface BackgroundView {
  readonly ready: boolean;
  readonly reason: BackgroundReason;
}

export interface ReminderView {
  readonly id: string;
  readonly kind: 'snooze' | 'followup';
  readonly status: JobStatus;
  readonly dueAt: string;
  readonly createdAt: string;
  readonly subject: string;
  readonly error?: string;
  /** Snooze: the sender, where it returns to, where it waits, whether it is starred on return. */
  readonly from?: string;
  readonly folder?: string;
  readonly snoozed?: { readonly path: string; readonly uid?: number | undefined };
  readonly flag?: boolean;
  /** Follow-up: who it went to, when, how many days to wait and where the sent copy is. */
  readonly to?: readonly string[];
  readonly sentAt?: string;
  readonly days?: number;
  readonly sent?: { readonly path: string; readonly uid: number };
  /** Follow-up that fell due: the address of a message that looks like a reply (same subject, from a recipient). It does not cancel the follow-up. */
  readonly possibleReplyFrom?: string;
  readonly messageId?: string;
}

export type RegisterResult = { readonly ok: true; readonly job: ReminderView } | { readonly ok: false; readonly reason: 'invalid_time' | 'user_limit' | 'total_limit' };
export type ChangeOutcome = { readonly ok: true; readonly job: ReminderView } | { readonly ok: false; readonly reason: 'busy' | 'not_found' | 'invalid' | 'invalid_time' };

interface Log {
  info(fields: object, message: string): void;
  warn(fields: object, message: string): void;
}

export interface MailboxJobsOptions {
  readonly store: ReminderStore;
  /** Where the user's app password and what is known about it live (the schedule store). */
  readonly credentials: Pick<ScheduleStore, 'credential' | 'readPassword' | 'updateCredential'>;
  /** Moves mail and looks for replies. Absent when IMAP_HOST is not set; the reminders are then handled by the open app. */
  readonly access?: MailboxAccess;
  /** Counts every login to the mail server, so failed ones cannot get this container's address banned by mailcow. */
  readonly throttle: LoginThrottle;
  readonly now?: () => number;
  readonly log?: Log;
}

/**
 * Brings snoozed messages back and checks for replies at the due time, with the owner's stored app password over IMAP.
 *
 * Both jobs are safe to repeat, which is what makes them safe to retry: a snoozed message is found by its Message-ID in the
 * Snoozed folder and moved out of it once (a repeat finds nothing), and a reply check only reads. A job is written to disk
 * as "working" before the mail server is touched, so a restart in the middle puts it back to waiting instead of losing it.
 * Failures that changed nothing are retried with growing waits; what cannot be fixed by waiting becomes "needs attention".
 * Without a usable app password the job is left alone and the open app does the work with the person's own session.
 *
 * Addresses, subjects and passwords are never logged: only job ids and statuses.
 */
export class MailboxJobs {
  private readonly store: ReminderStore;
  private readonly credentials: MailboxJobsOptions['credentials'];
  private readonly access: MailboxAccess | undefined;
  private readonly throttle: LoginThrottle;
  private readonly now: () => number;
  private readonly log: Log | undefined;
  private running: Promise<void> = Promise.resolve();
  private timer: NodeJS.Timeout | undefined;

  public constructor(options: MailboxJobsOptions) {
    this.store = options.store;
    this.credentials = options.credentials;
    this.access = options.access;
    this.throttle = options.throttle;
    this.now = options.now ?? Date.now;
    this.log = options.log;
  }

  public start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.tick().catch((error: unknown) => {
        this.log?.warn({ error: error instanceof Error ? error.name : 'unknown' }, 'reminder run failed');
      });
    }, TICK_MS);
    this.timer.unref();
  }

  public stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Whether the server can do this user's reminders on its own right now, and if not, why. */
  public background(username: string): BackgroundView {
    if (!this.access) return { ready: false, reason: 'no_imap' };
    const info = this.credentials.credential(username);
    if (!info) return { ready: false, reason: 'no_credential' };
    if (!info.readable) return { ready: false, reason: 'unreadable' };
    if (info.rejected) return { ready: false, reason: 'rejected' };
    if (info.imap === 'rejected') return { ready: false, reason: 'imap_rejected' };
    if (info.imap !== 'ok') return { ready: false, reason: 'imap_unchecked' };
    return { ready: true, reason: 'ready' };
  }

  // ---- the person's list ----------------------------------------------------------------------------------------

  public list(username: string): ReminderView[] {
    return this.store
      .jobsFor(username)
      .sort((a, b) => a.dueAt - b.dueAt)
      .map(toView);
  }

  public async register(username: string, input: RegisterInput): Promise<RegisterResult> {
    const now = this.now();
    let dueAt: number;
    let meta: NewMeta;
    if (input.kind === 'snooze') {
      dueAt = Date.parse(input.dueAt);
      meta = {
        kind: 'snooze',
        subject: input.subject,
        from: input.from,
        folder: input.folder,
        snoozed: input.snoozed,
        ...(input.messageId === undefined ? {} : { messageId: input.messageId }),
        flag: input.flag,
      };
    } else {
      const sentAt = Date.parse(input.sentAt);
      if (!isFollowUpDays(input.days) || sentAt > now + PAST_SLACK_MS) return { ok: false, reason: 'invalid_time' };
      dueAt = followUpDueAt(sentAt, input.days);
      meta = {
        kind: 'followup',
        subject: input.subject,
        to: input.to,
        sentAt,
        days: input.days,
        ...(input.messageId === undefined ? {} : { messageId: input.messageId }),
        ...(input.sent === undefined ? {} : { sent: input.sent }),
      };
    }
    if (!validTime(dueAt, now)) return { ok: false, reason: 'invalid_time' };
    const added = await this.store.add({ owner: username, dueAt, meta });
    if (!added.ok) return added;
    this.log?.info({ jobId: added.job.id, kind: added.job.kind }, 'reminder added');
    return { ok: true, job: toView(added.job) };
  }

  public async change(username: string, id: string, input: ChangeInput): Promise<ChangeOutcome> {
    let result: ChangeResult;
    if (input.action === 'reschedule') {
      const dueAt = Date.parse(input.dueAt);
      if (!validTime(dueAt, this.now())) return { ok: false, reason: 'invalid_time' };
      result = await this.store.reschedule(username, id, dueAt);
    } else if (input.action === 'mark_due') {
      result = await this.store.markDue(username, id, this.now(), input.possibleReplyFrom);
    } else {
      result = await this.store.locate(username, id, input.uid);
    }
    return result.result === 'ok' ? { ok: true, job: toView(result.job) } : { ok: false, reason: result.result };
  }

  public async remove(username: string, id: string): Promise<'removed' | 'busy' | 'not_found'> {
    const result = await this.store.remove(username, id);
    if (result === 'removed') this.log?.info({ jobId: id }, 'reminder removed');
    return result;
  }

  // ---- the worker -----------------------------------------------------------------------------------------------

  /** Handles what is due, one job at a time. Safe to call from anywhere: passes never overlap. */
  public tick(): Promise<void> {
    const pass = this.running.then(() => this.pass());
    this.running = pass.catch(() => undefined);
    return pass;
  }

  private async pass(): Promise<void> {
    const now = this.now();
    await this.store.expire(now);
    const due = this.store.due(now).filter((job) => this.background(job.owner).ready);
    // One person's turn after another's, so a person with many slow jobs cannot hold up everyone else's.
    for (const job of fairShare(due, MAX_PER_TICK)) {
      // Asked again for every job: a refused app password stops the rest of this person's jobs at once.
      if (this.background(job.owner).ready) await this.handle(job);
    }
  }

  private async handle(job: JobSnapshot): Promise<void> {
    if (!(await this.store.markWorking(job.id))) return;
    let plan: Plan;
    try {
      plan = planAfter(job.kind, await within(JOB_DEADLINE_MS, () => this.attempt(job)), job.attempts, this.now());
    } catch (error) {
      this.log?.warn({ jobId: job.id, error: error instanceof Error ? error.name : 'unknown' }, 'reminder attempt failed');
      plan = planAfter(job.kind, { kind: 'failed' }, job.attempts, this.now());
    }
    try {
      await this.store.apply(job.id, plan);
      this.log?.info({ jobId: job.id, kind: job.kind, result: plan.do }, 'reminder handled');
    } catch (error) {
      // The disk refused the change. The job stays "working" in the file until the next start puts it back to waiting.
      this.log?.warn({ jobId: job.id, error: error instanceof Error ? error.name : 'unknown' }, 'reminder bookkeeping failed');
    }
  }

  /** Does the mail server part of one job and says what came of it. Never throws for mail server trouble. */
  private async attempt(job: JobSnapshot): Promise<Outcome> {
    const { access, throttle } = this;
    const { meta } = job;
    const password = this.credentials.readPassword(job.owner);
    if (!access || meta === undefined || password === undefined) return { kind: 'auth' };
    // Every login counts against the shared login limits until it is known to have worked.
    const slot = throttle.reserve(THROTTLE_CLIENT, job.owner);
    if (!slot.allowed) return { kind: 'throttled', retryAfterMs: slot.retryAfterSeconds * SECOND_MS };
    let refused = false;
    try {
      if (meta.kind === 'snooze') {
        const result = await access.returnSnoozed({
          user: job.owner,
          password,
          folder: meta.snoozed.path,
          destination: meta.folder,
          messageId: meta.messageId,
          uid: meta.snoozed.uid,
          flag: meta.flag,
        });
        return { kind: result === 'moved' ? 'moved' : 'missing' };
      }
      const candidates = await access.findReplies({ user: job.owner, password, since: meta.sentAt, messageId: meta.messageId, recipients: meta.to, subject: meta.subject, skipFolders: [] });
      const found = classifyReplies(candidates, { messageId: meta.messageId, recipients: meta.to, subject: meta.subject, sentAt: meta.sentAt });
      if (found.kind === 'thread') return { kind: 'replied' };
      return found.kind === 'possible' ? { kind: 'possible_reply', from: found.from } : { kind: 'no_reply' };
    } catch (error) {
      if (error instanceof ImapFailure && error.kind === 'auth') {
        // The app password lost its IMAP permission: stop using it for every later job until it is tested again.
        refused = true;
        await this.credentials.updateCredential(job.owner, { imap: 'rejected' }).catch(() => false);
        return { kind: 'auth' };
      }
      if (error instanceof ImapFailure && error.kind === 'no_folder') return { kind: 'no_folder' };
      return { kind: 'failed' };
    } finally {
      if (!refused) slot.release();
    }
  }
}

function validTime(dueAt: number, now: number): boolean {
  return Number.isFinite(dueAt) && dueAt >= now - PAST_SLACK_MS && dueAt <= now + MAX_HORIZON_MS;
}

/** Runs `task`, but stops waiting after `ms` and reports a timeout. */
async function within<T>(ms: number, task: () => Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error('timeout'));
    }, ms);
  });
  try {
    return await Promise.race([task(), expired]);
  } finally {
    clearTimeout(timer);
  }
}

function toView(job: JobSnapshot): ReminderView {
  const base = { id: job.id, kind: job.kind, dueAt: new Date(job.dueAt).toISOString(), createdAt: new Date(job.createdAt).toISOString() };
  const { meta } = job;
  if (!meta) return { ...base, status: 'attention', subject: '', error: ATTENTION_TEXT };
  const common = { ...base, status: job.status, subject: meta.subject, ...(meta.error === undefined ? {} : { error: meta.error }) };
  if (meta.kind === 'snooze') {
    return { ...common, from: meta.from, folder: meta.folder, snoozed: meta.snoozed, flag: meta.flag, ...(meta.messageId === undefined ? {} : { messageId: meta.messageId }) };
  }
  return {
    ...common,
    to: meta.to,
    sentAt: new Date(meta.sentAt).toISOString(),
    days: meta.days,
    ...(meta.sent === undefined ? {} : { sent: meta.sent }),
    ...(meta.possibleReplyFrom === undefined ? {} : { possibleReplyFrom: meta.possibleReplyFrom }),
    ...(meta.messageId === undefined ? {} : { messageId: meta.messageId }),
  };
}
