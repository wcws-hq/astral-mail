/* eslint-disable security/detect-non-literal-fs-filename -- the only path here is the fixed startup file MOBILE_RESUME_STORE_PATH */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, readFile } from 'node:fs/promises';
import { z } from 'zod';
import { ConfigError } from './config.ts';
import { FILE_MODE, removeLeftoverTemps, writeAtomic } from './mobile-file.ts';
import type { ScheduleCrypto } from './schedule-crypto.ts';
import { normalizeOwner } from './schedule-store.ts';

const DAY_MS = 86_400_000;
/** However often a phone is used, it signs in again after this long. */
export const ABSOLUTE_RESUME_DAYS = 180;
const MAX_RESUME_RECORDS = 5000;
const FILE_VERSION = 1;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const TOKEN_BYTES = 32;
const MAX_COOKIES = 20;
const MAX_COOKIE_CHARS = 4096;

const digest = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const stored = z.strictObject({
  owner: z.string().min(3).max(254),
  tokenHash: digest,
  /** The hash of the token this one replaced. Presenting it again means the token was copied. */
  previousHash: digest.optional(),
  displayName: z.string().max(254),
  createdAt: z.number().int().nonnegative(),
  lastResumedAt: z.number().int().nonnegative().nullable(),
  expiresAt: z.number().int().nonnegative(),
  absoluteExpiresAt: z.number().int().nonnegative(),
  /** The mailcow cookie jar, sealed (AES-256-GCM) and bound to the owner and the phone's id. */
  sealedJar: z.string().min(1).max(64 * 1024),
});
const fileSchema = z.strictObject({
  version: z.literal(FILE_VERSION),
  records: z.record(z.string().regex(/^[A-Za-z0-9_-]{22}$/), stored),
});
const jarSchema = z.array(z.tuple([z.string().min(1).max(256), z.string().max(MAX_COOKIE_CHARS)])).max(MAX_COOKIES);

class ResumeStoreError extends ConfigError {}

type Stored = z.infer<typeof stored>;

interface Entry {
  record: Stored;
  /** Shared with the live session that uses it, so a cookie mailcow renews is seen by both. */
  readonly jar: Map<string, string>;
  /** The jar as it was last written, and its sealed form. */
  savedJar: string;
  sealed: string;
}

interface Resumable {
  readonly owner: string;
  readonly displayName: string;
  readonly jar: Map<string, string>;
  readonly expiresAt: number;
}

export type Checked = ({ readonly kind: 'ok' } & Resumable) | { readonly kind: 'reuse'; readonly owner: string } | { readonly kind: 'expired'; readonly owner: string } | { readonly kind: 'invalid' };
export type Rotated = ({ readonly kind: 'ok'; readonly token: string } & Resumable) | { readonly kind: 'reuse'; readonly owner: string } | { readonly kind: 'expired'; readonly owner: string } | { readonly kind: 'invalid' };

export interface ResumeStoreOptions {
  readonly path: string;
  readonly crypto: ScheduleCrypto;
  readonly now?: () => number;
}

const context = (deviceId: string, owner: string): string => `mobile-resume-jar/${deviceId}/${owner}`;
const hashOf = (token: string): Buffer => createHash('sha256').update(token).digest();
/** A digest nobody holds a token for, compared when the phone is unknown so a miss takes as long as a hit. */
const NOBODY = hashOf(randomBytes(TOKEN_BYTES).toString('base64url')).toString('base64url');

function sameDigest(a: Buffer, encoded: string | undefined): boolean {
  const b = Buffer.from(encoded ?? '', 'base64url');
  return b.length === a.length && timingSafeEqual(a, b);
}

function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) return String(error.code);
  return 'unknown';
}

/**
 * The mailcow sessions of phones that chose to stay signed in, one file, encrypted at rest.
 *
 * A record holds the hash of a one-time token (never the token), the phone's id and owner, and the phone's mailcow cookie jar sealed
 * with AES-256-GCM under its own key (MOBILE_RESUME_ENCRYPTION_KEY) with the owner and the phone's id as authenticated data, so a record
 * moved to another phone or account cannot be opened. Writes are atomic (temp file, flush, rename, mode 0600), one at a time, and a
 * change that cannot be written is undone. The mailbox password is never part of any of it. A file that is damaged stops the server
 * from starting; a record that cannot be opened (another key) or has run out is dropped. Run a single replica.
 */
