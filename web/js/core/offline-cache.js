/**
 * The encrypted store behind offline reading: a bounded set of records (messages, list snapshots and the little the app
 * needs to start) kept in IndexedDB, each sealed with AES-GCM under a key that WebCrypto holds as non-extractable. The key
 * lives in the same browser profile as the data (a non-extractable key cannot be read out by script, but the browser
 * stores it in that profile), so this is not protection against someone who has the profile's files, nor against malware,
 * nor against a person who can use this unlocked browser profile (the page itself can always unlock the key). What it
 * does is keep the saved mail from sitting in the profile as plain, searchable text: casual inspection and copying of the
 * cache show ciphertext. It is a second line behind the operating system's own disk protection, not a replacement for it.
 *
 * What a database dump shows: a user id that is a hash, record ids that are keyed hashes (a record's folder and message
 * number are not visible), sizes and last-used times. The ciphertext of each record is bound to its id, so records cannot
 * be swapped.
 */

export const DEFAULT_MAX_MESSAGES = 50;
export const MAX_MESSAGES = 200;
/** Everything the store holds together. */
export const MAX_TOTAL_BYTES = 25 * 1024 * 1024;
/** A single record larger than this is not kept. */
export const MAX_RECORD_BYTES = 5 * 1024 * 1024;

/** How many records of each kind are kept; messages follow the person's own limit. */
const KIND_CAPS = { list: 30, headers: 300, boot: 60, session: 1 };
const FORMAT_VERSION = 1;
const IV_BYTES = 12;
const ID_BYTES = 16;
const DB_NAME = 'astral-offline';
const STORES = ['keys', 'meta', 'records'];

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function normalizeMaxMessages(value) {
  const number = Math.trunc(Number(value));
  if (!Number.isFinite(number)) return DEFAULT_MAX_MESSAGES;
  return Math.min(MAX_MESSAGES, Math.max(1, number));
}

const toHex = (buffer) => [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, '0')).join('');

/** The id a person's data is filed under: a hash, so the address itself is not in the database. */
export async function userIdFor(username, subtle = globalThis.crypto.subtle) {
  const digest = await subtle.digest('SHA-256', encoder.encode(`astral-offline/user/${String(username).trim().toLowerCase()}`));
  return toHex(digest).slice(0, ID_BYTES * 2);
}

/**
 * Records and keys in IndexedDB. Every method resolves when its transaction has completed. `commit` writes records, removes
 * records and replaces the metadata list in one transaction, so the two never disagree.
 */
export function idbBackend(factory = globalThis.indexedDB) {
  let opening = null;

  const open = () => {
    opening ??= new Promise((resolve, reject) => {
      const request = factory.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        for (const name of STORES) request.result.createObjectStore(name);
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          opening = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        opening = null;
        reject(request.error);
      };
    });
    return opening;
  };

  /** Runs `work(stores)` in one transaction and resolves with its result once the transaction is complete. */
  const transact = async (names, mode, work) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(names, mode);
      let result;
      Promise.resolve(work(Object.fromEntries(names.map((name) => [name, tx.objectStore(name)])), (value) => {
        result = value;
      })).catch(reject);
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('aborted'));
    });
  };

  const read = (name, key) =>
    transact([name], 'readonly', (stores, done) => {
      const request = stores[name].get(key);
      request.onsuccess = () => done(request.result);
    });

  return {
    getKeys: (userId) => read('keys', userId),
    putKeys: (userId, keys) =>
      transact(['keys'], 'readwrite', (stores) => {
        stores.keys.put(keys, userId);
      }),
    getMeta: (userId) => read('meta', userId),
    getRecord: (id) => read('records', id),
    commit: ({ userId, entries, puts, deletes }) =>
      transact(['meta', 'records'], 'readwrite', (stores) => {
        for (const [id, record] of puts) stores.records.put(record, id);
        for (const id of deletes) stores.records.delete(id);
        stores.meta.put(entries, userId);
      }),
    /** Removes every record, key and list, and then the database itself. */
    async clearAll() {
      await transact(STORES, 'readwrite', (stores) => {
        for (const name of STORES) stores[name].clear();
      });
      const db = await open();
      db.close();
      opening = null;
      await new Promise((resolve) => {
        const request = factory.deleteDatabase(DB_NAME);
        request.onsuccess = () => resolve();
        request.onerror = () => resolve();
        request.onblocked = () => resolve();
      });
    },
  };
}

