import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { RETENTION_MS } from '../server/mailbox-jobs-model.ts';
import { MAX_JOBS_PER_USER, ReminderStore, ReminderStoreError, type NewMeta } from '../server/mailbox-jobs-store.ts';
import { ScheduleCrypto } from '../server/schedule-crypto.ts';

const T0 = Date.UTC(2030, 0, 1, 12, 0, 0);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ALICE = 'alice@example.test';
const BOB = 'bob@example.test';
const KEY = randomBytes(32);

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    await chmod(directory, 0o700).catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  }
});

async function harness(): Promise<{ directory: string; clock: { now: number }; open: (key?: Buffer) => Promise<ReminderStore> }> {
  const directory = path.join(await mkdtemp(path.join(os.tmpdir(), 'reminder-store-')), 'queue');
  directories.push(path.dirname(directory));
  const clock = { now: T0 };
  return { directory, clock, open: (key = KEY) => ReminderStore.open({ directory, crypto: new ScheduleCrypto(key), now: () => clock.now }) };
}

const snooze = (overrides: Partial<Extract<NewMeta, { kind: 'snooze' }>> = {}): NewMeta => ({
  kind: 'snooze',
  subject: 'Quarterly numbers',
  from: 'Dana Reyes <dana@example.test>',
  folder: 'INBOX',
  snoozed: { path: 'Snoozed' },
  messageId: '<q3@example.test>',
  flag: false,
  ...overrides,
});
const followUp = (overrides: Partial<Extract<NewMeta, { kind: 'followup' }>> = {}): NewMeta => ({
  kind: 'followup',
  subject: 'Contract draft',
  to: ['bob@example.test'],
  sentAt: T0,
  days: 3,
  messageId: '<sent@example.test>',
  ...overrides,
});

async function added(store: ReminderStore, meta: NewMeta, dueAt = T0 + HOUR, owner = ALICE) {
  const result = await store.add({ owner, dueAt, meta });
  assert.ok(result.ok);
  return result.job;
}