export class ResumeStore {
  private readonly entries = new Map<string, Entry>();
  private readonly path: string;
  private readonly crypto: ScheduleCrypto;
  private readonly now: () => number;
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(options: ResumeStoreOptions) {
    this.path = options.path;
    this.crypto = options.crypto;
    this.now = options.now ?? Date.now;
  }

  public static async open(options: ResumeStoreOptions): Promise<ResumeStore> {
    const store = new ResumeStore(options);
    try {
      await removeLeftoverTemps(options.path);
    } catch (error) {
      throw new ResumeStoreError(`MOBILE_RESUME_STORE_PATH: cannot use the directory, is it writable? (${errorCode(error)})`);
    }
    let text: string | undefined;
    try {
      text = await readFile(options.path, 'utf8');
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw new ResumeStoreError(`MOBILE_RESUME_STORE_PATH: cannot read the file (${errorCode(error)})`);
    }
    if (text === undefined) {
      await store.persist().catch((error: unknown) => {
        throw new ResumeStoreError(`MOBILE_RESUME_STORE_PATH: cannot create the file, is the directory writable? (${errorCode(error)})`);
      });
      return store;
    }
    if (text.length > MAX_FILE_BYTES) throw new ResumeStoreError('MOBILE_RESUME_STORE_PATH: the file is too large');
    const dropped = store.load(text);
    await chmod(options.path, FILE_MODE).catch((error: unknown) => {
      throw new ResumeStoreError(`MOBILE_RESUME_STORE_PATH: cannot restrict the file to its owner (${errorCode(error)})`);
    });
    if (dropped) await store.persist().catch(() => undefined);
    return store;
  }

  /** Returns whether a record was dropped (it ran out, or was sealed with another key). */
  private load(text: string): boolean {
    let parsed: z.infer<typeof fileSchema>;
    try {
      parsed = fileSchema.parse(JSON.parse(text));
    } catch {
      throw new ResumeStoreError('MOBILE_RESUME_STORE_PATH: the file is not valid or is from a newer version. Fix or remove it; it was not changed.');
    }
    const now = this.now();
    let dropped = false;
    for (const [deviceId, record] of Object.entries(parsed.records)) {
      if (record.owner !== normalizeOwner(record.owner)) throw new ResumeStoreError('MOBILE_RESUME_STORE_PATH: the file has an owner that is not normalised');
      const jar = this.openJar(deviceId, record);
      if (jar === undefined || record.expiresAt <= now || record.absoluteExpiresAt <= now) {
        dropped = true;
        continue;
      }
      this.entries.set(deviceId, { record, jar, savedJar: JSON.stringify([...jar]), sealed: record.sealedJar });
    }
    if (this.entries.size > MAX_RESUME_RECORDS) throw new ResumeStoreError('MOBILE_RESUME_STORE_PATH: the file holds more records than allowed');
    return dropped;
  }

  private openJar(deviceId: string, record: Stored): Map<string, string> | undefined {
    try {
      const plain = this.crypto.open(Buffer.from(record.sealedJar, 'base64'), context(deviceId, record.owner)).toString('utf8');
      return new Map(jarSchema.parse(JSON.parse(plain)));
    } catch {
      return undefined;
    }
  }

  public get size(): number {
    return this.entries.size;
  }

  /** What every phone with a record needs from the keepalive. */
  public list(): { readonly deviceId: string; readonly owner: string; readonly jar: Map<string, string>; readonly expiresAt: number }[] {
    return [...this.entries].map(([deviceId, entry]) => ({ deviceId, owner: entry.record.owner, jar: entry.jar, expiresAt: entry.record.expiresAt }));
  }

  /** When this phone has to sign in again if it is not used, or null when it does not stay signed in. */
  public untilFor(owner: string, deviceId: string): number | null {
    const entry = this.entries.get(deviceId);
    return entry && entry.record.owner === normalizeOwner(owner) ? entry.record.expiresAt : null;
  }

  /** Starts (or starts again) staying signed in for a phone: a new token, the live jar and a fresh period. Undefined when the file is full. */
  public enable(ownerName: string, deviceId: string, jar: Map<string, string>, displayName: string, days: number): Promise<{ token: string; expiresAt: number } | undefined> {
    const owner = normalizeOwner(ownerName);
    return this.mutate(() => {
      if (!this.entries.has(deviceId) && this.entries.size >= MAX_RESUME_RECORDS) return undefined;
      const now = this.now();
      const token = randomBytes(TOKEN_BYTES).toString('base64url');
      const expiresAt = Math.min(now + days * DAY_MS, now + ABSOLUTE_RESUME_DAYS * DAY_MS);
      const record: Stored = {
        owner,
        tokenHash: hashOf(token).toString('base64url'),
        displayName,
        createdAt: now,
        lastResumedAt: null,
        expiresAt,
        absoluteExpiresAt: now + ABSOLUTE_RESUME_DAYS * DAY_MS,
        sealedJar: '',
      };
      this.entries.set(deviceId, { record, jar, savedJar: '', sealed: '' });
      return { token, expiresAt };
    });
  }

