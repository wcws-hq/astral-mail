import { z } from 'zod';
import { buildMessage, composedMessage, MessageError, parseMailbox, type MessageProblem } from './schedule-message.ts';
import type { ImapState, JobSnapshot, ManagedRef, ScheduleStore } from './schedule-store.ts';
import { normalizeOwner } from './schedule-store.ts';
import type { SentFiler } from './schedule-imap.ts';
import { SmtpFailure, type MailTransport } from './schedule-smtp.ts';
import { fetchAttachments, loadAccount, SourceError, validDraftPath, type SogoReader } from './schedule-source.ts';
import type { Session } from './sessions.ts';
import type { LoginThrottle } from './throttle.ts';

const SECOND_MS = 1_000;
const MINUTE_MS = 60_000;
const MAX_LISTED_REFUSED = 5;

/** A send earlier than this is refused: it would race the request that creates it (and clock skew). */
export const MIN_LEAD_MS = 15 * SECOND_MS;
const TICK_MS = SECOND_MS;
/** A message this far past its time is not sent: it would surprise the reader. It fails, visibly. */
export const MAX_LATE_MS = 5 * MINUTE_MS;
/** Waits before each new try after a failure that sent nothing. At most this many tries follow the first, all inside the lateness limit. */
export const RETRY_DELAYS_MS: readonly number[] = [15 * SECOND_MS, 30 * SECOND_MS, 60 * SECOND_MS, 120 * SECOND_MS];
export const GLOBAL_CONCURRENCY = 4;
export const USER_CONCURRENCY = 2;
/** schedule() calls one owner may have running at once: each can hold a download of up to a whole message in memory. */
export const USER_SCHEDULING = 2;
/** The client name the scheduler's own mail server logins are counted under in the shared login throttle. */
const THROTTLE_CLIENT = 'scheduler';
/** A transfer that has not ended by now is given up and reported as not certain. */
const SEND_DEADLINE_MS = 10 * MINUTE_MS;
const FILE_DEADLINE_MS = MINUTE_MS;

const draftBody = z.strictObject({
  accountId: z.string().regex(/^\d{1,3}$/),
  /** Drafts folder path, for the "Open draft" link only. */
  folder: z.string().min(1).max(512),
  uid: z.number().int().positive(),
  /** SOGo's id of the draft object (newDraft-...): the same draft cannot be queued twice at once. */
  draftId: z.string().regex(/^[A-Za-z0-9][\w.-]{0,127}$/),
  /** Raw path segments of the saved draft message: Mail, account, folder..., uid. */
  segments: z.array(z.string().min(1).max(256)).min(4).max(16),
});

export const scheduleBody = z
  .strictObject({
    sendAt: z.iso.datetime(),
    message: composedMessage,
    /** File names of the attachments the composer shows. They are fetched from the saved draft. */
    attachments: z.array(z.string().min(1).max(255)).max(100),
    draft: draftBody.optional(),
  })
  .refine((body) => body.attachments.length === 0 || body.draft !== undefined, { message: 'attachments need the saved draft' });
export type ScheduleInput = z.infer<typeof scheduleBody>;

type JobViewStatus = 'pending' | 'sending' | 'sent' | 'failed' | 'attention';

export interface JobView {
  readonly id: string;
  readonly sendAt: string;
  readonly status: JobViewStatus;
  readonly error?: string;
  readonly note?: string;
  /** For sent jobs: whether a copy was filed in the Sent folder. */
  readonly copy?: 'filed' | 'not_filed' | 'skipped';
  readonly summary: { readonly to: readonly string[]; readonly subject: string };
  readonly draft?: { readonly accountId: string; readonly folder: string; readonly uid: number };
}

export interface CredentialView {
  readonly configured: boolean;
  readonly configuredAt?: string;
  /** `rejected`: the mail server refused the app password when last used. `unreadable`: it was stored under another encryption key. */
  readonly state?: 'ok' | 'rejected' | 'unreadable';
  /** Whether this server can file a copy in the Sent folder at all (IMAP_HOST is set). */
  readonly imapAvailable: boolean;
  /** What is known about the app password and IMAP; `not_configured` until a password is stored or when the server has no IMAP. */
  readonly imap: ImapState;
  readonly copyToSelf: boolean;
  /** `app`: this server created it in mailcow for the person. `manual`: the person pasted it. Undefined when nothing is stored. */
  readonly source?: 'app' | 'manual';
  /** The name of the app password in mailcow, when `source` is `app`. */
  readonly appName?: string;
}

