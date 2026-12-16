/* eslint-disable security/detect-non-literal-fs-filename -- every path here is the fixed startup directory plus a validated record id */
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, open, readdir, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { ConfigError } from './config.ts';
import type { ScheduleCrypto } from './schedule-crypto.ts';

const FILE_VERSION = 1;
const FILE_MODE = 0o600;
const DIRECTORY_MODE = 0o700;
const INDEX_FILE = 'queue.json';
const BLOB_DIRECTORY = 'blobs';
const BLOB_SUFFIX = '.msg';
const TEMP_SUFFIX = '.tmp';
const MAX_INDEX_BYTES = 64 * 1024 * 1024;
const ID_BYTES = 16;
const MAX_JOBS = 5000;
/** Recipients of one message (200) plus the optional copy to self. */
const MAX_ADDRESSES = 201;
/** One owner may hold at most this share of the queue's bytes, so a single mailbox cannot fill it for everyone. */
const USER_BYTE_SHARE = 5;
const MAX_FIELD_CHARS = 998;
const MAX_ERROR_CHARS = 400;
const MAX_APP_NAME_CHARS = 255;
/** App passwords awaiting deletion in mailcow, per person. */
const MAX_PENDING_REVOCATIONS = 10;
/** Sanity bound on the list of people who turned automatic background access off, checked when the index is read. */
const MAX_AUTO_SETUP_OPT_OUTS = 1_000_000;
/** Finished jobs stay listed this long. */
export const FINISHED_RETENTION_MS = 24 * 3_600_000;
/** Finished jobs kept per person, newest first, so a run of failures cannot grow the list without bound. */
export const MAX_FINISHED_PER_USER = 50;

export const JOB_NOT_SENT_RESTART = 'The server restarted while this message was being sent, so it is not certain it was sent. Check Sent before sending it again.';
const MESSAGE_LOST = 'The stored message is missing, so it was not sent. Schedule it again from the draft.';

type JobStatus = 'pending' | 'sending' | 'sent' | 'failed';
/** What happened to the copy for the Sent folder after a successful send. */
type CopyOutcome = 'filed' | 'not_filed' | 'skipped';
export type ImapState = 'ok' | 'rejected' | 'unreachable' | 'not_configured';

const address = z.string().min(1).max(MAX_FIELD_CHARS);
const draftRef = z.strictObject({
  accountId: z.string().regex(/^\d{1,3}$/),
  folder: z.string().min(1).max(512),
  uid: z.number().int().positive(),
  draftId: z.string().min(1).max(128),
  /** The validated draft message path (Mail/<account>/<folder...>/<uid>); absent in older queues. */
  path: z.string().min(1).max(2048).optional(),
});
const metaSchema = z.strictObject({
  summary: z.strictObject({ to: z.array(address).max(MAX_ADDRESSES), subject: z.string().max(MAX_FIELD_CHARS) }),
  draft: draftRef.optional(),
  envelope: z.strictObject({ from: address, to: z.array(address).min(1).max(MAX_ADDRESSES) }).optional(),
  sentFolder: z.string().min(1).max(512).optional(),
  error: z.string().max(MAX_ERROR_CHARS).optional(),
  /** Something worth knowing about a message that was sent, for example a recipient the server refused. */
  note: z.string().max(MAX_ERROR_CHARS).optional(),
});
export type JobMeta = z.infer<typeof metaSchema>;

