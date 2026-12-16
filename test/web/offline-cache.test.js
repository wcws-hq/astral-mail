import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { memoryBackend } from './memory-backend.js';
import { DEFAULT_MAX_MESSAGES, MAX_MESSAGES, MAX_RECORD_BYTES, OfflineStore, normalizeMaxMessages, userIdFor } from '../../web/js/core/offline-cache.js';

function makeStore(backend, options = {}) {
  const clock = options.clock ?? { now: 1_000 };
  const store = new OfflineStore({ backend, userId: options.userId ?? 'user-a', maxMessages: options.maxMessages, maxBytes: options.maxBytes, now: () => clock.now });
  return { store, clock };
}

const message = (n, extra = '') => ({ subject: `Subject ${n}`, body: `Private body ${n} ${extra}` });

describe('offline store crypto', () => {
  it('round trips a value and keeps the plaintext out of what is stored', async () => {
    const backend = memoryBackend();
    const { store } = makeStore(backend);
    assert.equal(await store.put('message', '0/folderINBOX/42', message(1)), true);
    assert.deepEqual(await store.get('message', '0/folderINBOX/42'), message(1));

    const [record] = [...backend.records.values()];
    const stored = Buffer.from(record.data).toString('latin1') + JSON.stringify([...record.iv]) + JSON.stringify(backend.meta.get('user-a'));
    assert.ok(!stored.includes('Private body'));
    assert.ok(!stored.includes('Subject'));
    assert.ok(!stored.includes('folderINBOX'), 'the folder is not visible in the metadata');
    assert.ok(![...backend.records.keys()].some((id) => id.includes('42') && id.includes('INBOX')));
  });

  it('holds its keys as non-extractable', async () => {
    const backend = memoryBackend();
    const { store } = makeStore(backend);
    await store.put('message', 'a', message(1));
    const keys = backend.keys.get('user-a');
    assert.equal(keys.aes.extractable, false);
    assert.equal(keys.mac.extractable, false);
    await assert.rejects(globalThis.crypto.subtle.exportKey('raw', keys.aes));
    await assert.rejects(globalThis.crypto.subtle.exportKey('raw', keys.mac));
  });

  it('uses a fresh IV for every record and key, even for identical content', async () => {
    const backend = memoryBackend();
    const { store } = makeStore(backend);
    await store.put('message', 'a', message(1));
    await store.put('message', 'b', message(1));
    const [first, second] = [...backend.records.values()];
    assert.notDeepEqual([...first.iv], [...second.iv]);
    assert.notDeepEqual(Buffer.from(first.data), Buffer.from(second.data));
    assert.equal(first.iv.length, 12);
  });

  it('refuses a record that was moved to another id, and removes it', async () => {
    const backend = memoryBackend();
    const { store } = makeStore(backend);
    await store.put('message', 'one', message(1));
    await store.put('message', 'two', message(2));
    const [idOne, idTwo] = [...backend.records.keys()];
    const swapped = backend.records.get(idOne);
    backend.records.set(idOne, backend.records.get(idTwo));
    backend.records.set(idTwo, swapped);
    assert.equal(await store.get('message', 'one'), undefined);
    assert.equal(backend.records.has(idOne), false, 'the damaged record is dropped');
    assert.equal((await store.stats()).messages, 1);
  });

  it('treats a tampered record as missing', async () => {
    const backend = memoryBackend();
    const { store } = makeStore(backend);
    await store.put('message', 'a', message(1));
    const [id] = [...backend.records.keys()];
    const record = backend.records.get(id);
    const damaged = new Uint8Array(record.data);
    damaged[0] ^= 0xff;
    backend.records.set(id, { iv: record.iv, data: damaged.buffer });
    assert.equal(await store.get('message', 'a'), undefined);
  });

  it('keeps people apart: one person\'s store cannot open another\'s records', async () => {
    const backend = memoryBackend();
    const { store: alice } = makeStore(backend, { userId: 'alice' });
    const { store: bob } = makeStore(backend, { userId: 'bob' });
    await alice.put('message', 'a', message(1));
    assert.equal(await bob.get('message', 'a'), undefined);
    await bob.put('message', 'a', message(2));
    assert.deepEqual(await alice.get('message', 'a'), message(1));
    assert.deepEqual(await bob.get('message', 'a'), message(2));
    assert.notDeepEqual(backend.keys.get('alice'), backend.keys.get('bob'));
  });

  it('answers undefined for something never saved, and before any key exists', async () => {
    const { store } = makeStore(memoryBackend());
    assert.equal(await store.get('message', 'nothing'), undefined);
  });
});