export type ScheduleFailure =
  | 'no_credential'
  | 'credential_rejected'
  | 'credential_unreadable'
  | 'too_soon'
  | 'too_far'
  | 'invalid_message'
  | 'from_not_allowed'
  | 'unsupported_account'
  | 'invalid_draft'
  | 'attachment_unavailable'
  | 'too_large'
  | 'user_limit'
  | 'total_limit'
  | 'duplicate'
  | 'busy'
  | 'session_ended'
  | 'unavailable';

export type ScheduleResult =
  | { readonly ok: true; readonly job: JobView }
  | { readonly ok: false; readonly reason: ScheduleFailure; readonly problem?: MessageProblem };

export type CredentialResult = { readonly ok: true; readonly credential: CredentialView } | { readonly ok: false; readonly reason: 'rejected' | 'unreachable' | 'unreadable' };

interface Log {
  info(fields: object, message: string): void;
  warn(fields: object, message: string): void;
}

export interface SchedulerOptions {
  readonly store: ScheduleStore;
  readonly mail: MailTransport;
  /** Files the Sent copy. Absent when IMAP_HOST is not set. */
  readonly filer?: SentFiler;
  /** Reads the live SOGo session at scheduling time only (identities, Sent folder, attachments). */
  readonly sogo: SogoReader;
  /** Counts every login to the mail server, so failed ones cannot get this container's address banned by mailcow. */
  readonly throttle: LoginThrottle;
  readonly limits: { readonly maxHorizonMs: number; readonly maxMessageBytes: number };
  readonly now?: () => number;
  readonly log?: Log;
}

export type CancelResult = 'removed' | 'busy' | 'not_found';

const REJECTED_TEXT = 'The mail server no longer accepts your app password, so the message was not sent. Create a new app password in mailcow and enter it in Settings, Scheduled send.';
const MISSING_CREDENTIAL_TEXT = 'The app password for scheduled sending is missing or unreadable, so the message was not sent. Enter it again in Settings, Scheduled send.';
const PAUSED_TEXT = 'Sending was paused to protect the mail server from too many failed logins for longer than the lateness limit, so the message was not sent.';
const LATE_TEXT = 'The server could not send this message within five minutes of the chosen time, so it was not sent.';
const UNREACHABLE_TEXT = 'The mail server could not be reached, so the message was not sent.';
const UNSURE_TEXT = 'It is not certain this message was sent. Check Sent before sending it again.';
const MESSAGE_MISSING_TEXT = 'The stored message could not be read, so it was not sent. Schedule it again from the draft.';
const CREDENTIAL_REMOVED_TEXT = 'The app password was removed, so the message was not sent.';
const ATTENTION_TEXT = 'This message was stored with a different encryption key and cannot be read. Remove it and schedule the message again.';

/**
 * Sends queued messages at their time, over SMTP submission with the owner's stored app password.
 *
 * A job is sent at most once. It is written to disk as "sending" before the SMTP transaction starts; after a crash such a
 * job is reported as not certain and never retried. Only failures that are known to have sent nothing (connection refused,
 * a 4xx answer such as greylisting before the message is offered) are retried, with growing waits and never past the
 * lateness limit. Anything ambiguous fails the job with a note to check Sent. When the job ends, the stored message is deleted
 * and only a small summary stays for the history list.
 *
 * Message content, addresses and passwords are never logged: only job ids and statuses.
 */
export class Scheduler {
  private readonly store: ScheduleStore;
  private readonly mail: MailTransport;
  private readonly filer: SentFiler | undefined;
  private readonly sogo: SogoReader;
  private readonly throttle: LoginThrottle;
  private readonly limits: SchedulerOptions['limits'];
  private readonly now: () => number;
  private readonly log: Log | undefined;
  private readonly inFlight = new Map<string, number>();
  private readonly scheduling = new Set<string>();
  private readonly schedulingByOwner = new Map<string, number>();
  private inFlightTotal = 0;
  private selecting: Promise<void> = Promise.resolve();
  private timer: NodeJS.Timeout | undefined;

  public constructor(options: SchedulerOptions) {
    this.store = options.store;
    this.mail = options.mail;
    this.filer = options.filer;
    this.sogo = options.sogo;
    this.throttle = options.throttle;
    this.limits = options.limits;
    this.now = options.now ?? Date.now;
    this.log = options.log;
  }