const id = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);
const owner = z.string().min(3).max(254);
const base64 = z.string().min(1).max(MAX_INDEX_BYTES);
const jobRecord = z.strictObject({
  id,
  owner,
  sendAt: z.number().int().nonnegative(),
  createdAt: z.number().int().nonnegative(),
  status: z.enum(['pending', 'sending', 'sent', 'failed']),
  attempts: z.number().int().min(0).max(100),
  notBefore: z.number().int().nonnegative().optional(),
  delivered: z.boolean(),
  size: z.number().int().nonnegative(),
  finishedAt: z.number().int().nonnegative().optional(),
  copy: z.enum(['filed', 'not_filed', 'skipped']).optional(),
  meta: base64,
});
/** The app password this server created in mailcow, so it can be revoked there. Names and ids are not secret. */
const managedRef = z.strictObject({ name: z.string().min(1).max(MAX_APP_NAME_CHARS), id: z.number().int().positive().optional() });
/** An app password in mailcow that must be deleted but has not been yet (or may exist because a creation was cut short). */
const pendingRecord = z.strictObject({
  name: z.string().min(1).max(MAX_APP_NAME_CHARS),
  id: z.number().int().positive().optional(),
  at: z.number().int().nonnegative(),
  attempts: z.number().int().nonnegative().max(1_000_000),
  error: z.string().max(40).optional(),
});
const credentialRecord = z.strictObject({
  sealed: base64,
  createdAt: z.number().int().nonnegative(),
  imap: z.enum(['ok', 'rejected', 'unreachable', 'not_configured']),
  copyToSelf: z.boolean(),
  rejected: z.boolean(),
  managed: managedRef.optional(),
});
const fileSchema = z.strictObject({
  version: z.literal(FILE_VERSION),
  credentials: z.record(owner, credentialRecord),
  pending: z.record(owner, z.array(pendingRecord).max(MAX_PENDING_REVOCATIONS * 5)).optional(),
  autoSetupOff: z.array(owner).max(MAX_AUTO_SETUP_OPT_OUTS).optional(),
  jobs: z.array(jobRecord).max(MAX_JOBS),
});
type JobRecord = z.infer<typeof jobRecord>;
type CredentialRecord = z.infer<typeof credentialRecord>;
export type ManagedRef = z.infer<typeof managedRef>;
export type PendingRevocation = z.infer<typeof pendingRecord>;

export class ScheduleStoreError extends ConfigError {}

export interface StoreLimits {
  readonly maxPendingPerUser: number;
  readonly maxPendingTotal: number;
  readonly maxMessageBytes: number;
  readonly maxTotalBytes: number;
}

export interface JobSnapshot {
  readonly id: string;
  readonly owner: string;
  readonly sendAt: number;
  readonly createdAt: number;
  readonly status: JobStatus;
  readonly attempts: number;
  readonly notBefore: number | undefined;
  /** The mail server accepted the message; only the Sent copy may still be outstanding. */
  readonly delivered: boolean;
  readonly size: number;
  readonly finishedAt: number | undefined;
  readonly copy: CopyOutcome | undefined;
  /** Undefined when the record cannot be decrypted (a different key, or damage): the job "needs attention". */
  readonly meta: JobMeta | undefined;
}

export interface CredentialInfo {
  readonly createdAt: number;
  readonly imap: ImapState;
  readonly copyToSelf: boolean;
  /** The mail server refused this app password when it was last used. */
  readonly rejected: boolean;
  /** False when the stored password cannot be decrypted (a different key, or damage). */
  readonly readable: boolean;
  /** Set when this server created the app password in mailcow itself (rather than the person pasting one). */
  readonly managed?: ManagedRef | undefined;
}

export interface NewJob {
  readonly owner: string;
  readonly sendAt: number;
  readonly meta: JobMeta;
  readonly message: Buffer;
}

export type AddResult = { readonly ok: true; readonly job: JobSnapshot } | { readonly ok: false; readonly reason: 'user_limit' | 'total_limit' | 'too_large' };

export type FinishOutcome =
  | { readonly status: 'sent'; readonly copy: CopyOutcome; readonly note?: string }
  | { readonly status: 'failed'; readonly error: string };

interface Entry {
  record: JobRecord;
  meta: JobMeta | undefined;
}

interface State {
  credentials: Map<string, CredentialRecord>;
  pending: Map<string, PendingRevocation[]>;
  autoSetupOff: Set<string>;
  jobs: Map<string, Entry>;
}

export interface StoreOptions {
  readonly directory: string;
  readonly crypto: ScheduleCrypto;
  readonly limits: StoreLimits;
  readonly now?: () => number;
}