/**
 * One person's saved data. `backend` is idbBackend() in the app. Writes are applied one at a time, because each one reads
 * the list of records, changes it and writes it back.
 */
export class OfflineStore {
  #backend;
  #subtle;
  #random;
  #userId;
  #now;
  #maxMessages;
  #maxBytes;
  #keys = null;
  #queue = Promise.resolve();

  constructor({ backend, userId, maxMessages = DEFAULT_MAX_MESSAGES, maxBytes = MAX_TOTAL_BYTES, subtle = globalThis.crypto.subtle, random = (array) => globalThis.crypto.getRandomValues(array), now = Date.now }) {
    this.#backend = backend;
    this.#userId = userId;
    this.#subtle = subtle;
    this.#random = random;
    this.#now = now;
    this.#maxMessages = normalizeMaxMessages(maxMessages);
    this.#maxBytes = maxBytes;
  }

  get userId() {
    return this.#userId;
  }

  /** Changes how many messages are kept, and drops the oldest ones now if there are more. */
  setMaxMessages(value) {
    this.#maxMessages = normalizeMaxMessages(value);
    return this.#enqueue(async () => {
      const entries = (await this.#backend.getMeta(this.#userId)) ?? [];
      const { kept, removed } = this.#enforce(entries, null);
      if (removed.length > 0) await this.#backend.commit({ userId: this.#userId, entries: kept, puts: [], deletes: removed });
    });
  }

  async #loadKeys() {
    if (this.#keys) return this.#keys;
    let keys = await this.#backend.getKeys(this.#userId);
    if (!keys) {
      keys = {
        aes: await this.#subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']),
        mac: await this.#subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
      };
      await this.#backend.putKeys(this.#userId, keys);
    }
    this.#keys = keys;
    return keys;
  }

  async #slotId(kind, key) {
    const { mac } = await this.#loadKeys();
    const signature = await this.#subtle.sign('HMAC', mac, encoder.encode(`${this.#userId}\0${kind}\0${key}`));
    return toHex(signature).slice(0, ID_BYTES * 2);
  }

  #enqueue(work) {
    const run = this.#queue.then(work);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  #capFor(kind) {
    return kind === 'message' ? this.#maxMessages : (KIND_CAPS[kind] ?? 0);
  }

  /** Applies the per-kind and total limits, oldest first; the entry named `keepId` is never the one dropped. */
  #enforce(entries, keepId) {
    const removed = [];
    let kept = [...entries];
    const drop = (entry) => {
      kept = kept.filter((other) => other.id !== entry.id);
      removed.push(entry.id);
    };
    const oldest = (list) => list.reduce((least, entry) => (entry.ts < least.ts ? entry : least));
    for (const kind of new Set(kept.map((entry) => entry.kind))) {
      for (;;) {
        const ofKind = kept.filter((entry) => entry.kind === kind);
        if (ofKind.length <= this.#capFor(kind)) break;
        const candidates = ofKind.filter((entry) => entry.id !== keepId);
        drop(oldest(candidates.length > 0 ? candidates : ofKind));
      }
    }
    for (;;) {
      const total = kept.reduce((sum, entry) => sum + entry.size, 0);
      const candidates = kept.filter((entry) => entry.id !== keepId);
      if (total <= this.#maxBytes || candidates.length === 0) break;
      drop(oldest(candidates));
    }
    return { kept, removed };
  }

  /** Saves a JSON-safe value. Resolves to false when it is too large to keep. */
  put(kind, key, value) {
    return this.#enqueue(async () => {
      const plain = encoder.encode(JSON.stringify({ v: FORMAT_VERSION, value }));
      if (plain.length > MAX_RECORD_BYTES || this.#capFor(kind) === 0) return false;
      const { aes } = await this.#loadKeys();
      const id = await this.#slotId(kind, key);
      const iv = new Uint8Array(IV_BYTES);
      this.#random(iv);
      const data = await this.#subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(id) }, aes, plain);
      const entries = ((await this.#backend.getMeta(this.#userId)) ?? []).filter((entry) => entry.id !== id);
      entries.push({ id, kind, ts: this.#now(), size: data.byteLength });
      const { kept, removed } = this.#enforce(entries, id);
      if (!kept.some((entry) => entry.id === id)) return false;
      await this.#backend.commit({ userId: this.#userId, entries: kept, puts: [[id, { iv, data }]], deletes: removed });
      return true;
    });
  }

  /** The saved value, or undefined when there is none or it cannot be opened (a damaged or foreign record is removed). */
  async get(kind, key) {
    const keys = await this.#backend.getKeys(this.#userId);
    if (!keys) return undefined;
    this.#keys ??= keys;
    const id = await this.#slotId(kind, key);
    const record = await this.#backend.getRecord(id);
    if (!record) return undefined;
    try {
      const plain = await this.#subtle.decrypt({ name: 'AES-GCM', iv: record.iv, additionalData: encoder.encode(id) }, keys.aes, record.data);
      const parsed = JSON.parse(decoder.decode(plain));
      return parsed?.v === FORMAT_VERSION ? parsed.value : undefined;
    } catch {
      await this.#enqueue(async () => {
        const entries = ((await this.#backend.getMeta(this.#userId)) ?? []).filter((entry) => entry.id !== id);
        await this.#backend.commit({ userId: this.#userId, entries, puts: [], deletes: [id] });
      });
      return undefined;
    }
  }

  /** What is saved: messages, other records, their size and when the newest was saved. */
  async stats() {
    const entries = (await this.#backend.getMeta(this.#userId)) ?? [];
    return {
      messages: entries.filter((entry) => entry.kind === 'message').length,
      lists: entries.filter((entry) => entry.kind === 'list').length,
      bytes: entries.reduce((sum, entry) => sum + entry.size, 0),
      newestAt: entries.reduce((latest, entry) => Math.max(latest, entry.ts), 0) || null,
    };
  }

  /** Removes one record, for example the saved sign-in answer at sign-out. */
  remove(kind, key) {
    return this.#enqueue(async () => {
      const keys = await this.#backend.getKeys(this.#userId);
      if (!keys) return;
      this.#keys ??= keys;
      const id = await this.#slotId(kind, key);
      const entries = ((await this.#backend.getMeta(this.#userId)) ?? []).filter((entry) => entry.id !== id);
      await this.#backend.commit({ userId: this.#userId, entries, puts: [], deletes: [id] });
    });
  }

  /** Removes every record last saved more than `maxAgeMs` ago. Resolves to how many went. */
  purgeOlderThan(maxAgeMs) {
    return this.#enqueue(async () => {
      const entries = (await this.#backend.getMeta(this.#userId)) ?? [];
      const cutoff = this.#now() - maxAgeMs;
      const removed = entries.filter((entry) => entry.ts < cutoff).map((entry) => entry.id);
      if (removed.length === 0) return 0;
      await this.#backend.commit({ userId: this.#userId, entries: entries.filter((entry) => entry.ts >= cutoff), puts: [], deletes: removed });
      return removed.length;
    });
  }

  /** Erases everything this browser holds, for every account, including the keys. */
  clear() {
    this.#keys = null;
    return this.#enqueue(() => this.#backend.clearAll());
  }
}