  /** Whether a Sent copy can be filed at all (IMAP_HOST is set). */
  public get imapAvailable(): boolean {
    return this.filer !== undefined;
  }

  /** Starts the timer that sends due jobs. */
  public start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.tick().catch((error: unknown) => {
        this.log?.warn({ error: error instanceof Error ? error.name : 'unknown' }, 'scheduler run failed');
      });
    }, TICK_MS);
    this.timer.unref();
  }

  public stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  // ---- the app password -----------------------------------------------------------------------------------------

  public credential(username: string): CredentialView {
    const info = this.store.credential(username);
    const imapAvailable = this.filer !== undefined;
    if (!info) return { configured: false, imapAvailable, imap: 'not_configured', copyToSelf: false };
    return {
      configured: true,
      configuredAt: new Date(info.createdAt).toISOString(),
      state: !info.readable ? 'unreadable' : info.rejected ? 'rejected' : 'ok',
      imapAvailable,
      imap: imapAvailable ? info.imap : 'not_configured',
      copyToSelf: info.copyToSelf,
      source: info.managed ? 'app' : 'manual',
      ...(info.managed ? { appName: info.managed.name } : {}),
    };
  }

  /**
   * Checks the app password against SMTP submission (a login only, nothing is sent) and, when IMAP is set up, against IMAP,
   * then stores it encrypted. A password the server refuses is never stored. The caller limits how often this may be called,
   * because every wrong password counts against the sign-in protection of the mail server. `managed` names the app password
   * in mailcow when this server created it there.
   */
  public async saveCredential(username: string, password: string, managed?: ManagedRef): Promise<CredentialResult> {
    try {
      await this.mail.verify(username, password);
    } catch (error) {
      return { ok: false, reason: error instanceof SmtpFailure && error.kind === 'auth' ? 'rejected' : 'unreachable' };
    }
    await this.store.putCredential(username, password, await this.checkImap(username, password), managed);
    this.log?.info({}, 'scheduled send app password saved');
    return { ok: true, credential: this.credential(username) };
  }

  /** Logs in again with the stored app password and updates what is known about it, without sending anything. */
  public async testCredential(username: string): Promise<CredentialResult> {
    const password = this.store.readPassword(username);
    // eslint-disable-next-line security/detect-possible-timing-attacks -- checks that a value exists; it is not compared with another secret
    if (password === undefined) return { ok: false, reason: this.store.credential(username) ? 'unreadable' : 'rejected' };
    try {
      await this.mail.verify(username, password);
    } catch (error) {
      if (error instanceof SmtpFailure && error.kind === 'auth') {
        await this.store.updateCredential(username, { rejected: true });
        return { ok: false, reason: 'rejected' };
      }
      return { ok: false, reason: 'unreachable' };
    }
    await this.store.updateCredential(username, { rejected: false, imap: await this.checkImap(username, password) });
    return { ok: true, credential: this.credential(username) };
  }

  private async checkImap(username: string, password: string): Promise<ImapState> {
    if (!this.filer) return 'not_configured';
    try {
      await this.filer.verify(username, password);
      return 'ok';
    } catch (error) {
      return isAuthFailure(error) ? 'rejected' : 'unreachable';
    }
  }

  /** Removes the app password and fails what was queued with it, since nothing can be sent without it. */
  public async removeCredential(username: string): Promise<number> {
    const failed = await this.store.removeCredential(username, CREDENTIAL_REMOVED_TEXT);
    this.log?.info({ failed }, 'scheduled send app password removed');
    return failed;
  }

  public setCopyToSelf(username: string, enabled: boolean): Promise<boolean> {
    return this.store.updateCredential(username, { copyToSelf: enabled });
  }

  // ---- the queue ------------------------------------------------------------------------------------------------

  /**
   * Builds the final message from what the composer sent, fetches the draft's attachments with the live session, checks the
   * from address against the user's own SOGo identities, and queues it encrypted. After this no SOGo session is needed.
   */
  public async schedule(session: Session, input: ScheduleInput): Promise<ScheduleResult> {
    const owner = normalizeOwner(session.username);
    const credential = this.store.credential(owner);
    if (!credential) return { ok: false, reason: 'no_credential' };
    if (!credential.readable) return { ok: false, reason: 'credential_unreadable' };
    if (credential.rejected) return { ok: false, reason: 'credential_rejected' };
    const now = this.now();
    const sendAt = Date.parse(input.sendAt);
    if (sendAt < now + MIN_LEAD_MS) return { ok: false, reason: 'too_soon' };
    if (sendAt > now + this.limits.maxHorizonMs) return { ok: false, reason: 'too_far' };

    // Cheap checks first: nothing is downloaded for a user who has no room left.
    const pending = this.store.pendingFor(owner);
    const room = this.store.maxUserBytes - this.store.pendingBytesFor(owner);
    if (pending.length >= this.store.maxPendingPerUser || room <= 0) return { ok: false, reason: 'user_limit' };
    let draftPath: string | undefined;
    if (input.draft) {
      draftPath = validDraftPath(input.draft);
      if (draftPath === undefined) return { ok: false, reason: 'invalid_draft' };
    }
    const guards = input.draft && draftPath !== undefined ? [`${owner}|path|${draftPath}`, `${owner}|id|${input.draft.draftId}`] : [];
    if (input.draft) {
      const { draftId } = input.draft;
      const queued = pending.some((job) => job.meta?.draft?.path === draftPath || job.meta?.draft?.draftId === draftId);
      if (queued || guards.some((guard) => this.scheduling.has(guard))) return { ok: false, reason: 'duplicate' };
    }
    const running = this.schedulingByOwner.get(owner) ?? 0;
    if (running >= USER_SCHEDULING) return { ok: false, reason: 'busy' };
    this.schedulingByOwner.set(owner, running + 1);
    for (const guard of guards) this.scheduling.add(guard);
    try {
      return await this.queue(session, owner, input, { sendAt, copyToSelf: credential.copyToSelf, draftPath, budgetBytes: Math.min(this.limits.maxMessageBytes, room) });
    } catch (error) {
      if (error instanceof SourceError) return { ok: false, reason: error.problem };
      if (error instanceof MessageError) return { ok: false, reason: 'invalid_message', problem: error.problem };
      throw error;
    } finally {
      for (const guard of guards) this.scheduling.delete(guard);
      const left = (this.schedulingByOwner.get(owner) ?? 1) - 1;
      if (left <= 0) this.schedulingByOwner.delete(owner);
      else this.schedulingByOwner.set(owner, left);
    }
  }

  private async queue(
    session: Session,
    owner: string,
    input: ScheduleInput,
    options: { readonly sendAt: number; readonly copyToSelf: boolean; readonly draftPath: string | undefined; readonly budgetBytes: number },
  ): Promise<ScheduleResult> {
    const { sendAt, copyToSelf, draftPath, budgetBytes } = options;
    const sender = parseMailbox(input.message.from);
    if (!sender) return { ok: false, reason: 'invalid_message', problem: 'invalid_from' };
    const account = await loadAccount(this.sogo, session, input.draft?.accountId ?? '0');
    if (!account.addresses.has(sender.address.toLowerCase())) return { ok: false, reason: 'from_not_allowed' };
    const attachments = input.draft
      ? await fetchAttachments(this.sogo, session, { accountId: input.draft.accountId, segments: input.draft.segments }, input.attachments, budgetBytes)
      : [];
    const built = await buildMessage({
      message: input.message,
      sendAt,
      attachments,
      ...(copyToSelf && parseMailbox(session.username) ? { copyTo: session.username } : {}),
    });
    const added = await this.store.add({
      owner,
      sendAt,
      message: built.raw,
      meta: {
        summary: built.summary,
        envelope: { from: built.from, to: [...built.recipients] },
        ...(account.sentFolder ? { sentFolder: account.sentFolder } : {}),
        ...(input.draft ? { draft: { accountId: input.draft.accountId, folder: input.draft.folder, uid: input.draft.uid, draftId: input.draft.draftId, ...(draftPath === undefined ? {} : { path: draftPath }) } } : {}),
      },
    });
    if (!added.ok) return { ok: false, reason: added.reason };
    this.log?.info({ jobId: added.job.id, sendAt: new Date(sendAt).toISOString() }, 'send scheduled');
    return { ok: true, job: toView(added.job) };
  }

  /** The user's jobs: waiting and being sent, plus finished ones from the last 24 hours, soonest first. */
  public list(username: string): JobView[] {
    return this.store
      .jobsFor(username)
      .sort((a, b) => a.sendAt - b.sendAt)
      .map(toView);
  }

  /** Cancels a pending job (deleting its stored message), or dismisses a finished one. A job being sent cannot be stopped. */
  public async cancel(username: string, id: string): Promise<CancelResult> {
    const result = await this.store.remove(username, id);
    if (result === 'removed') this.log?.info({ jobId: id }, 'scheduled send removed');
    return result;
  }

  // ---- sending --------------------------------------------------------------------------------------------------

  /**
   * Sends what is due, within the concurrency limits. Safe to call at any time and from several places: choosing jobs is
   * one step at a time, and a job is marked "sending" on disk before it is started. Resolves when the jobs it started are done.
   */
  public tick(): Promise<void> {
    const started: Promise<void>[] = [];
    const selection = this.selecting.then(() => this.select(started));
    this.selecting = selection.catch(() => undefined);
    return selection.then(() => Promise.all(started)).then(() => undefined);
  }

  private async select(started: Promise<void>[]): Promise<void> {
    const now = this.now();
    await this.store.expire(now);
    for (const job of this.store.due(now)) {
      if (this.inFlightTotal >= GLOBAL_CONCURRENCY) break;
      if ((this.inFlight.get(job.owner) ?? 0) >= USER_CONCURRENCY) continue;
      if (now - job.sendAt > MAX_LATE_MS) {
        await this.store.finish(job.id, { status: 'failed', error: LATE_TEXT });
        this.log?.info({ jobId: job.id, status: 'failed', cause: 'late' }, 'scheduled send finished');
        continue;
      }
      // Written to disk before anything is sent, so no crash or second tick can send this job twice.
      if (!(await this.store.markSending(job.id))) continue;
      this.inFlightTotal += 1;
      this.inFlight.set(job.owner, (this.inFlight.get(job.owner) ?? 0) + 1);
      started.push(
        this.deliver(job).finally(() => {
          this.inFlightTotal -= 1;
          this.inFlight.set(job.owner, (this.inFlight.get(job.owner) ?? 1) - 1);
        }),
      );
    }
  }

  private async deliver(job: JobSnapshot): Promise<void> {
    try {
      await this.attempt(job);
    } catch (error) {
      // Something local went wrong (the disk, for example). Whether anything was sent is unknown, so it is never sent again.
      this.log?.warn({ jobId: job.id, error: error instanceof Error ? error.name : 'unknown' }, 'scheduled send bookkeeping failed');
      await this.store.finish(job.id, { status: 'failed', error: UNSURE_TEXT }).catch(() => undefined);
    }
  }

  private async attempt(job: JobSnapshot): Promise<void> {
    const envelope = job.meta?.envelope;
    const credential = this.store.credential(job.owner);
    if (credential?.rejected) return this.fail(job, REJECTED_TEXT);
    const password = this.store.readPassword(job.owner);
    if (!envelope || password === undefined) return this.fail(job, MISSING_CREDENTIAL_TEXT);
    const raw = await this.store.readMessage(job.id);
    if (!raw) return this.fail(job, MESSAGE_MISSING_TEXT);

    // Every login counts against the shared login limits until it is known to have worked, so a revoked app password
    // cannot turn into a burst of failed logins at mailcow. A wait is not an attempt: the job goes back to the queue.
    const slot = this.throttle.reserve(THROTTLE_CLIENT, job.owner);
    if (!slot.allowed) return this.pause(job, slot.retryAfterSeconds);
    let refused: readonly string[];
    let authRefused = false;
    try {
      ({ refused } = await within(SEND_DEADLINE_MS, () =>
        this.mail.send({ user: job.owner, password, from: envelope.from, recipients: envelope.to, raw }),
      ));
    } catch (error) {
      authRefused = error instanceof SmtpFailure && error.kind === 'auth';
      await this.failed(job, error);
      return;
    } finally {
      if (!authRefused) slot.release();
    }
    // The mail server has the message. From here on it is never sent again, whatever happens to the copy.
    await this.store.markDelivered(job.id);
    const copy = await this.fileCopy(job, raw, credential?.imap, password);
    const note = refused.length === 0 ? undefined : `The mail server did not accept ${refused.slice(0, MAX_LISTED_REFUSED).join(', ')}${refused.length > MAX_LISTED_REFUSED ? ' and others' : ''}. The message went to the other recipients.`;
    await this.store.finish(job.id, { status: 'sent', copy, ...(note ? { note } : {}) });
    this.log?.info({ jobId: job.id, status: 'sent', copy }, 'scheduled send finished');
  }

  private async fileCopy(job: JobSnapshot, raw: Buffer, imap: ImapState | undefined, password: string): Promise<'filed' | 'not_filed' | 'skipped'> {
    const folder = job.meta?.sentFolder;
    if (!this.filer || imap !== 'ok' || !folder) return 'skipped';
    const filer = this.filer;
    const slot = this.throttle.reserve(THROTTLE_CLIENT, job.owner);
    if (!slot.allowed) return 'not_filed';
    let authRefused = false;
    try {
      await within(FILE_DEADLINE_MS, () => filer.append({ user: job.owner, password, folder, raw, date: new Date(this.now()) }));
      return 'filed';
    } catch (error) {
      authRefused = isAuthFailure(error);
      // The app password lost its IMAP permission: stop trying it for every later message.
      if (authRefused) await this.store.updateCredential(job.owner, { imap: 'rejected' }).catch(() => false);
      return 'not_filed';
    } finally {
      if (!authRefused) slot.release();
    }
  }

  /** The login limits are spent: wait for them instead of making another login, unless that would be too late. */
  private async pause(job: JobSnapshot, retryAfterSeconds: number): Promise<void> {
    const retryAt = this.now() + Math.max(retryAfterSeconds * SECOND_MS, RETRY_DELAYS_MS[0] ?? SECOND_MS);
    if (retryAt - job.sendAt > MAX_LATE_MS) return this.fail(job, PAUSED_TEXT);
    await this.store.retryLater(job.id, retryAt);
    this.log?.info({ jobId: job.id, status: 'retry', cause: 'throttled' }, 'scheduled send will be retried');
  }

  private async fail(job: JobSnapshot, error: string): Promise<void> {
    await this.store.finish(job.id, { status: 'failed', error });
    this.log?.info({ jobId: job.id, status: 'failed' }, 'scheduled send finished');
  }

  /** What to do after the mail server could not take the message. */
  private async failed(job: JobSnapshot, error: unknown): Promise<void> {
    const failure = error instanceof SmtpFailure ? error : new SmtpFailure('unsure', UNSURE_TEXT);
    if (failure.kind === 'unreachable') {
      const delay = RETRY_DELAYS_MS[job.attempts];
      const retryAt = this.now() + (delay ?? 0);
      if (delay !== undefined && retryAt - job.sendAt <= MAX_LATE_MS) {
        await this.store.retryLater(job.id, retryAt);
        this.log?.info({ jobId: job.id, status: 'retry', attempt: job.attempts + 1 }, 'scheduled send will be retried');
        return;
      }
      return this.fail(job, failure.code === undefined ? UNREACHABLE_TEXT : `${failure.message} It was not sent.`);
    }
    if (failure.kind === 'auth') {
      await this.store.updateCredential(job.owner, { rejected: true });
      return this.fail(job, REJECTED_TEXT);
    }
    if (failure.kind === 'rejected') return this.fail(job, `${failure.message} It was not sent.`);
    return this.fail(job, UNSURE_TEXT);
  }
}

function isAuthFailure(error: unknown): boolean {
  return error instanceof Error && 'kind' in error && error.kind === 'auth';
}

/** Runs `task`, but stops waiting after `ms` and reports the transfer as not certain. */
async function within<T>(ms: number, task: () => Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new SmtpFailure('unsure', UNSURE_TEXT));
    }, ms);
  });
  try {
    return await Promise.race([task(), expired]);
  } finally {
    clearTimeout(timer);
  }
}

function toView(job: JobSnapshot): JobView {
  const { meta } = job;
  if (!meta) {
    return { id: job.id, sendAt: new Date(job.sendAt).toISOString(), status: 'attention', error: ATTENTION_TEXT, summary: { to: [], subject: '' } };
  }
  return {
    id: job.id,
    sendAt: new Date(job.sendAt).toISOString(),
    status: job.status,
    ...(meta.error === undefined ? {} : { error: meta.error }),
    ...(meta.note === undefined ? {} : { note: meta.note }),
    ...(job.copy === undefined ? {} : { copy: job.copy }),
    summary: meta.summary,
    ...(meta.draft === undefined ? {} : { draft: { accountId: meta.draft.accountId, folder: meta.draft.folder, uid: meta.draft.uid } }),
  };
}