function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) return String(error.code);
  return 'unknown';
}

const blobContext = (job: { id: string; owner: string }): string => `message/${job.id}/${job.owner}`;
const metaContext = (job: { id: string; owner: string }): string => `meta/${job.id}/${job.owner}`;
const credentialContext = (user: string): string => `credential/${user}`;

/** One normalised address is one account. */
export function normalizeOwner(username: string): string {
  return username.trim().toLowerCase();
}

/**
 * The persistent, encrypted outbound queue.
 *
 * Layout inside the directory: `queue.json` (an index: who, when, status, sizes, plus sealed details) and
 * `blobs/<id>.msg` (one sealed RFC 5322 message per queued job). Recipients, subject, the draft reference and error
 * texts live in a sealed record per job; app passwords are sealed per owner; message bytes are sealed per file. All of it
 * is AES-256-GCM with a fresh nonce per record, bound to its id and owner (see ScheduleCrypto). What stays readable on the
 * volume is the mailbox address of each owner, send times, sizes, statuses and counts.
 *
 * Writes: a message file is written (temp file, flush, rename) before the index that mentions it; the index is rewritten
 * the same way, so a crash leaves either the old or the new state. Changes run one at a time; a change that cannot be
 * written is undone in memory. Run a single replica: two processes would overwrite each other's index.
 */
export class ScheduleStore {
  private state: State = { credentials: new Map(), pending: new Map(), autoSetupOff: new Set(), jobs: new Map() };
  private readonly directory: string;
  private readonly crypto: ScheduleCrypto;
  private readonly limits: StoreLimits;
  private readonly now: () => number;
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(options: StoreOptions) {
    this.directory = options.directory;
    this.crypto = options.crypto;
    this.limits = options.limits;
    this.now = options.now ?? Date.now;
  }

  /**
   * Opens the directory (created with owner-only access), validates the index and recovers from a crash: a job that was
   * "sending" is never retried, and message files nobody refers to are removed. Fails, without changing anything, when the
   * directory is not writable or the index is damaged or from a newer version.
   */
  public static async open(options: StoreOptions): Promise<ScheduleStore> {
    const store = new ScheduleStore(options);
    try {
      await mkdir(path.join(options.directory, BLOB_DIRECTORY), { recursive: true, mode: DIRECTORY_MODE });
      await chmod(options.directory, DIRECTORY_MODE);
      await chmod(path.join(options.directory, BLOB_DIRECTORY), DIRECTORY_MODE);
    } catch (error) {
      throw new ScheduleStoreError(`SCHEDULE_STORE_PATH: cannot use the directory, is it writable? (${errorCode(error)})`);
    }
    let text: string | undefined;
    try {
      text = await readFile(store.indexPath(), 'utf8');
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw new ScheduleStoreError(`SCHEDULE_STORE_PATH: cannot read the queue file (${errorCode(error)})`);
    }
    if (text !== undefined) store.load(text);
    await store.recover();
    return store;
  }

  private indexPath(): string {
    return path.join(this.directory, INDEX_FILE);
  }

  private blobPath(jobId: string): string {
    return path.join(this.directory, BLOB_DIRECTORY, `${jobId}${BLOB_SUFFIX}`);
  }

