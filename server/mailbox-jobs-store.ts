/* eslint-disable security/detect-non-literal-fs-filename -- every path here is the fixed startup directory plus a constant file name */
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, open, readFile, readdir, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { ConfigError } from './config.ts';
import { isDue, isExpired, type JobKind, type JobStatus, type Plan } from './mailbox-jobs-model.ts';
import type { ScheduleCrypto } from './schedule-crypto.ts';
import { normalizeOwner } from './schedule-store.ts';

const FILE_VERSION = 1;
const FILE_MODE = 0o600;
const DIRECTORY_MODE = 0o700;
const INDEX_FILE = 'reminders.json';
const TEMP_SUFFIX = '.tmp';
const MAX_INDEX_BYTES = 16 * 1024 * 1024;
const ID_BYTES = 16;
/** Jobs the whole server keeps. */
const MAX_JOBS = 5000;
/** Jobs one person keeps, finished ones included. */
export const MAX_JOBS_PER_USER = 200;
const MAX_TEXT_CHARS = 200;
const MAX_ERROR_CHARS = 400;
const MAX_ID_CHARS = 512;
const MAX_RECIPIENTS = 10;
const ADDRESS = /^[^\s<>@,;"]+@[^\s<>@,;"]+$/;

const text = z.string().max(MAX_TEXT_CHARS);
const folderPath = z.string().min(1).max(MAX_ID_CHARS);
const uid = z.number().int().positive();
const snoozeMeta = z.strictObject({
  kind: z.literal('snooze'),
  subject: text,
  from: text,
  /** Where the message returns to (an IMAP mailbox name). */
  folder: folderPath,
  snoozed: z.strictObject({ path: folderPath, uid: uid.optional() }),
  messageId: z.string().max(MAX_ID_CHARS).optional(),
  /** Star the message when it returns. */
  flag: z.boolean(),
  error: z.string().max(MAX_ERROR_CHARS).optional(),
});
const followUpMeta = z.strictObject({
  kind: z.literal('followup'),
  subject: text,
  to: z.array(z.string().max(254).regex(ADDRESS)).min(1).max(MAX_RECIPIENTS),
  sentAt: z.number().int().nonnegative(),
  days: z.number().int().min(1).max(366),
  messageId: z.string().max(MAX_ID_CHARS).optional(),
  /** The sent copy, so the person can open it. */
  sent: z.strictObject({ path: folderPath, uid }).optional(),
  /** The address of a message that looked like a reply (same subject, from a recipient) when the follow-up fell due. It never cancels the follow-up. */
  possibleReplyFrom: z.string().max(254).regex(ADDRESS).optional(),
  error: z.string().max(MAX_ERROR_CHARS).optional(),
});
const metaSchema = z.discriminatedUnion('kind', [snoozeMeta, followUpMeta]);
export type JobMeta = z.infer<typeof metaSchema>;
/** The part of a new job's details the caller supplies; `error` is the store's. */
export type NewMeta = z.input<typeof metaSchema>;

const id = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);
const owner = z.string().min(3).max(254);
const jobRecord = z.strictObject({
  id,
  owner,
  kind: z.enum(['snooze', 'followup']),
  dueAt: z.number().int().nonnegative(),
  createdAt: z.number().int().nonnegative(),
  status: z.enum(['waiting', 'working', 'returned', 'due', 'attention']),
  attempts: z.number().int().min(0).max(100),
  notBefore: z.number().int().nonnegative().optional(),
  finishedAt: z.number().int().nonnegative().optional(),
  meta: z.string().min(1).max(MAX_INDEX_BYTES),
});
const fileSchema = z.strictObject({ version: z.literal(FILE_VERSION), jobs: z.array(jobRecord).max(MAX_JOBS) });
type JobRecord = z.infer<typeof jobRecord>;

export class ReminderStoreError extends ConfigError {}

export interface JobSnapshot {
  readonly id: string;
  readonly owner: string;
  readonly kind: JobKind;
  readonly dueAt: number;
  readonly createdAt: number;
  readonly status: JobStatus;
  readonly attempts: number;
  readonly notBefore: number | undefined;
  readonly finishedAt: number | undefined;
  /** Undefined when the record cannot be decrypted (a different key, or damage): the job "needs attention". */
  readonly meta: JobMeta | undefined;
}

export type AddResult = { readonly ok: true; readonly job: JobSnapshot } | { readonly ok: false; readonly reason: 'user_limit' | 'total_limit' };
export type ChangeResult = { readonly result: 'ok'; readonly job: JobSnapshot } | { readonly result: 'busy' | 'not_found' | 'invalid' };

