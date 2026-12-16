/** In-memory stand-ins for the server and the phone, for the engine tests and for the tests of features built on it. */
import type { FeatureReport, SyncReason } from '../feature';
import { runSync } from './engine';
import { IdMap } from './id-map';
import { mergeFields } from './merge';
import { DEFAULT_PLAN_OPTIONS } from './plan';
import type { MergeFn, NativeAdapter, NativeListed, RemoteAdapter, RemoteCollection, RemoteListing } from './types';

/** A small canonical type: a scalar, free text and a list. */
export interface Card {
  title: string;
  notes: string;
  phones: string[];
}

export const card = (title: string, notes = '', phones: string[] = []): Card => ({ title, notes, phones });

interface Stored {
  collection: string;
  item: Card;
  rev: number;
}

type Op = 'list' | 'load' | 'exists' | 'create' | 'update' | 'remove';

/** Failures to inject: `remove` fails every removal, `remove:k1` only the removal of key k1. */
class Faults {
  private readonly pending = new Map<string, Error>();

  set(op: Op, error: Error, key?: string): void {
    this.pending.set(key === undefined ? op : `${op}:${key}`, error);
  }

  clear(): void {
    this.pending.clear();
  }

  check(op: Op, key?: string): void {
    const error = this.pending.get(`${op}:${key}`) ?? this.pending.get(op);
    if (error) throw error;
  }
}

export class FakeRemote implements RemoteAdapter<Card> {
  readonly items = new Map<string, Stored>();
  collections: RemoteCollection[] = [{ id: 'main', name: 'Main', writable: true }];
  /** Keys that exist but are not listed: outside the synced window. */
  readonly hidden = new Set<string>();
  readonly faults = new Faults();
  readonly calls = { list: 0, load: [] as string[], exists: [] as string[], create: 0, update: 0, remove: 0 };
  /** What the server does to an item it stores, for example trimming text. */
  normalize: (item: Card) => Card = (item) => item;
  private counter = 0;

  /** Another client adds an item. */
  add(item: Card, collection = 'main'): string {
    this.counter += 1;
    const key = `${collection}/item${this.counter}.vcf`;
    this.items.set(key, { collection, item, rev: 1 });
    return key;
  }

  /** Another client edits an item. */
  edit(key: string, patch: Partial<Card>): void {
    const stored = this.stored(key);
    this.items.set(key, { ...stored, item: { ...stored.item, ...patch }, rev: stored.rev + 1 });
  }

  /** Another client deletes an item. */
  delete(key: string): void {
    this.items.delete(key);
  }

  item(key: string): Card | undefined {
    return this.items.get(key)?.item;
  }

  private stored(key: string): Stored {
    const stored = this.items.get(key);
    if (!stored) throw new Error(`No remote item ${key}`);
    return stored;
  }

  private sig(key: string): string {
    return `r${this.stored(key).rev}`;
  }

  list(): Promise<RemoteListing> {
    this.calls.list += 1;
    this.faults.check('list');
    const items = [...this.items]
      .filter(([key]) => !this.hidden.has(key))
      .map(([key, stored]) => ({ key, collection: stored.collection, sig: this.sig(key) }));
    return Promise.resolve({ items, collections: this.collections });
  }

  load(key: string): Promise<Card | null> {
    this.calls.load.push(key);
    this.faults.check('load', key);
    return Promise.resolve(this.items.get(key)?.item ?? null);
  }

  exists(key: string): Promise<boolean> {
    this.calls.exists.push(key);
    this.faults.check('exists', key);
    return Promise.resolve(this.items.has(key));
  }

  create(collection: string, item: Card): Promise<{ key: string; sig: string; item: Card }> {
    this.calls.create += 1;
    this.faults.check('create');
    const key = this.add(this.normalize(item), collection);
    return Promise.resolve({ key, sig: this.sig(key), item: this.stored(key).item });
  }

  update(key: string, item: Card): Promise<{ sig: string; item: Card }> {
    this.calls.update += 1;
    this.faults.check('update', key);
    const stored = this.stored(key);
    this.items.set(key, { ...stored, item: this.normalize(item), rev: stored.rev + 1 });
    return Promise.resolve({ sig: this.sig(key), item: this.stored(key).item });
  }