  private load(text: string): void {
    if (text.length > MAX_INDEX_BYTES) throw new ScheduleStoreError('SCHEDULE_STORE_PATH: the queue file is too large');
    let parsed: z.infer<typeof fileSchema>;
    try {
      parsed = fileSchema.parse(JSON.parse(text));
    } catch {
      throw new ScheduleStoreError('SCHEDULE_STORE_PATH: the queue file is not valid or is from a newer version. Fix or remove it; it was not changed.');
    }
    for (const [name, record] of Object.entries(parsed.credentials)) {
      if (name !== normalizeOwner(name)) throw new ScheduleStoreError('SCHEDULE_STORE_PATH: the queue file has an owner that is not normalised');
      this.state.credentials.set(name, record);
    }
    for (const [name, entries] of Object.entries(parsed.pending ?? {})) {
      if (name !== normalizeOwner(name)) throw new ScheduleStoreError('SCHEDULE_STORE_PATH: the queue file has an owner that is not normalised');
      if (entries.length > 0) this.state.pending.set(name, entries);
    }
    for (const name of parsed.autoSetupOff ?? []) {
      if (name !== normalizeOwner(name)) throw new ScheduleStoreError('SCHEDULE_STORE_PATH: the queue file has an owner that is not normalised');
      this.state.autoSetupOff.add(name);
    }
    for (const record of parsed.jobs) {
      if (this.state.jobs.has(record.id) || record.owner !== normalizeOwner(record.owner)) {
        throw new ScheduleStoreError('SCHEDULE_STORE_PATH: the queue file lists a job twice or has an owner that is not normalised');
      }
      this.state.jobs.set(record.id, { record, meta: this.openMeta(record) });
    }
  }

  private openMeta(record: JobRecord): JobMeta | undefined {
    try {
      return metaSchema.parse(JSON.parse(this.crypto.open(Buffer.from(record.meta, 'base64'), metaContext(record)).toString('utf8')));
    } catch {
      return undefined;
    }
  }

  private async recover(): Promise<void> {
    let changed = false;
    const referenced = new Set<string>();
    for (const entry of this.state.jobs.values()) {
      const { record } = entry;
      if (record.status === 'sending') {
        // Whether the mail server took the message is unknown, so it is never sent again. After a confirmed delivery only the Sent copy was lost.
        if (record.delivered) this.settle(entry, { status: 'sent', copy: 'not_filed' });
        else this.settle(entry, { status: 'failed', error: JOB_NOT_SENT_RESTART });
        changed = true;
      }
      if (record.status === 'pending') referenced.add(record.id);
    }
    for (const entry of this.state.jobs.values()) {
      if (entry.record.status === 'pending' && !(await this.blobExists(entry.record.id))) {
        this.settle(entry, { status: 'failed', error: MESSAGE_LOST });
        referenced.delete(entry.record.id);
        changed = true;
      }
    }
    const directory = path.join(this.directory, BLOB_DIRECTORY);
    for (const name of await readdir(directory)) {
      const jobId = name.endsWith(BLOB_SUFFIX) ? name.slice(0, -BLOB_SUFFIX.length) : undefined;
      if (jobId === undefined || !referenced.has(jobId)) await unlink(path.join(directory, name)).catch(() => undefined);
    }
    for (const name of await readdir(this.directory)) if (name.endsWith(TEMP_SUFFIX)) await unlink(path.join(this.directory, name)).catch(() => undefined);
    if (changed || this.state.jobs.size > 0 || this.state.credentials.size > 0 || this.state.pending.size > 0 || this.state.autoSetupOff.size > 0) await this.persist();
    else if (!(await this.indexExists())) await this.persist();
  }

  private async indexExists(): Promise<boolean> {
    return readFile(this.indexPath()).then(
      () => true,
      () => false,
    );
  }

  private blobExists(jobId: string): Promise<boolean> {
    return readFile(this.blobPath(jobId)).then(
      () => true,
      () => false,
    );
  }

  // ---- reads ----------------------------------------------------------------------------------------------------

  public credential(user: string): CredentialInfo | undefined {
    const name = normalizeOwner(user);
    const record = this.state.credentials.get(name);
    if (!record) return undefined;
    return {
      createdAt: record.createdAt,
      imap: record.imap,
      copyToSelf: record.copyToSelf,
      rejected: record.rejected,
      readable: this.crypto.hasKeyOf(Buffer.from(record.sealed, 'base64')) && this.readPassword(name) !== undefined,
      managed: record.managed,
    };
  }

  /** App passwords of this person that still have to be deleted in mailcow. */
  public pendingRevocations(user: string): readonly PendingRevocation[] {
    return this.state.pending.get(normalizeOwner(user)) ?? [];
  }