interface Entry {
  record: JobRecord;
  meta: JobMeta | undefined;
}

export interface ReminderStoreOptions {
  readonly directory: string;
  readonly crypto: ScheduleCrypto;
  readonly now?: () => number;
}

function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) return String(error.code);
  return 'unknown';
}

const metaContext = (job: { id: string; owner: string }): string => `reminder/${job.id}/${job.owner}`;

/**
 * The persistent, encrypted list of reminders: snoozed messages that have to come back and follow-ups waiting for a reply.
 *
 * It lives in the schedule store's directory as `reminders.json`, written the same way as the queue there: a temp file
 * with mode 0600, flushed and renamed over the old one, changes one at a time, and an index that is validated on start
 * (a damaged or newer file stops the container and is left untouched). The subject, sender, recipients, Message-ID and
 * folder names of a job are sealed per job with AES-256-GCM under the same key as the queue, bound to the job id and owner.
 * Bodies are never stored. What stays readable on the volume is the mailbox address, the kind, the due time and the status.
 */
export class ReminderStore {
  private jobs = new Map<string, Entry>();
  private readonly directory: string;
  private readonly crypto: ScheduleCrypto;
  private readonly now: () => number;
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(options: ReminderStoreOptions) {
    this.directory = options.directory;
    this.crypto = options.crypto;
    this.now = options.now ?? Date.now;
  }

  /**
   * Opens the directory, validates the file and recovers from a crash: a job that was "working" goes back to waiting,
   * because both jobs are safe to repeat (a snoozed message is looked up by its Message-ID, so a message that already
   * moved is simply not found; a reply check only reads).
   */
  public static async open(options: ReminderStoreOptions): Promise<ReminderStore> {
    const store = new ReminderStore(options);
    try {
      await mkdir(options.directory, { recursive: true, mode: DIRECTORY_MODE });
      await chmod(options.directory, DIRECTORY_MODE);
    } catch (error) {
      throw new ReminderStoreError(`SCHEDULE_STORE_PATH: cannot use the directory, is it writable? (${errorCode(error)})`);
    }
    let content: string | undefined;
    try {
      content = await readFile(store.indexPath(), 'utf8');
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw new ReminderStoreError(`SCHEDULE_STORE_PATH: cannot read the reminders file (${errorCode(error)})`);
    }
    if (content !== undefined) store.load(content);
    let changed = content === undefined;
    for (const entry of store.jobs.values()) {
      if (entry.record.status === 'working') {
        entry.record = { ...entry.record, status: 'waiting', attempts: entry.record.attempts + 1 };
        changed = true;
      }
    }
    for (const name of await readdir(options.directory)) if (name.startsWith(INDEX_FILE) && name.endsWith(TEMP_SUFFIX)) await unlink(path.join(options.directory, name)).catch(() => undefined);
    if (changed) await store.persist();
    return store;
  }

  private indexPath(): string {
    return path.join(this.directory, INDEX_FILE);
  }

  private load(content: string): void {
    if (content.length > MAX_INDEX_BYTES) throw new ReminderStoreError('SCHEDULE_STORE_PATH: the reminders file is too large');
    let parsed: z.infer<typeof fileSchema>;
    try {
      parsed = fileSchema.parse(JSON.parse(content));
    } catch {
      throw new ReminderStoreError('SCHEDULE_STORE_PATH: the reminders file is not valid or is from a newer version. Fix or remove it; it was not changed.');
    }
    for (const record of parsed.jobs) {
      if (this.jobs.has(record.id) || record.owner !== normalizeOwner(record.owner)) {
        throw new ReminderStoreError('SCHEDULE_STORE_PATH: the reminders file lists a job twice or has an owner that is not normalised');
      }
      this.jobs.set(record.id, { record, meta: this.openMeta(record) });
    }
  }

  private openMeta(record: JobRecord): JobMeta | undefined {
    try {
      const meta = metaSchema.parse(JSON.parse(this.crypto.open(Buffer.from(record.meta, 'base64'), metaContext(record)).toString('utf8')));
      return meta.kind === record.kind ? meta : undefined;
    } catch {
      return undefined;
    }
  }

  // ---- reads ----------------------------------------------------------------------------------------------------

  public jobsFor(user: string): JobSnapshot[] {
    const name = normalizeOwner(user);
    return [...this.jobs.values()].filter(({ record }) => record.owner === name).map(snapshot);
  }

  public job(jobId: string): JobSnapshot | undefined {
    const entry = this.jobs.get(jobId);
    return entry ? snapshot(entry) : undefined;
  }