  /** Says what a presented token is, without changing anything. */
  public check(deviceId: string, token: string): Checked {
    const presented = hashOf(token);
    const entry = this.entries.get(deviceId);
    const current = sameDigest(presented, entry?.record.tokenHash ?? NOBODY);
    const previous = sameDigest(presented, entry?.record.previousHash ?? NOBODY);
    if (!entry) return { kind: 'invalid' };
    if (current) {
      if (entry.record.expiresAt <= this.now() || entry.record.absoluteExpiresAt <= this.now()) return { kind: 'expired', owner: entry.record.owner };
      return { kind: 'ok', owner: entry.record.owner, displayName: entry.record.displayName, jar: entry.jar, expiresAt: entry.record.expiresAt };
    }
    return previous ? { kind: 'reuse', owner: entry.record.owner } : { kind: 'invalid' };
  }

  /** Checks the token again inside the one-at-a-time section and, when it is the current one, replaces it: the old one becomes the "previous" that gives a copy away. */
  public rotate(deviceId: string, token: string, days: number): Promise<Rotated> {
    return this.mutate((): Rotated => {
      const checked = this.check(deviceId, token);
      const entry = this.entries.get(deviceId);
      if (checked.kind !== 'ok' || !entry) return checked.kind === 'ok' ? { kind: 'invalid' } : checked;
      const now = this.now();
      const next = randomBytes(TOKEN_BYTES).toString('base64url');
      entry.record = {
        ...entry.record,
        previousHash: entry.record.tokenHash,
        tokenHash: hashOf(next).toString('base64url'),
        lastResumedAt: now,
        expiresAt: Math.min(now + days * DAY_MS, entry.record.absoluteExpiresAt),
      };
      return { kind: 'ok', token: next, owner: entry.record.owner, displayName: entry.record.displayName, jar: entry.jar, expiresAt: entry.record.expiresAt };
    });
  }

  /** Deletes the record and, with it, the stored jar. */
  public revoke(deviceId: string): Promise<boolean> {
    return this.mutate(() => this.entries.delete(deviceId));
  }

  /** Deletes the records of phones for which `alive` says no (a phone that was removed). Returns their ids. */
  public revokeWhere(gone: (owner: string, deviceId: string) => boolean): Promise<string[]> {
    return this.mutate(() => {
      const doomed = [...this.entries].filter(([deviceId, entry]) => gone(entry.record.owner, deviceId)).map(([deviceId]) => deviceId);
      for (const deviceId of doomed) this.entries.delete(deviceId);
      return doomed;
    });
  }

  /** Writes the jar again when a cookie in it changed since it was written. Returns whether it did. */
  public saveIfChanged(deviceId: string): Promise<boolean> {
    return this.run(async () => {
      const entry = this.entries.get(deviceId);
      if (entry === undefined || JSON.stringify([...entry.jar]) === entry.savedJar) return false;
      await this.persist();
      return true;
    });
  }

  /** Resolves when every write that was started has finished. */
  public async idle(): Promise<void> {
    await this.queue;
  }

  private mutate<T>(change: () => T): Promise<T> {
    return this.run(async () => {
      const before = new Map([...this.entries].map(([id, entry]) => [id, { ...entry }]));
      let result: T;
      try {
        result = change();
        await this.persist();
      } catch (error) {
        this.entries.clear();
        for (const [id, entry] of before) this.entries.set(id, entry);
        throw error;
      }
      return result;
    });
  }

  private run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async persist(): Promise<void> {
    const records: z.infer<typeof fileSchema>['records'] = {};
    for (const [deviceId, entry] of this.entries) {
      const plain = JSON.stringify([...entry.jar]);
      if (plain !== entry.savedJar || entry.sealed === '') {
        entry.sealed = this.crypto.seal(plain, context(deviceId, entry.record.owner)).toString('base64');
        entry.savedJar = plain;
      }
      records[deviceId] = { ...entry.record, sealedJar: entry.sealed };
    }
    await writeAtomic(this.path, Buffer.from(JSON.stringify({ version: FILE_VERSION, records })));
  }
}