  /** Everyone who has an app password waiting to be deleted in mailcow. */
  public usersWithPendingRevocations(): string[] {
    return [...this.state.pending.keys()];
  }

  /** Whether this person turned automatic background access off for their mailbox. */
  public autoSetupOptedOut(user: string): boolean {
    return this.state.autoSetupOff.has(normalizeOwner(user));
  }

  /** The stored app password, or undefined when there is none or it cannot be decrypted. Never log the result. */
  public readPassword(user: string): string | undefined {
    const name = normalizeOwner(user);
    const record = this.state.credentials.get(name);
    if (!record) return undefined;
    try {
      const parsed = z.strictObject({ password: z.string().min(1) }).parse(JSON.parse(this.crypto.open(Buffer.from(record.sealed, 'base64'), credentialContext(name)).toString('utf8')));
      return parsed.password;
    } catch {
      return undefined;
    }
  }

  public jobsFor(user: string): JobSnapshot[] {
    const name = normalizeOwner(user);
    return [...this.state.jobs.values()].filter((entry) => entry.record.owner === name).map(snapshot);
  }

  public job(jobId: string): JobSnapshot | undefined {
    const entry = this.state.jobs.get(jobId);
    return entry ? snapshot(entry) : undefined;
  }

  public pendingFor(user: string): JobSnapshot[] {
    return this.jobsFor(user).filter((job) => job.status === 'pending' || job.status === 'sending');
  }

  public get maxPendingPerUser(): number {
    return this.limits.maxPendingPerUser;
  }

  /** Most bytes one owner may have queued: a fifth of the total, but never less than one largest message. */
  public get maxUserBytes(): number {
    return Math.max(Math.floor(this.limits.maxTotalBytes / USER_BYTE_SHARE), this.limits.maxMessageBytes);
  }

  public pendingBytesFor(user: string): number {
    return this.pendingFor(user).reduce((sum, job) => sum + job.size, 0);
  }

  /** Pending jobs whose send time has come and whose retry delay is over, oldest first. */
  public due(now: number): JobSnapshot[] {
    return [...this.state.jobs.values()]
      .filter(({ record, meta }) => record.status === 'pending' && meta !== undefined && record.sendAt <= now && (record.notBefore ?? 0) <= now)
      .map(snapshot)
      .sort((a, b) => a.sendAt - b.sendAt);
  }

  /** The sealed message of a queued job, decrypted. Undefined when missing or unreadable. */
  public async readMessage(jobId: string): Promise<Buffer | undefined> {
    const entry = this.state.jobs.get(jobId);
    if (!entry) return undefined;
    try {
      return this.crypto.open(await readFile(this.blobPath(jobId)), blobContext(entry.record));
    } catch {
      return undefined;
    }
  }

  // ---- changes --------------------------------------------------------------------------------------------------

  /**
   * Stores the app password. `managed` says that this server created it in mailcow. An earlier app password of that kind
   * that this replaces is queued for deletion in the same write, so it is never forgotten, and the queue entry written
   * before this one was created is settled.
   */
  public putCredential(user: string, password: string, imap: ImapState, managed?: ManagedRef): Promise<void> {
    const name = normalizeOwner(user);
    return this.mutate(() => {
      const previous = this.state.credentials.get(name);
      if (previous?.managed && previous.managed.name !== managed?.name) this.queueRevocation(name, previous.managed);
      if (managed) this.dropPending(name, managed.name);
      this.state.credentials.set(name, {
        sealed: this.crypto.seal(JSON.stringify({ password }), credentialContext(name)).toString('base64'),
        createdAt: this.now(),
        imap,
        copyToSelf: previous?.copyToSelf ?? false,
        rejected: false,
        ...(managed ? { managed } : {}),
      });
    });
  }

