/**
 * The cards of a message, kept in memory so reopening it does not fetch and parse it again. Entries belong to one signed-in
 * user and are only ever read back for that same user: the key is the user plus the message address (account, folder, uid),
 * and an address is the identity of the content because a message in a folder never changes under its UID. The table is
 * bounded twice (per user and in total, least recently used goes first) and an entry expires after a fixed time, so a
 * message that was moved or deleted stops being served and memory stays flat.
 */

const DEFAULT_TTL_MS = 15 * 60_000;
const DEFAULT_MAX_ENTRIES = 2000;
const DEFAULT_MAX_PER_USER = 120;

export interface UserCacheOptions {
  readonly ttlMs?: number;
  readonly maxEntries?: number;
  readonly maxPerUser?: number;
  readonly now?: () => number;
}

interface Entry<Value> {
  readonly user: string;
  readonly value: Value;
  readonly expires: number;
}

export class UserCache<Value> {
  private readonly entries = new Map<string, Entry<Value>>();
  private readonly counts = new Map<string, number>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly maxPerUser: number;
  private readonly now: () => number;

  public constructor(options: UserCacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.maxPerUser = options.maxPerUser ?? DEFAULT_MAX_PER_USER;
    this.now = options.now ?? Date.now;
  }

  /** The user is part of the key, so one user's entry can never answer another's request. */
  private keyOf(user: string, address: string): string {
    return JSON.stringify([user.toLowerCase(), address]);
  }

  public get(user: string, address: string): Value | undefined {
    const key = this.keyOf(user, address);
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expires <= this.now()) {
      this.drop(key, entry);
      return undefined;
    }
    // Reading makes the entry the most recently used.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  public set(user: string, address: string, value: Value): void {
    const key = this.keyOf(user, address);
    const owner = user.toLowerCase();
    const existing = this.entries.get(key);
    if (existing) this.drop(key, existing);
    this.entries.set(key, { user: owner, value, expires: this.now() + this.ttlMs });
    this.counts.set(owner, (this.counts.get(owner) ?? 0) + 1);
    while ((this.counts.get(owner) ?? 0) > this.maxPerUser) this.evictOldest((entry) => entry.user === owner);
    while (this.entries.size > this.maxEntries) this.evictOldest(() => true);
  }

  /** Entries held right now, expired ones included until they are looked up or pushed out. */
  public get size(): number {
    return this.entries.size;
  }

  private drop(key: string, entry: Entry<Value>): void {
    this.entries.delete(key);
    const left = (this.counts.get(entry.user) ?? 1) - 1;
    if (left <= 0) this.counts.delete(entry.user);
    else this.counts.set(entry.user, left);
  }

  private evictOldest(matches: (entry: Entry<Value>) => boolean): void {
    for (const [key, entry] of this.entries) {
      if (matches(entry)) {
        this.drop(key, entry);
        return;
      }
    }
  }
}
