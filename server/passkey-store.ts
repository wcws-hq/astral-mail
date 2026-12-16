import { randomBytes } from 'node:crypto';
import { chmod, open, readdir, readFile, rename, unlink } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { z } from 'zod';
import { ConfigError } from './config.ts';

export const MAX_PASSKEYS_PER_USER = 10;
export const MAX_PASSKEYS_TOTAL = 5000;
/** Longest wrapped password blob, decoded: 12 byte IV, 2 byte length, 4096 bytes of password, padding and the 16 byte tag. */
const MAX_WRAPPED_BYTES = 4400;
const SALT_BYTES = 32;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_CREDENTIAL_ID_CHARS = 1400;
const MAX_PUBLIC_KEY_CHARS = 2048;
const MAX_NAME_CHARS = 60;
const FILE_MODE = 0o600;
const USER_HANDLE_BYTES = 32;
const PID_BYTES = 16;
const FILE_VERSION = 1;

const base64url = (maxChars: number) => z.string().min(1).max(maxChars).regex(/^[A-Za-z0-9_-]+$/);
/** The wrapped blob and the salt are sized by decoded bytes, so the limits are checked on the decoded value. */
const base64urlBytes = (min: number, max: number) =>
  base64url(Math.ceil((max * 4) / 3) + 1).refine((text) => {
    const bytes = Buffer.from(text, 'base64url').length;
    return bytes >= min && bytes <= max;
  });

export const passkeyName = z
  .string()
  .trim()
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is being refused
  .regex(/^[^\u0000-\u001f\u007f]+$/)
  .max(MAX_NAME_CHARS);

export const passkeySalt = base64urlBytes(SALT_BYTES, SALT_BYTES);
/** IV, then ciphertext and tag; at least one block of padded password. */
export const passkeyWrapped = base64urlBytes(12 + 16 + 1, MAX_WRAPPED_BYTES);

const storedPasskey = z.strictObject({
  pid: base64url(32),
  credentialId: base64url(MAX_CREDENTIAL_ID_CHARS),
  publicKey: base64url(MAX_PUBLIC_KEY_CHARS),
  counter: z.number().int().min(0).max(0xffffffff),
  transports: z.array(z.string().max(32)).max(8),
  salt: passkeySalt,
  wrapped: passkeyWrapped,
  name: passkeyName.min(1),
  createdAt: z.number().int().nonnegative(),
  lastUsedAt: z.number().int().nonnegative().nullable(),
});

const userRecord = z.strictObject({
  userHandle: base64urlBytes(USER_HANDLE_BYTES, USER_HANDLE_BYTES),
  passkeys: z.array(storedPasskey).min(1).max(MAX_PASSKEYS_PER_USER),
});

const fileSchema = z.strictObject({
  version: z.literal(FILE_VERSION),
  users: z.record(z.string().min(3).max(254), userRecord),
});

export type StoredPasskey = z.infer<typeof storedPasskey>;

export class PasskeyStoreError extends ConfigError {}

export type AddResult = 'ok' | 'user_limit' | 'total_limit' | 'duplicate';

interface UserEntry {
  userHandle: string;
  passkeys: StoredPasskey[];
}

/** One normalised email address is one account. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function newUserHandle(): string {
  return randomBytes(USER_HANDLE_BYTES).toString('base64url');
}

export function newPasskeyId(): string {
  return randomBytes(PID_BYTES).toString('base64url');
}

/**
 * Passkeys kept in one JSON file, so they survive a restart. Everything is held in memory and each change rewrites the
 * whole file: a temp file in the same directory (mode 0600), flushed, then renamed over the old one, so a crash leaves
 * either the old or the new file. Changes are applied one at a time. A change that cannot be written is undone in memory.
 *
 * The file holds public keys, counters and wrapped password blobs the server cannot decrypt (see docs/reference.md). It is still
 * sensitive and is never logged. Run a single replica: two processes would overwrite each other's changes.
 */
export class PasskeyStore {
  private readonly users = new Map<string, UserEntry>();
  private readonly filePath: string;
  private queue: Promise<unknown> = Promise.resolve();
  private total = 0;

  private constructor(filePath: string) {
    this.filePath = filePath;
  }