  /**
   * Remembers (or forgets) that this person does not want the app password set up automatically when they sign in. Kept in the
   * index with the credentials, so it survives restarts and applies on every device.
   */
  public setAutoSetupOptOut(user: string, optedOut: boolean): Promise<void> {
    const name = normalizeOwner(user);
    return this.mutate(() => {
      if (optedOut) this.state.autoSetupOff.add(name);
      else this.state.autoSetupOff.delete(name);
    });
  }

  /** Records that an app password named `ref.name` may exist in mailcow and has to be deleted. Returns false when the person already has too many waiting. */
  public addPendingRevocation(user: string, ref: ManagedRef): Promise<boolean> {
    const name = normalizeOwner(user);
    return this.mutate(() => {
      const entries = this.state.pending.get(name) ?? [];
      if (entries.some((entry) => entry.name === ref.name)) return true;
      if (entries.length >= MAX_PENDING_REVOCATIONS) return false;
      this.queueRevocation(name, ref);
      return true;
    });
  }

  /** Forgets a waiting deletion once mailcow no longer has the app password. */
  public settlePendingRevocation(user: string, appName: string): Promise<void> {
    const name = normalizeOwner(user);
    return this.mutate(() => {
      this.dropPending(name, appName);
    });
  }

  /** Notes a failed attempt to delete a waiting app password. */
  public notePendingFailure(user: string, appName: string, error: string): Promise<void> {
    const name = normalizeOwner(user);
    return this.mutate(() => {
      const entries = this.state.pending.get(name);
      if (!entries) return;
      this.state.pending.set(
        name,
        entries.map((entry) => (entry.name === appName ? { ...entry, attempts: Math.min(entry.attempts + 1, 1_000_000), error: error.slice(0, 40) } : entry)),
      );
    });
  }

  private queueRevocation(user: string, ref: ManagedRef): void {
    const entries = this.state.pending.get(user) ?? [];
    if (entries.some((entry) => entry.name === ref.name)) return;
    this.state.pending.set(user, [...entries, { name: ref.name, ...(ref.id === undefined ? {} : { id: ref.id }), at: this.now(), attempts: 0 }]);
  }

  private dropPending(user: string, appName: string): void {
    const kept = (this.state.pending.get(user) ?? []).filter((entry) => entry.name !== appName);
    if (kept.length === 0) this.state.pending.delete(user);
    else this.state.pending.set(user, kept);
  }

  public updateCredential(user: string, patch: { copyToSelf?: boolean; rejected?: boolean; imap?: ImapState }): Promise<boolean> {
    const name = normalizeOwner(user);
    return this.mutate(() => {
      const record = this.state.credentials.get(name);
      if (!record) return false;
      this.state.credentials.set(name, { ...record, ...patch });
      return true;
    });
  }

  /** Removes the app password. Returns how many pending jobs of the owner were failed because they can no longer be sent. */
  public removeCredential(user: string, reason: string): Promise<number> {
    const name = normalizeOwner(user);
    return this.mutate(() => {
      const removed = this.state.credentials.get(name);
      if (removed?.managed) this.queueRevocation(name, removed.managed);
      this.state.credentials.delete(name);
      let failed = 0;
      for (const entry of this.state.jobs.values()) {
        if (entry.record.owner === name && entry.record.status === 'pending') {
          this.settle(entry, { status: 'failed', error: reason });
          failed += 1;
        }
      }
      return failed;
    }).then(async (failed) => {
      await this.deleteSettledBlobs();
      return failed;
    });
  }

