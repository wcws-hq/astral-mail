/* eslint-disable security/detect-non-literal-fs-filename -- every path here is the fixed startup directory plus a constant file name */
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { ConfigError } from './config.ts';
import { PROBLEM_CODES } from './import-log.ts';
import { normalizeOwner } from './schedule-store.ts';

const FILE_VERSION = 1;
const FILE_MODE = 0o600;
const DIRECTORY_MODE = 0o700;
const INDEX_FILE = 'imports.json';
const TEMP_SUFFIX = '.tmp';
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const ID_BYTES = 16;
/** Imports the whole server keeps (finished ones included). */
const MAX_RECORDS = 2_000;
/** Imports one person keeps; the oldest finished ones are dropped to make room. */
const MAX_RECORDS_PER_USER = 20;

const count = z.number().int().nonnegative();
const nullableCount = count.nullable();
const record = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
  owner: z.string().min(3).max(254),
  provider: z.string().min(1).max(32),
  providerName: z.string().min(1).max(100),
  /** The account at the provider. Not a secret; the password is never kept here. */
  account: z.string().min(1).max(255),
  state: z.enum(['waiting', 'running', 'finished', 'failed', 'cancelled']),
  /** mailcow's id of the sync job while the job (and the password inside it) exists there. */
  jobId: z.number().int().positive().optional(),
  /** mailcow's id of the sync source made for the job (mailcow 2026-11 and later). */
  sourceId: z.number().int().positive().optional(),
  startedAt: count,
  runningSince: count.optional(),
  finishedAt: count.optional(),
  removeWhenDone: z.boolean(),
  skippedFolders: count,
  foldersPlanned: count,
  /** Messages in the folders chosen, as the provider counted them when the import started; null when the copy is filtered by age. */
  expectedMessages: nullableCount,
  /** True when expectedMessages is exactly what will be copied; false when it is only an upper bound (cross-duplicates are skipped). */
  expectedExact: z.boolean(),
  /** The messages in the mailbox when the import started: what the live count is measured from. */
  baseline: count,
  summary: z.strictObject({ transferred: nullableCount, skipped: nullableCount, errors: nullableCount, durationSeconds: nullableCount, bytes: nullableCount, foldersDone: nullableCount, foldersTotal: nullableCount }).optional(),
  problem: z.strictObject({ code: z.enum(PROBLEM_CODES), evidence: z.string().max(240).nullable() }).optional(),
  /** Why the import was cancelled by someone else: the sync job vanished in mailcow. */
  removedInMailcow: z.boolean().optional(),
  /** Who started it, for the audit entry written when it ends. */
  client: z.strictObject({ browser: z.string().max(64), os: z.string().max(64), ip: z.string().max(64) }),
});
const fileSchema = z.strictObject({ version: z.literal(FILE_VERSION), imports: z.array(record).max(MAX_RECORDS) });

export type ImportRecord = z.infer<typeof record>;
/** A record as it is made: the store adds the id. */
export type NewImportRecord = Omit<ImportRecord, 'id'>;

class ImportStoreError extends ConfigError {}

export type AddResult = { readonly ok: true; readonly record: ImportRecord } | { readonly ok: false; readonly reason: 'total_limit' };

export interface ImportStoreOptions {
  readonly directory: string;
}

function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) return String(error.code);
  return 'unknown';
}

/**
 * The persistent list of imports: which mailcow sync job belongs to whom, and what is known about each. It is what lets a
 * restart (a deploy) pick up an import that is still running, and what keeps one person from ever touching another's job:
 * mailcow's sync jobs have no owner field of ours, so an id is only ever acted on when it is in this person's records.
 *
 * It lives in the schedule store's directory as `imports.json`, written like the other files there: a temp file with mode 0600,
 * flushed and renamed over the old one, one change at a time, and validated on start (a damaged or newer file stops the
 * container and is left untouched). It holds no password and no message: an account name, ids, counts and timestamps.
 */
export class ImportStore {
  private readonly records = new Map<string, ImportRecord>();
  private readonly directory: string;
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(options: ImportStoreOptions) {
    this.directory = options.directory;
  }

  public static async open(options: ImportStoreOptions): Promise<ImportStore> {
    const store = new ImportStore(options);
    try {
      await mkdir(options.directory, { recursive: true, mode: DIRECTORY_MODE });
      await chmod(options.directory, DIRECTORY_MODE);
    } catch (error) {
      throw new ImportStoreError(`SCHEDULE_STORE_PATH: cannot use the directory, is it writable? (${errorCode(error)})`);
    }
    let content: string | undefined;
    try {
      content = await readFile(store.indexPath(), 'utf8');
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw new ImportStoreError(`SCHEDULE_STORE_PATH: cannot read the imports file (${errorCode(error)})`);
    }
    if (content !== undefined) store.load(content);
    for (const name of await readdir(options.directory)) if (name.startsWith(INDEX_FILE) && name.endsWith(TEMP_SUFFIX)) await unlink(path.join(options.directory, name)).catch(() => undefined);
    return store;
  }