  /** Waiting jobs whose time has come and whose retry wait is over, oldest first. Jobs that cannot be read are never due. */
  public due(now: number): JobSnapshot[] {
    return [...this.jobs.values()]
      .filter(({ record, meta }) => meta !== undefined && isDue(record, now))
      .map(snapshot)
      .sort((a, b) => a.dueAt - b.dueAt);
  }

  // ---- changes --------------------------------------------------------------------------------------------------

  /** Adds a waiting job. The caps are checked inside the one-at-a-time section, so parallel requests cannot pass them. */
  public add(input: { readonly owner: string; readonly dueAt: number; readonly meta: NewMeta }): Promise<AddResult> {
    const name = normalizeOwner(input.owner);
    const meta = metaSchema.parse(input.meta);
    return this.mutate((): AddResult => {
      if ([...this.jobs.values()].filter(({ record }) => record.owner === name).length >= MAX_JOBS_PER_USER) return { ok: false, reason: 'user_limit' };
      if (this.jobs.size >= MAX_JOBS) return { ok: false, reason: 'total_limit' };
      const jobId = randomBytes(ID_BYTES).toString('base64url');
      const record: JobRecord = {
        id: jobId,
        owner: name,
        kind: meta.kind,
        dueAt: input.dueAt,
        createdAt: this.now(),
        status: 'waiting',
        attempts: 0,
        meta: this.crypto.seal(JSON.stringify(meta), metaContext({ id: jobId, owner: name })).toString('base64'),
      };
      const entry = { record, meta };
      this.jobs.set(jobId, entry);
      return { ok: true, job: snapshot(entry) };
    });
  }

  /** Marks a due job as being handled, on disk, before anything is done. */
  public markWorking(jobId: string): Promise<boolean> {
    return this.mutate(() => {
      const entry = this.jobs.get(jobId);
      if (entry?.record.status !== 'waiting' || entry.meta === undefined) return false;
      entry.record = { ...entry.record, status: 'working' };
      return true;
    });
  }

  /** Applies what the state machine decided for a job that was working. */
  public apply(jobId: string, plan: Plan): Promise<void> {
    return this.mutate(() => {
      const entry = this.jobs.get(jobId);
      if (entry?.record.status !== 'working') return;
      const { record } = entry;
      const stripped = { ...record };
      delete stripped.notBefore;
      switch (plan.do) {
        case 'remove':
          this.jobs.delete(jobId);
          return;
        case 'returned':
          entry.record = { ...stripped, status: plan.do, finishedAt: this.now() };
          return;
        case 'due':
          entry.record = { ...stripped, status: 'due', finishedAt: this.now() };
          if (plan.possibleReplyFrom !== undefined && entry.meta?.kind === 'followup') this.setMeta(entry, { ...entry.meta, possibleReplyFrom: plan.possibleReplyFrom });
          return;
        case 'retry':
          entry.record = { ...stripped, status: 'waiting', attempts: record.attempts + 1, notBefore: plan.notBefore };
          return;
        case 'hold':
          entry.record = { ...stripped, status: 'waiting', ...(plan.notBefore === undefined ? {} : { notBefore: plan.notBefore }) };
          return;
        case 'attention':
          entry.record = { ...stripped, status: 'attention', finishedAt: this.now() };
          this.setMeta(entry, { ...(entry.meta as JobMeta), error: plan.error.slice(0, MAX_ERROR_CHARS) });
          return;
      }
    });
  }

  /** Changes when a job is due and puts it back to waiting (snooze again, try again). Not for a job being handled, or a snooze that already returned. */
  public reschedule(user: string, jobId: string, dueAt: number): Promise<ChangeResult> {
    return this.change(user, jobId, (entry) => {
      const { status } = entry.record;
      if (status === 'working') return 'busy';
      if (status === 'returned' || entry.meta === undefined) return 'invalid';
      const next = { ...entry.record, status: 'waiting' as const, dueAt, attempts: 0 };
      delete next.notBefore;
      delete next.finishedAt;
      entry.record = next;
      if (entry.meta.error !== undefined || (entry.meta.kind === 'followup' && entry.meta.possibleReplyFrom !== undefined)) {
        const rest = { ...entry.meta };
        delete rest.error;
        if (rest.kind === 'followup') delete rest.possibleReplyFrom;
        this.setMeta(entry, rest);
      }
      return 'ok';
    });
  }