  /**
   * Queues a message. The caps are checked here, inside the one-at-a-time section, so parallel requests cannot all pass
   * them: pending jobs per owner, pending jobs overall, size of one message and bytes held overall.
   */
  public add(input: NewJob): Promise<AddResult> {
    if (input.message.length > this.limits.maxMessageBytes) return Promise.resolve({ ok: false, reason: 'too_large' });
    const name = normalizeOwner(input.owner);
    return this.run(async (): Promise<AddResult> => {
      let own = 0;
      let total = 0;
      let bytes = 0;
      let ownBytes = 0;
      for (const { record } of this.state.jobs.values()) {
        if (record.status !== 'pending' && record.status !== 'sending') continue;
        total += 1;
        bytes += record.size;
        if (record.owner === name) {
          own += 1;
          ownBytes += record.size;
        }
      }
      if (own >= this.limits.maxPendingPerUser || ownBytes + input.message.length > this.maxUserBytes) return { ok: false, reason: 'user_limit' };
      if (total >= this.limits.maxPendingTotal || bytes + input.message.length > this.limits.maxTotalBytes || this.state.jobs.size >= MAX_JOBS - 1) {
        return { ok: false, reason: 'total_limit' };
      }
      this.trimFinished(name);
      const jobId = randomBytes(ID_BYTES).toString('base64url');
      const context = { id: jobId, owner: name };
      const record: JobRecord = {
        id: jobId,
        owner: name,
        sendAt: input.sendAt,
        createdAt: this.now(),
        status: 'pending',
        attempts: 0,
        delivered: false,
        size: input.message.length,
        meta: this.crypto.seal(JSON.stringify(input.meta), metaContext(context)).toString('base64'),
      };
      await this.writeAtomic(this.blobPath(jobId), this.crypto.seal(input.message, blobContext(context)));
      const before = this.checkpoint();
      this.state.jobs.set(jobId, { record, meta: input.meta });
      try {
        await this.persist();
      } catch (error) {
        this.state = before;
        await unlink(this.blobPath(jobId)).catch(() => undefined);
        throw error;
      }
      return { ok: true, job: snapshot({ record, meta: input.meta }) };
    });
  }

  /** Marks the job as being sent and writes that to disk before anything is sent, so a crash can never lead to a second send. */
  public markSending(jobId: string): Promise<boolean> {
    return this.mutate(() => {
      const entry = this.state.jobs.get(jobId);
      if (entry?.record.status !== 'pending') return false;
      entry.record = { ...entry.record, status: 'sending' };
      return true;
    });
  }

  /** Puts a job back to wait after a failure that is known to have sent nothing. */
  public retryLater(jobId: string, notBefore: number): Promise<void> {
    return this.mutate(() => {
      const entry = this.state.jobs.get(jobId);
      if (entry?.record.status !== 'sending') return;
      entry.record = { ...entry.record, status: 'pending', attempts: entry.record.attempts + 1, notBefore };
    });
  }

  /** Records that the mail server accepted the message. From here on the job is never sent again, whatever happens next. */
  public markDelivered(jobId: string): Promise<void> {
    return this.mutate(() => {
      const entry = this.state.jobs.get(jobId);
      if (entry?.record.status === 'sending') entry.record = { ...entry.record, delivered: true };
    });
  }

  /** Ends the job: keeps only a small summary for the history list and deletes the stored message. */
  public async finish(jobId: string, outcome: FinishOutcome): Promise<void> {
    await this.mutate(() => {
      const entry = this.state.jobs.get(jobId);
      if (entry && (entry.record.status === 'sending' || entry.record.status === 'pending')) this.settle(entry, outcome);
    });
    await this.deleteSettledBlobs();
  }

  /** Cancels a pending job or dismisses a finished one. A job being sent right now cannot be removed. */
  public async remove(user: string, jobId: string): Promise<'removed' | 'busy' | 'not_found'> {
    const name = normalizeOwner(user);
    const result = await this.mutate(() => {
      const entry = this.state.jobs.get(jobId);
      if (entry?.record.owner !== name) return 'not_found' as const;
      if (entry.record.status === 'sending') return 'busy' as const;
      this.state.jobs.delete(jobId);
      return 'removed' as const;
    });
    if (result === 'removed') await unlink(this.blobPath(jobId)).catch(() => undefined);
    return result;
  }