describe('offline store limits', () => {
  it('keeps only the newest messages up to the limit', async () => {
    const backend = memoryBackend();
    const { store, clock } = makeStore(backend, { maxMessages: 3 });
    for (let n = 1; n <= 5; n += 1) {
      clock.now += 1;
      await store.put('message', `m${n}`, message(n));
    }
    assert.equal((await store.stats()).messages, 3);
    assert.equal(await store.get('message', 'm1'), undefined);
    assert.equal(await store.get('message', 'm2'), undefined);
    assert.deepEqual(await store.get('message', 'm5'), message(5));
    assert.equal(backend.records.size, 3, 'evicted records are deleted, not only forgotten');
  });

  it('counts opening a message again as recent, so it survives', async () => {
    const { store, clock } = makeStore(memoryBackend(), { maxMessages: 2 });
    for (const key of ['a', 'b']) {
      clock.now += 1;
      await store.put('message', key, message(1));
    }
    clock.now += 1;
    await store.put('message', 'a', message(1));
    clock.now += 1;
    await store.put('message', 'c', message(3));
    assert.notEqual(await store.get('message', 'a'), undefined);
    assert.equal(await store.get('message', 'b'), undefined);
  });

  it('applies a lower limit at once', async () => {
    const { store, clock } = makeStore(memoryBackend(), { maxMessages: 10 });
    for (let n = 1; n <= 6; n += 1) {
      clock.now += 1;
      await store.put('message', `m${n}`, message(n));
    }
    await store.setMaxMessages(2);
    assert.equal((await store.stats()).messages, 2);
    assert.notEqual(await store.get('message', 'm6'), undefined);
  });

  it('stays under the total size, dropping the oldest, and never the record just saved', async () => {
    const backend = memoryBackend();
    const { store, clock } = makeStore(backend, { maxBytes: 2_000 });
    const big = 'x'.repeat(700);
    for (let n = 1; n <= 5; n += 1) {
      clock.now += 1;
      await store.put('message', `m${n}`, message(n, big));
    }
    const { bytes, messages } = await store.stats();
    assert.ok(bytes <= 2_000, `${bytes} bytes`);
    assert.ok(messages >= 1 && messages < 5);
    assert.notEqual(await store.get('message', 'm5'), undefined);
    assert.equal(await store.get('message', 'm1'), undefined);
  });

  it('does not keep one record larger than the per-record limit', async () => {
    const { store } = makeStore(memoryBackend());
    assert.equal(await store.put('message', 'huge', { body: 'x'.repeat(MAX_RECORD_BYTES + 1) }), false);
    assert.equal(await store.get('message', 'huge'), undefined);
    assert.equal((await store.stats()).messages, 0);
  });

  it('keeps list snapshots and headers within their own limits, apart from messages', async () => {
    const { store, clock } = makeStore(memoryBackend(), { maxMessages: 2 });
    for (let n = 1; n <= 40; n += 1) {
      clock.now += 1;
      await store.put('list', `l${n}`, { uids: [n] });
    }
    await store.put('message', 'm', message(1));
    const stats = await store.stats();
    assert.equal(stats.lists, 30);
    assert.equal(stats.messages, 1);
    assert.equal(await store.put('unknown-kind', 'x', 1), false);
  });

  it('removes one record, and records not saved again within the age limit', async () => {
    const DAY = 86_400_000;
    const { store, clock } = makeStore(memoryBackend());
    await store.put('message', 'old', message(1));
    await store.put('session', 'session', { username: 'a' });
    clock.now += 40 * DAY;
    await store.put('message', 'fresh', message(2));
    assert.equal(await store.purgeOlderThan(30 * DAY), 2, 'the message and the sign-in answer were older than 30 days');
    assert.equal(await store.get('message', 'old'), undefined);
    assert.deepEqual(await store.get('message', 'fresh'), message(2));
    assert.equal(await store.purgeOlderThan(30 * DAY), 0);
    await store.remove('message', 'fresh');
    assert.equal(await store.get('message', 'fresh'), undefined);
  });

  it('keeps a single session record', async () => {
    const { store, clock } = makeStore(memoryBackend());
    await store.put('session', 'session', { username: 'a' });
    clock.now += 1;
    await store.put('session', 'other', { username: 'b' });
    assert.equal(await store.get('session', 'session'), undefined);
    assert.deepEqual(await store.get('session', 'other'), { username: 'b' });
  });

  it('reports what is saved', async () => {
    const { store, clock } = makeStore(memoryBackend());
    assert.deepEqual(await store.stats(), { messages: 0, lists: 0, bytes: 0, newestAt: null });
    clock.now = 5_000;
    await store.put('message', 'a', message(1));
    await store.put('list', 'l', { uids: [] });
    const stats = await store.stats();
    assert.equal(stats.messages, 1);
    assert.equal(stats.lists, 1);
    assert.equal(stats.newestAt, 5_000);
    assert.ok(stats.bytes > 0);
  });

  it('normalizes the limit the person chose', () => {
    assert.equal(normalizeMaxMessages(undefined), DEFAULT_MAX_MESSAGES);
    assert.equal(normalizeMaxMessages('abc'), DEFAULT_MAX_MESSAGES);
    assert.equal(normalizeMaxMessages(0), 1);
    assert.equal(normalizeMaxMessages(-5), 1);
    assert.equal(normalizeMaxMessages(100), 100);
    assert.equal(normalizeMaxMessages(5000), MAX_MESSAGES);
    assert.equal(normalizeMaxMessages('75'), 75);
  });
});