  /** A follow-up whose time has passed and for which the client found no reply (or only a possible one, from `possibleReplyFrom`): it is now due. */
  public markDue(user: string, jobId: string, now: number, possibleReplyFrom?: string): Promise<ChangeResult> {
    return this.change(user, jobId, (entry) => {
      if (entry.record.status === 'working') return 'busy';
      if (entry.record.kind !== 'followup' || entry.record.status === 'returned' || entry.meta === undefined || entry.record.dueAt > now) return 'invalid';
      const next = { ...entry.record, status: 'due' as const, finishedAt: now };
      delete next.notBefore;
      entry.record = next;
      if (possibleReplyFrom !== undefined && entry.meta.kind === 'followup') this.setMeta(entry, { ...entry.meta, possibleReplyFrom });
      return 'ok';
    });
  }

  /** Records where a snoozed message landed in the Snoozed folder, once the move is done. */
  public locate(user: string, jobId: string, messageUid: number): Promise<ChangeResult> {
    return this.change(user, jobId, (entry) => {
      if (entry.meta?.kind !== 'snooze' || entry.record.status === 'working') return 'invalid';
      this.setMeta(entry, { ...entry.meta, snoozed: { ...entry.meta.snoozed, uid: messageUid } });
      return 'ok';
    });
  }

  /** Cancels a job or dismisses a finished one. A job being handled right now cannot be removed. */
  public remove(user: string, jobId: string): Promise<'removed' | 'busy' | 'not_found'> {
    const name = normalizeOwner(user);
    return this.mutate(() => {
      const entry = this.jobs.get(jobId);
      if (entry?.record.owner !== name) return 'not_found' as const;
      if (entry.record.status === 'working') return 'busy' as const;
      this.jobs.delete(jobId);
      return 'removed' as const;
    });
  }

  /** Forgets finished jobs after their retention time, and jobs that cannot be read once their time is long past. */
  public async expire(now: number): Promise<void> {
    const doomed = [...this.jobs.values()].filter(({ record, meta }) => (meta === undefined ? now - record.dueAt > 7 * 86_400_000 && record.status !== 'working' : isExpired(record, now)));
    if (doomed.length === 0) return;
    await this.mutate(() => {
      for (const { record } of doomed) this.jobs.delete(record.id);
    });
  }

  // ---- internals ------------------------------------------------------------------------------------------------

  private change(user: string, jobId: string, apply: (entry: Entry) => 'ok' | 'busy' | 'invalid'): Promise<ChangeResult> {
    const name = normalizeOwner(user);
    return this.mutate((): ChangeResult => {
      const entry = this.jobs.get(jobId);
      if (entry?.record.owner !== name) return { result: 'not_found' };
      const result = apply(entry);
      return result === 'ok' ? { result, job: snapshot(entry) } : { result };
    });
  }

  private setMeta(entry: Entry, meta: JobMeta): void {
    entry.meta = meta;
    entry.record = { ...entry.record, meta: this.crypto.seal(JSON.stringify(meta), metaContext(entry.record)).toString('base64') };
  }

  /** Applies a change in memory and writes the file; undoes the change when it cannot be written. */
  private mutate<T>(change: () => T): Promise<T> {
    return this.run(async () => {
      const before = new Map([...this.jobs].map(([key, entry]) => [key, { record: entry.record, meta: entry.meta }]));
      try {
        const result = change();
        await this.persist();
        return result;
      } catch (error) {
        this.jobs = before;
        throw error;
      }
    });
  }

  private run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async persist(): Promise<void> {
    const file: z.infer<typeof fileSchema> = { version: FILE_VERSION, jobs: [...this.jobs.values()].map((entry) => entry.record) };
    await this.writeAtomic(this.indexPath(), Buffer.from(JSON.stringify(file)));
  }

  /** Writes a temp file next to the target (owner-only), flushes it, then renames it over the target. */
  private async writeAtomic(target: string, data: Buffer): Promise<void> {
    const temp = `${target}.${randomBytes(6).toString('hex')}${TEMP_SUFFIX}`;
    const handle = await open(temp, 'wx', FILE_MODE);
    try {
      await handle.writeFile(data);
      await handle.datasync();
    } catch (error) {
      await handle.close();
      await unlink(temp).catch(() => undefined);
      throw error;
    }
    await handle.close();
    try {
      await rename(temp, target);
    } catch (error) {
      await unlink(temp).catch(() => undefined);
      throw error;
    }
    const directory = await open(path.dirname(target), 'r').catch(() => undefined);
    await directory?.sync().catch(() => undefined);
    await directory?.close();
  }
}

function snapshot(entry: Entry): JobSnapshot {
  const { record } = entry;
  return {
    id: record.id,
    owner: record.owner,
    kind: record.kind,
    dueAt: record.dueAt,
    createdAt: record.createdAt,
    status: record.status,
    attempts: record.attempts,
    notBefore: record.notBefore,
    finishedAt: record.finishedAt,
    meta: entry.meta,
  };
}