describe('ReminderStore', () => {
  it('stores jobs, lists them per owner and survives a restart', async () => {
    const { open } = await harness();
    const store = await open();
    const job = await added(store, snooze());
    await added(store, followUp(), T0 + DAY, BOB);

    assert.equal(job.status, 'waiting');
    assert.equal(job.kind, 'snooze');
    assert.deepEqual(store.jobsFor('ALICE@example.test').map((entry) => entry.id), [job.id]);
    assert.equal(store.job(job.id)?.meta?.kind, 'snooze');

    const reopened = await open();
    assert.equal(reopened.jobsFor(ALICE)[0]?.id, job.id);
    assert.equal(reopened.jobsFor(ALICE)[0]?.meta?.subject, 'Quarterly numbers');
    assert.equal(reopened.jobsFor(BOB).length, 1);
  });

  it('keeps the file owner-only, writes it whole, and seals everything about the message', async () => {
    const { directory, open } = await harness();
    const store = await open();
    await added(store, snooze({ subject: 'Salary review secret', from: 'boss@example.test', messageId: '<secret-id@example.test>', folder: 'Private/Folder' }));
    await added(store, followUp({ subject: 'Merger plans', to: ['lawyer@example.test'] }));

    assert.equal((await stat(directory)).mode & 0o777, 0o700);
    const file = path.join(directory, 'reminders.json');
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    const text = await readFile(file, 'utf8');
    for (const secret of ['Salary review', 'boss@', 'secret-id', 'Private/Folder', 'Merger', 'lawyer@']) assert.equal(text.includes(secret), false, secret);
    assert.equal((await readdir(directory)).filter((name) => name.endsWith('.tmp')).length, 0);
    assert.equal((JSON.parse(text) as { version: number }).version, 1);
  });

  it('cannot read jobs under another key and lists them as unreadable, never due', async () => {
    const { open, clock } = await harness();
    const store = await open();
    await added(store, snooze());

    const other = await open(randomBytes(32));
    const [job] = other.jobsFor(ALICE);
    assert.equal(job?.meta, undefined);
    clock.now = T0 + 2 * HOUR;
    assert.deepEqual(other.due(clock.now), []);
    assert.equal(await other.markWorking(job?.id ?? ''), false);
    // Unreadable jobs are forgotten a week after their time.
    await other.expire(T0 + HOUR + 6 * DAY);
    assert.equal(other.jobsFor(ALICE).length, 1);
    await other.expire(T0 + HOUR + 8 * DAY);
    assert.equal(other.jobsFor(ALICE).length, 0);
  });

  it('refuses a damaged or newer file and leaves it as it was', async () => {
    const { directory, open } = await harness();
    await open();
    const file = path.join(directory, 'reminders.json');
    for (const content of ['{not json', JSON.stringify({ version: 2, jobs: [] }), JSON.stringify({ version: 1, jobs: [{ id: 'x' }] })]) {
      await writeFile(file, content);
      await assert.rejects(open(), ReminderStoreError);
      assert.equal(await readFile(file, 'utf8'), content);
    }
  });

  it('rejects a job listed twice and an owner that is not normalised', async () => {
    const { directory, open } = await harness();
    const store = await open();
    const job = await added(store, snooze());
    const file = path.join(directory, 'reminders.json');
    const parsed = JSON.parse(await readFile(file, 'utf8')) as { jobs: { owner: string }[] };
    const [record] = parsed.jobs;
    assert.ok(record);
    await writeFile(file, JSON.stringify({ ...parsed, jobs: [record, record] }));
    await assert.rejects(open(), ReminderStoreError);
    await writeFile(file, JSON.stringify({ ...parsed, jobs: [{ ...record, owner: 'ALICE@example.test' }] }));
    await assert.rejects(open(), ReminderStoreError);
    assert.ok(job.id);
  });

  it('stops the container when the directory cannot be used', async () => {
    const { directory } = await harness();
    const blocker = path.join(path.dirname(directory), 'blocker');
    await writeFile(blocker, 'a file where a directory should be');
    await assert.rejects(ReminderStore.open({ directory: path.join(blocker, 'queue'), crypto: new ScheduleCrypto(KEY) }), ReminderStoreError);
  });

  it('keeps at most MAX_JOBS_PER_USER jobs per person', async () => {
    const { open } = await harness();
    const store = await open();
    for (let index = 0; index < MAX_JOBS_PER_USER; index += 1) await added(store, snooze({ subject: `Message ${index}` }));
    assert.deepEqual(await store.add({ owner: ALICE, dueAt: T0, meta: snooze() }), { ok: false, reason: 'user_limit' });
    assert.ok((await store.add({ owner: BOB, dueAt: T0, meta: snooze() })).ok);
  });

  it('refuses details that do not fit the schema', async () => {
    const { open } = await harness();
    const store = await open();
    assert.throws(() => store.add({ owner: ALICE, dueAt: T0, meta: followUp({ to: [] }) }));
    assert.throws(() => store.add({ owner: ALICE, dueAt: T0, meta: followUp({ to: ['not an address'] }) }));
    assert.throws(() => store.add({ owner: ALICE, dueAt: T0, meta: { ...snooze(), body: 'text of the message' } as unknown as NewMeta }));
  });

  describe('handling a job', () => {
    it('lists only jobs that are waiting, past their time and past their retry wait', async () => {
      const { open } = await harness();
      const store = await open();
      const early = await added(store, snooze(), T0 + 5 * HOUR);
      const first = await added(store, snooze(), T0 + HOUR);
      const second = await added(store, followUp(), T0 + 2 * HOUR);

      assert.deepEqual(store.due(T0), []);
      assert.deepEqual(store.due(T0 + 3 * HOUR).map((job) => job.id), [first.id, second.id]);
      await store.markWorking(first.id);
      await store.apply(first.id, { do: 'retry', notBefore: T0 + 4 * HOUR });
      assert.deepEqual(store.due(T0 + 3 * HOUR).map((job) => job.id), [second.id]);
      assert.deepEqual(store.due(T0 + 4 * HOUR).map((job) => job.id), [first.id, second.id]);
      assert.ok(early.id);
    });

    it('writes "working" to disk before anything is done, and only for a waiting job', async () => {
      const { directory, open } = await harness();
      const store = await open();
      const job = await added(store, snooze());
      assert.equal(await store.markWorking(job.id), true);
      assert.equal(await store.markWorking(job.id), false);
      assert.equal(await store.markWorking('missing-id'), false);
      const stored = JSON.parse(await readFile(path.join(directory, 'reminders.json'), 'utf8')) as { jobs: { status: string }[] };
      assert.equal(stored.jobs[0]?.status, 'working');
    });

    it('puts a job that was working back to waiting after a crash, counting the try', async () => {
      const { open } = await harness();
      const store = await open();
      const job = await added(store, snooze());
      await store.markWorking(job.id);

      const [recovered] = (await open()).jobsFor(ALICE);
      assert.equal(recovered?.status, 'waiting');
      assert.equal(recovered?.attempts, 1);
    });

    it('applies each plan', async () => {
      const { open, clock } = await harness();
      const store = await open();
      const run = async (plan: Parameters<ReminderStore['apply']>[1], meta: NewMeta = snooze()) => {
        const job = await added(store, meta);
        await store.markWorking(job.id);
        await store.apply(job.id, plan);
        return store.job(job.id);
      };

      clock.now = T0 + 10 * HOUR;
      const returned = await run({ do: 'returned' });
      assert.equal(returned?.status, 'returned');
      assert.equal(returned?.finishedAt, clock.now);
      assert.equal((await run({ do: 'due' }, followUp()))?.status, 'due');
      assert.equal(await run({ do: 'remove' }), undefined);
      const retried = await run({ do: 'retry', notBefore: T0 + 11 * HOUR });
      assert.equal(retried?.status, 'waiting');
      assert.equal(retried?.attempts, 1);
      assert.equal(retried?.notBefore, T0 + 11 * HOUR);
      const held = await run({ do: 'hold' });
      assert.equal(held?.status, 'waiting');
      assert.equal(held?.attempts, 0);
      assert.equal(held?.notBefore, undefined);
      const failed = await run({ do: 'attention', error: 'It broke' });
      assert.equal(failed?.status, 'attention');
      assert.equal(failed?.meta?.error, 'It broke');
    });

    it('ignores a plan for a job that is not being handled', async () => {
      const { open } = await harness();
      const store = await open();
      const job = await added(store, snooze());
      await store.apply(job.id, { do: 'remove' });
      assert.equal(store.job(job.id)?.status, 'waiting');
    });
  });

  describe('changes by the person', () => {
    it('reschedules a waiting, due or failed job back to waiting with the new time', async () => {
      const { open, clock } = await harness();
      const store = await open();
      const job = await added(store, followUp());
      await store.markWorking(job.id);
      await store.apply(job.id, { do: 'attention', error: 'Gave up' });
      clock.now = T0 + HOUR;

      const result = await store.reschedule(ALICE, job.id, T0 + 2 * DAY);
      assert.equal(result.result, 'ok');
      const again = store.job(job.id);
      assert.equal(again?.status, 'waiting');
      assert.equal(again?.dueAt, T0 + 2 * DAY);
      assert.equal(again?.attempts, 0);
      assert.equal(again?.finishedAt, undefined);
      assert.equal(again?.meta?.error, undefined);
    });

    it('does not reschedule someone else\'s job, a job being handled, or a snooze that already returned', async () => {
      const { open } = await harness();
      const store = await open();
      const job = await added(store, snooze());
      assert.deepEqual(await store.reschedule(BOB, job.id, T0), { result: 'not_found' });
      assert.deepEqual(await store.reschedule(ALICE, 'nope', T0), { result: 'not_found' });
      await store.markWorking(job.id);
      assert.deepEqual(await store.reschedule(ALICE, job.id, T0), { result: 'busy' });
      await store.apply(job.id, { do: 'returned' });
      assert.deepEqual(await store.reschedule(ALICE, job.id, T0), { result: 'invalid' });
    });

    it('marks a follow-up due once its time has passed, and nothing else', async () => {
      const { open } = await harness();
      const store = await open();
      const follow = await added(store, followUp(), T0 + HOUR);
      const snoozed = await added(store, snooze(), T0 + HOUR);
      assert.deepEqual(await store.markDue(ALICE, follow.id, T0), { result: 'invalid' });
      assert.equal((await store.markDue(ALICE, follow.id, T0 + HOUR)).result, 'ok');
      assert.equal(store.job(follow.id)?.status, 'due');
      assert.deepEqual(await store.markDue(ALICE, snoozed.id, T0 + 2 * HOUR), { result: 'invalid' });
      assert.deepEqual(await store.markDue(BOB, follow.id, T0 + 2 * HOUR), { result: 'not_found' });
    });

    it('records where a snoozed message landed, for snoozes only', async () => {
      const { open } = await harness();
      const store = await open();
      const snoozed = await added(store, snooze());
      const follow = await added(store, followUp());
      assert.equal((await store.locate(ALICE, snoozed.id, 42)).result, 'ok');
      const meta = store.job(snoozed.id)?.meta;
      assert.equal(meta?.kind === 'snooze' ? meta.snoozed.uid : undefined, 42);
      assert.deepEqual(await store.locate(ALICE, follow.id, 42), { result: 'invalid' });
      assert.deepEqual(await store.locate(BOB, snoozed.id, 42), { result: 'not_found' });
      assert.equal((await open()).jobsFor(ALICE).find((entry) => entry.id === snoozed.id)?.meta?.kind, 'snooze');
    });

    it('removes only the owner\'s job, and not while it is being handled', async () => {
      const { open } = await harness();
      const store = await open();
      const job = await added(store, snooze());
      assert.equal(await store.remove(BOB, job.id), 'not_found');
      await store.markWorking(job.id);
      assert.equal(await store.remove(ALICE, job.id), 'busy');
      await store.apply(job.id, { do: 'hold' });
      assert.equal(await store.remove(ALICE, job.id), 'removed');
      assert.equal(store.job(job.id), undefined);
      assert.equal(await store.remove(ALICE, job.id), 'not_found');
    });
  });

  it('forgets finished jobs when their retention is over', async () => {
    const { open, clock } = await harness();
    const store = await open();
    const returned = await added(store, snooze());
    const due = await added(store, followUp());
    const waiting = await added(store, snooze(), T0 + 400 * DAY);
    await store.markWorking(returned.id);
    await store.apply(returned.id, { do: 'returned' });
    await store.markWorking(due.id);
    await store.apply(due.id, { do: 'due' });

    await store.expire(clock.now + RETENTION_MS.returned - 1);
    assert.equal(store.jobsFor(ALICE).length, 3);
    await store.expire(clock.now + RETENTION_MS.returned + 1);
    assert.deepEqual(store.jobsFor(ALICE).map((entry) => entry.id).sort(), [due.id, waiting.id].sort());
    await store.expire(clock.now + RETENTION_MS.due + 1);
    assert.deepEqual(store.jobsFor(ALICE).map((entry) => entry.id), [waiting.id]);
  });

  it('undoes a change that could not be written', async () => {
    const { directory, open } = await harness();
    const store = await open();
    const job = await added(store, snooze());
    await chmod(directory, 0o500);
    if (process.getuid?.() === 0) return;
    await assert.rejects(store.markWorking(job.id));
    assert.equal(store.job(job.id)?.status, 'waiting');
    await chmod(directory, 0o700);
    assert.equal(await store.markWorking(job.id), true);
  });
});