describe('offline store wipe', () => {
  it('erases every record, list and key, for every person', async () => {
    const backend = memoryBackend();
    const { store: alice } = makeStore(backend, { userId: 'alice' });
    const { store: bob } = makeStore(backend, { userId: 'bob' });
    await alice.put('message', 'a', message(1));
    await bob.put('message', 'b', message(2));
    await alice.clear();
    assert.equal(backend.records.size, 0);
    assert.equal(backend.keys.size, 0);
    assert.equal(backend.meta.size, 0);
    assert.equal(await alice.get('message', 'a'), undefined);
    assert.equal(await bob.get('message', 'b'), undefined);
  });

  it('works again after a wipe, under a new key that cannot open what was there before', async () => {
    const backend = memoryBackend();
    const { store } = makeStore(backend);
    await store.put('message', 'a', message(1));
    const [oldId] = [...backend.records.keys()];
    const oldRecord = backend.records.get(oldId);
    const oldKey = backend.keys.get('user-a').aes;
    await store.clear();
    await store.put('message', 'a', message(2));
    assert.deepEqual(await store.get('message', 'a'), message(2));
    assert.notEqual(backend.keys.get('user-a').aes, oldKey);
    backend.records.set([...backend.records.keys()][0], oldRecord);
    assert.equal(await store.get('message', 'a'), undefined, 'a copy of the old record is useless under the new key');
  });
});

describe('userIdFor', () => {
  it('is stable, ignores case and spacing, differs per person and does not contain the address', async () => {
    const id = await userIdFor('Alice@Example.test');
    assert.equal(id, await userIdFor(' alice@example.test '));
    assert.notEqual(id, await userIdFor('bob@example.test'));
    assert.match(id, /^[0-9a-f]{32}$/);
    assert.ok(!id.includes('alice'));
  });
});