  remove(key: string): Promise<void> {
    this.calls.remove += 1;
    this.faults.check('remove', key);
    this.items.delete(key);
    return Promise.resolve();
  }
}

interface NativeStored {
  collection: string;
  item: Card;
}

export class FakeNative implements NativeAdapter<Card> {
  readonly items = new Map<string, NativeStored>();
  readonly faults = new Faults();
  /** The collections the last prepare() was given. */
  prepared: RemoteCollection[] = [];
  readonly removedCollections: string[] = [];
  readonly calls = { create: 0, update: 0, remove: 0 };
  private counter = 0;

  /** The person adds an item on the phone. */
  add(item: Card, collection = 'main'): string {
    this.counter += 1;
    const nativeId = `n${this.counter}`;
    this.items.set(nativeId, { collection, item });
    return nativeId;
  }

  /** The person edits an item on the phone. */
  edit(nativeId: string, patch: Partial<Card>): void {
    const stored = this.stored(nativeId);
    this.items.set(nativeId, { ...stored, item: { ...stored.item, ...patch } });
  }

  /** The person deletes an item on the phone. */
  delete(nativeId: string): void {
    this.items.delete(nativeId);
  }

  item(nativeId: string): Card | undefined {
    return this.items.get(nativeId)?.item;
  }

  /** Every item of a collection, in the order they were added. */
  contents(collection = 'main'): Card[] {
    return [...this.items.values()].filter((stored) => stored.collection === collection).map((stored) => stored.item);
  }

  idOf(title: string): string {
    const found = [...this.items].find(([, stored]) => stored.item.title === title);
    if (!found) throw new Error(`No native item titled ${title}`);
    return found[0];
  }

  private stored(nativeId: string): NativeStored {
    const stored = this.items.get(nativeId);
    if (!stored) throw new Error(`No native item ${nativeId}`);
    return stored;
  }

  prepare(collections: readonly RemoteCollection[]): Promise<void> {
    this.faults.check('list');
    this.prepared = [...collections];
    return Promise.resolve();
  }

  list(): Promise<NativeListed<Card>[]> {
    return Promise.resolve([...this.items].map(([nativeId, stored]) => ({ nativeId, ...stored })));
  }

  create(collection: string, item: Card): Promise<string> {
    this.calls.create += 1;
    this.faults.check('create', item.title);
    return Promise.resolve(this.add(item, collection));
  }

  update(nativeId: string, item: Card): Promise<void> {
    this.calls.update += 1;
    this.faults.check('update', nativeId);
    this.items.set(nativeId, { ...this.stored(nativeId), item });
    return Promise.resolve();
  }

  remove(nativeId: string): Promise<void> {
    this.calls.remove += 1;
    this.faults.check('remove', nativeId);
    this.items.delete(nativeId);
    return Promise.resolve();
  }

  removeCollection(collection: string): Promise<void> {
    this.removedCollections.push(collection);
    for (const [nativeId, stored] of this.items) if (stored.collection === collection) this.items.delete(nativeId);
    return Promise.resolve();
  }
}

export const mergeCards: MergeFn<Card> = (base, remote, native) =>
  mergeFields(base, remote, native, { sets: { phones: (entry: unknown) => String(entry) } });

/** Both stores, an id map and a way to run the engine between them. */
export class World {
  readonly remote: FakeRemote;
  readonly native: FakeNative;
  idMap = new IdMap<Card>();

  constructor(remote: FakeRemote = new FakeRemote(), native: FakeNative = new FakeNative()) {
    this.remote = remote;
    this.native = native;
  }

  private clock = 1_000;

  sync(options: { signal?: AbortSignal; reason?: SyncReason; concurrency?: number } = {}): Promise<FeatureReport> {
    return runSync({
      feature: 'contacts',
      reason: options.reason ?? 'manual',
      idMap: this.idMap,
      remote: this.remote,
      native: this.native,
      merge: mergeCards,
      mapOptions: DEFAULT_PLAN_OPTIONS,
      now: () => (this.clock += 1),
      concurrency: options.concurrency ?? 3,
      signal: options.signal,
    });
  }

  /** The id of the phone item that belongs to a server key. */
  nativeIdOf(key: string): string {
    const record = this.idMap.get(key);
    if (!record) throw new Error(`No record for ${key}`);
    return record.nativeId;
  }
}