  /**
   * Loads and validates the file, or creates an empty one. Fails when the directory is not writable or the file is
   * damaged, instead of starting with an empty store that would overwrite it on the next change.
   */
  public static async open(filePath: string): Promise<PasskeyStore> {
    const store = new PasskeyStore(filePath);
    await removeLeftoverTemps(filePath);
    let text: string | undefined;
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is fixed startup configuration
      text = await readFile(filePath, 'utf8');
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw new PasskeyStoreError(`PASSKEY_STORE_PATH: cannot read the passkey file (${errorCode(error)})`);
    }
    if (text === undefined) {
      await store.persist().catch((error: unknown) => {
        throw new PasskeyStoreError(`PASSKEY_STORE_PATH: cannot create the passkey file, is the directory writable? (${errorCode(error)})`);
      });
      return store;
    }
    if (text.length > MAX_FILE_BYTES) throw new PasskeyStoreError('PASSKEY_STORE_PATH: the passkey file is too large');
    store.load(text);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is fixed startup configuration
    await chmod(filePath, FILE_MODE).catch((error: unknown) => {
      throw new PasskeyStoreError(`PASSKEY_STORE_PATH: cannot restrict the passkey file to its owner (${errorCode(error)})`);
    });
    return store;
  }

  private load(text: string): void {
    let parsed: z.infer<typeof fileSchema>;
    try {
      parsed = fileSchema.parse(JSON.parse(text));
    } catch {
      throw new PasskeyStoreError('PASSKEY_STORE_PATH: the passkey file is not valid. Fix or remove it; it was not changed.');
    }
    const seenCredentials = new Set<string>();
    const seenPids = new Set<string>();
    for (const [email, record] of Object.entries(parsed.users)) {
      if (email !== normalizeEmail(email)) throw new PasskeyStoreError('PASSKEY_STORE_PATH: the passkey file has an email key that is not normalised');
      for (const passkey of record.passkeys) {
        if (seenCredentials.has(passkey.credentialId) || seenPids.has(passkey.pid)) {
          throw new PasskeyStoreError('PASSKEY_STORE_PATH: the passkey file lists the same passkey twice');
        }
        seenCredentials.add(passkey.credentialId);
        seenPids.add(passkey.pid);
      }
      this.users.set(email, { userHandle: record.userHandle, passkeys: record.passkeys });
      this.total += record.passkeys.length;
    }
    if (this.total > MAX_PASSKEYS_TOTAL) throw new PasskeyStoreError('PASSKEY_STORE_PATH: the passkey file holds more passkeys than allowed');
  }

  public get size(): number {
    return this.total;
  }

  public hasPasskeys(email: string): boolean {
    return this.users.has(normalizeEmail(email));
  }

  public list(email: string): readonly StoredPasskey[] {
    return this.users.get(normalizeEmail(email))?.passkeys ?? [];
  }

  public userHandle(email: string): string | undefined {
    return this.users.get(normalizeEmail(email))?.userHandle;
  }

  public find(email: string, credentialId: string): StoredPasskey | undefined {
    return this.list(email).find((passkey) => passkey.credentialId === credentialId);
  }

  /**
   * Adds a passkey. `replacePid` removes that passkey of the same account in the same write (refreshing a passkey).
   * `userHandle` is used when the account has no passkey yet.
   */
  public add(email: string, passkey: StoredPasskey, userHandle: string, replacePid?: string): Promise<AddResult> {
    const key = normalizeEmail(email);
    // Reading the file back drops this key, so a passkey filed under it would disappear at the next start.
    if (key === '__proto__') return Promise.reject(new PasskeyStoreError('PASSKEY_STORE_PATH: that account name cannot be stored'));
    return this.mutate<AddResult>(() => {
      // Whatever is written must load again at the next start.
      storedPasskey.parse(passkey);
      for (const entry of this.users.values()) {
        if (entry.passkeys.some((existing) => existing.credentialId === passkey.credentialId)) return { result: 'duplicate' };
      }
      const existing = this.users.get(key);
      const replaced = existing?.passkeys.find((candidate) => candidate.pid === replacePid);
      const countAfter = (existing?.passkeys.length ?? 0) - (replaced ? 1 : 0) + 1;
      if (countAfter > MAX_PASSKEYS_PER_USER) return { result: 'user_limit' };
      if (this.total - (replaced ? 1 : 0) + 1 > MAX_PASSKEYS_TOTAL) return { result: 'total_limit' };
      const before = existing?.passkeys;
      if (existing) {
        existing.passkeys = [...existing.passkeys.filter((candidate) => candidate !== replaced), passkey];
      } else {
        this.users.set(key, { userHandle, passkeys: [passkey] });
      }
      this.total += replaced ? 0 : 1;
      return {
        result: 'ok',
        undo: () => {
          if (existing && before) existing.passkeys = before;
          else this.users.delete(key);
          this.total -= replaced ? 0 : 1;
        },
      };
    });
  }

  public rename(email: string, pid: string, name: string): Promise<boolean> {
    return this.mutate(() => {
      const target = this.list(email).find((passkey) => passkey.pid === pid);
      if (!target) return { result: false };
      const previous = target.name;
      target.name = name;
      return {
        result: true,
        undo: () => {
          target.name = previous;
        },
      };
    });
  }

  /** Deletes a passkey together with its wrapped password. */
  public remove(email: string, pid: string): Promise<boolean> {
    const key = normalizeEmail(email);
    return this.mutate(() => {
      const entry = this.users.get(key);
      const target = entry?.passkeys.find((passkey) => passkey.pid === pid);
      if (!entry || !target) return { result: false };
      const before = entry.passkeys;
      entry.passkeys = before.filter((passkey) => passkey !== target);
      if (entry.passkeys.length === 0) this.users.delete(key);
      this.total -= 1;
      return {
        result: true,
        undo: () => {
          entry.passkeys = before;
          this.users.set(key, entry);
          this.total += 1;
        },
      };
    });
  }

  /** Stores the new sign counter and last-used time after a successful sign-in. */
  public recordUse(email: string, credentialId: string, counter: number, now: number): Promise<void> {
    return this.mutate(() => {
      const target = this.find(email, credentialId);
      if (!target) return { result: undefined };
      const previous = { counter: target.counter, lastUsedAt: target.lastUsedAt };
      target.counter = counter;
      target.lastUsedAt = now;
      return {
        result: undefined,
        undo: () => {
          target.counter = previous.counter;
          target.lastUsedAt = previous.lastUsedAt;
        },
      };
    });
  }

  /** Runs one change after the previous ones finished, writes the file, and undoes the change if the write fails. */
  private mutate<T>(apply: () => { result: T; undo?: () => void }): Promise<T> {
    const run = async (): Promise<T> => {
      const { result, undo } = apply();
      if (undo === undefined) return result;
      try {
        await this.persist();
      } catch (error) {
        undo();
        throw error;
      }
      return result;
    };
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async persist(): Promise<void> {
    // fromEntries defines own properties, so no key can reach the object's prototype.
    const users: Record<string, UserEntry> = Object.fromEntries(this.users);
    const data = JSON.stringify({ version: FILE_VERSION, users });
    const temp = `${this.filePath}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is fixed startup configuration
      const handle = await open(temp, 'wx', FILE_MODE);
      try {
        await handle.writeFile(data);
        await handle.sync();
      } finally {
        await handle.close();
      }
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is fixed startup configuration
      await rename(temp, this.filePath);
    } catch (error) {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is fixed startup configuration
      await unlink(temp).catch(() => undefined);
      throw error;
    }
  }
}

/** Temp files from a write that was cut short by a crash; each is a complete copy of an older state and is not needed. */
async function removeLeftoverTemps(filePath: string): Promise<void> {
  const directory = dirname(filePath);
  const prefix = `${basename(filePath)}.`;
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is fixed startup configuration
  const names = await readdir(directory).catch(() => [] as string[]);
  for (const name of names) {
    if (name.startsWith(prefix) && /^[0-9a-f]{12}\.tmp$/.test(name.slice(prefix.length))) {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path is fixed startup configuration
      await unlink(`${directory}/${name}`).catch(() => undefined);
    }
  }
}

function errorCode(error: unknown): string {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : 'unknown error';
}