  /** Forgets finished jobs after the retention period and anything that can never be sent (unreadable) once it is that old. */
  public async expire(now: number): Promise<void> {
    const doomed = [...this.state.jobs.values()].filter(({ record, meta }) => {
      if (record.status === 'sent' || record.status === 'failed') return now - (record.finishedAt ?? record.sendAt) > FINISHED_RETENTION_MS;
      return meta === undefined && record.status !== 'sending' && now - record.sendAt > FINISHED_RETENTION_MS;
    });
    if (doomed.length === 0) return;
    await this.mutate(() => {
      for (const { record } of doomed) this.state.jobs.delete(record.id);
    });
    await Promise.all(doomed.map(({ record }) => unlink(this.blobPath(record.id)).catch(() => undefined)));
  }

  // ---- internals ------------------------------------------------------------------------------------------------

  /** Turns a job into a finished one in memory; the caller persists. Drops everything that is not the summary. */
  private settle(entry: Entry, outcome: FinishOutcome): void {
    const finishedAt = this.now();
    const { record } = entry;
    const next: JobRecord = { ...record, status: outcome.status, finishedAt, delivered: record.delivered || outcome.status === 'sent' };
    delete next.notBefore;
    if (outcome.status === 'sent') next.copy = outcome.copy;
    if (entry.meta) {
      const meta: JobMeta = {
        summary: entry.meta.summary,
        ...(entry.meta.draft ? { draft: entry.meta.draft } : {}),
        ...(outcome.status === 'failed' ? { error: outcome.error.slice(0, MAX_ERROR_CHARS) } : {}),
        ...(outcome.status === 'sent' && outcome.note ? { note: outcome.note.slice(0, MAX_ERROR_CHARS) } : {}),
      };
      next.meta = this.crypto.seal(JSON.stringify(meta), metaContext(record)).toString('base64');
      entry.meta = meta;
    }
    entry.record = next;
  }

  private async deleteSettledBlobs(): Promise<void> {
    const directory = path.join(this.directory, BLOB_DIRECTORY);
    const keep = new Set([...this.state.jobs.values()].filter(({ record }) => record.status === 'pending' || record.status === 'sending').map(({ record }) => `${record.id}${BLOB_SUFFIX}`));
    await this.run(async () => {
      for (const name of await readdir(directory)) if (!keep.has(name)) await unlink(path.join(directory, name)).catch(() => undefined);
    });
  }

  private trimFinished(user: string): void {
    const finished = [...this.state.jobs.values()]
      .filter(({ record }) => record.owner === user && (record.status === 'sent' || record.status === 'failed'))
      .sort((a, b) => (a.record.finishedAt ?? 0) - (b.record.finishedAt ?? 0));
    for (const { record } of finished.slice(0, Math.max(0, finished.length - (MAX_FINISHED_PER_USER - 1)))) this.state.jobs.delete(record.id);
  }

  private checkpoint(): State {
    return {
      credentials: new Map(this.state.credentials),
      pending: new Map(this.state.pending),
      autoSetupOff: new Set(this.state.autoSetupOff),
      jobs: new Map([...this.state.jobs].map(([key, entry]) => [key, { record: entry.record, meta: entry.meta }])),
    };
  }

  /** Applies a change in memory and writes the index; undoes the change when it cannot be written. */
  private mutate<T>(change: () => T | Promise<T>): Promise<T> {
    return this.run(async () => {
      const before = this.checkpoint();
      try {
        const result = await change();
        await this.persist();
        return result;
      } catch (error) {
        this.state = before;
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
    const file: z.infer<typeof fileSchema> = {
      version: FILE_VERSION,
      credentials: Object.fromEntries(this.state.credentials),
      ...(this.state.pending.size > 0 ? { pending: Object.fromEntries(this.state.pending) } : {}),
      ...(this.state.autoSetupOff.size > 0 ? { autoSetupOff: [...this.state.autoSetupOff] } : {}),
      jobs: [...this.state.jobs.values()].map((entry) => entry.record),
    };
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
    sendAt: record.sendAt,
    createdAt: record.createdAt,
    status: record.status,
    attempts: record.attempts,
    notBefore: record.notBefore,
    delivered: record.delivered,
    size: record.size,
    finishedAt: record.finishedAt,
    copy: record.copy,
    meta: entry.meta,
  };
}