  private indexPath(): string {
    return path.join(this.directory, INDEX_FILE);
  }

  private load(content: string): void {
    if (content.length > MAX_FILE_BYTES) throw new ImportStoreError('SCHEDULE_STORE_PATH: the imports file is too large');
    let parsed: z.infer<typeof fileSchema>;
    try {
      parsed = fileSchema.parse(JSON.parse(content));
    } catch {
      throw new ImportStoreError('SCHEDULE_STORE_PATH: the imports file is not valid or is from a newer version. Fix or remove it; it was not changed.');
    }
    for (const entry of parsed.imports) {
      if (this.records.has(entry.id) || entry.owner !== normalizeOwner(entry.owner)) {
        throw new ImportStoreError('SCHEDULE_STORE_PATH: the imports file lists an import twice or has an owner that is not normalised');
      }
      this.records.set(entry.id, entry);
    }
  }

  // ---- reads ----------------------------------------------------------------------------------------------------

  /** One person's imports, newest first. */
  public forOwner(owner: string): ImportRecord[] {
    const name = normalizeOwner(owner);
    return [...this.records.values()].filter((entry) => entry.owner === name).sort((a, b) => b.startedAt - a.startedAt);
  }

  /** The import `id` when it belongs to `owner`; another person's id is not found. */
  public get(owner: string, id: string): ImportRecord | undefined {
    const entry = this.records.get(id);
    return entry?.owner === normalizeOwner(owner) ? entry : undefined;
  }

  /**
   * The imports the background loop has to look at: those still waiting for or running in mailcow, and finished ones whose saved
   * connection should be removed but still is there (the removal failed earlier and is tried again).
   */
  public following(): ImportRecord[] {
    return [...this.records.values()].filter((entry) => entry.state === 'waiting' || entry.state === 'running' || (entry.removeWhenDone && entry.jobId !== undefined));
  }

  // ---- changes --------------------------------------------------------------------------------------------------

  /** Adds an import and makes room by dropping the owner's oldest finished ones. The caller checks the per-person limit of running ones. */
  public add(input: NewImportRecord): Promise<AddResult> {
    return this.mutate((): AddResult => {
      const owner = normalizeOwner(input.owner);
      const own = [...this.records.values()].filter((entry) => entry.owner === owner).sort((a, b) => a.startedAt - b.startedAt);
      const droppable = own.filter((entry) => entry.state !== 'waiting' && entry.state !== 'running' && entry.jobId === undefined);
      for (const old of droppable.slice(0, Math.max(0, own.length + 1 - MAX_RECORDS_PER_USER))) this.records.delete(old.id);
      if (this.records.size >= MAX_RECORDS) return { ok: false, reason: 'total_limit' };
      const added: ImportRecord = { ...input, owner, id: randomBytes(ID_BYTES).toString('base64url') };
      this.records.set(added.id, added);
      return { ok: true, record: added };
    });
  }

  /** Replaces the changed fields of an import. Fields set to undefined are removed. Returns the new record, or undefined when it is gone. */
  public update(id: string, changes: Partial<NewImportRecord>): Promise<ImportRecord | undefined> {
    return this.mutate(() => {
      const current = this.records.get(id);
      if (!current) return undefined;
      const next = Object.fromEntries(Object.entries({ ...current, ...changes }).filter(([, value]) => value !== undefined));
      const updated = record.parse(next);
      this.records.set(id, updated);
      return updated;
    });
  }

  /** Forgets an import. */
  public remove(id: string): Promise<boolean> {
    return this.mutate(() => this.records.delete(id));
  }

  /** Runs one change at a time and writes the file after it. A change whose write fails is undone, so memory and disk agree. */
  private mutate<T>(change: () => T): Promise<T> {
    const result = this.queue.then(async () => {
      const before = new Map(this.records);
      try {
        const value = change();
        await this.persist();
        return value;
      } catch (error) {
        this.records.clear();
        for (const [key, value] of before) this.records.set(key, value);
        throw error;
      }
    });
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async persist(): Promise<void> {
    const content = JSON.stringify({ version: FILE_VERSION, imports: [...this.records.values()] });
    const temporary = `${this.indexPath()}.${randomBytes(4).toString('hex')}${TEMP_SUFFIX}`;
    try {
      await writeFile(temporary, content, { mode: FILE_MODE });
      await rename(temporary, this.indexPath());
    } catch (error) {
      await unlink(temporary).catch(() => undefined);
      throw error;
    }
  }
}
