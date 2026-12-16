import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmod, mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { ScheduleCrypto } from '../server/schedule-crypto.ts';
import {
  FINISHED_RETENTION_MS,
  JOB_NOT_SENT_RESTART,
  MAX_FINISHED_PER_USER,
  ScheduleStore,
  ScheduleStoreError,
  type JobMeta,
  type StoreLimits,
} from '../server/schedule-store.ts';
import { rm } from 'node:fs/promises';

const T0 = Date.UTC(2030, 0, 1, 12, 0, 0);
const HOUR = 3_600_000;
const ALICE = 'alice@example.test';
const BOB = 'bob@example.test';
const KEY = randomBytes(32);
const LIMITS: StoreLimits = { maxPendingPerUser: 5, maxPendingTotal: 50, maxMessageBytes: 1000, maxTotalBytes: 5000 };

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    await chmod(directory, 0o700).catch(() => undefined);
    await rm(directory, { recursive: true, force: true });
  }
});

async function tempDirectory(): Promise<string> {
  const directory = path.join(await mkdtemp(path.join(os.tmpdir(), 'schedule-store-')), 'queue');
  directories.push(path.dirname(directory));
  return directory;
}

interface Harness {
  directory: string;
  clock: { now: number };
  open(overrides?: { key?: Buffer; limits?: Partial<StoreLimits> }): Promise<ScheduleStore>;
}

async function harness(): Promise<Harness> {
  const directory = await tempDirectory();
  const clock = { now: T0 };
  return {
    directory,
    clock,
    open: (overrides = {}) =>
      ScheduleStore.open({ directory, crypto: new ScheduleCrypto(overrides.key ?? KEY), limits: { ...LIMITS, ...overrides.limits }, now: () => clock.now }),
  };
}

function meta(overrides: Partial<JobMeta> = {}): JobMeta {
  return {
    summary: { to: ['Bob <bob@example.test>'], subject: 'Quarterly numbers' },
    envelope: { from: ALICE, to: ['bob@example.test'] },
    sentFolder: 'Sent',
    draft: { accountId: '0', folder: 'Drafts', uid: 7, draftId: 'newDraft-1' },
    ...overrides,
  };
}

const message = (text = 'Subject: Quarterly numbers\r\n\r\nSecret body text\r\n'): Buffer => Buffer.from(text);

async function addJob(store: ScheduleStore, owner = ALICE, sendAt = T0 + HOUR, text?: string): Promise<string> {
  const result = await store.add({ owner, sendAt, meta: meta(), message: message(text) });
  assert.ok(result.ok, JSON.stringify(result));
  return result.job.id;
}

describe('persistence', () => {
  it('creates an owner-only directory and queue file and survives a restart', async () => {
    const h = await harness();
    const store = await h.open();
    const id = await addJob(store);
    await store.putCredential(ALICE, 'app-password-123', 'ok');
    for (const [target, mode] of [[h.directory, 0o700], [path.join(h.directory, 'blobs'), 0o700], [path.join(h.directory, 'queue.json'), 0o600]] as const) {
      assert.equal((await stat(target)).mode & 0o777, mode, target);
    }
    for (const name of await readdir(path.join(h.directory, 'blobs'))) assert.equal((await stat(path.join(h.directory, 'blobs', name))).mode & 0o777, 0o600);

    const reopened = await h.open();
    const [job] = reopened.jobsFor(ALICE);
    assert.equal(job?.id, id);
    assert.equal(job?.status, 'pending');
    assert.deepEqual(job?.meta?.summary, meta().summary);
    assert.equal((await reopened.readMessage(id))?.toString(), message().toString());
    assert.equal(reopened.readPassword(ALICE), 'app-password-123');
    assert.equal(reopened.credential(ALICE)?.readable, true);
  });

  it('writes nothing readable to disk: no recipient, subject, body or password', async () => {
    const h = await harness();
    const store = await h.open();
    await addJob(store);
    await store.putCredential(ALICE, 'app-password-123', 'ok');
    const files = [path.join(h.directory, 'queue.json'), ...(await readdir(path.join(h.directory, 'blobs'))).map((name) => path.join(h.directory, 'blobs', name))];
    for (const file of files) {
      const text = (await readFile(file)).toString('latin1');
      assert.doesNotMatch(text, /Secret body|bob@example|Quarterly|app-password|newDraft|Drafts/, file);
    }
  });

  it('leaves no temporary files behind and removes stale ones on start', async () => {
    const h = await harness();
    const store = await h.open();
    await addJob(store);
    await store.putCredential(ALICE, 'pw', 'ok');
    assert.deepEqual((await readdir(h.directory)).sort(), ['blobs', 'queue.json']);
    await writeFile(path.join(h.directory, 'queue.json.abc123.tmp'), 'half written');
    await h.open();
    assert.deepEqual((await readdir(h.directory)).sort(), ['blobs', 'queue.json']);
  });

  it('is append safe: parallel changes all land and the file stays valid', async () => {
    const h = await harness();
    const store = await h.open({ limits: { maxPendingPerUser: 100, maxTotalBytes: 1_000_000 } });
    await Promise.all(Array.from({ length: 25 }, (_, index) => addJob(store, ALICE, T0 + HOUR + index)));
    const reopened = await h.open({ limits: { maxPendingPerUser: 100, maxTotalBytes: 1_000_000 } });
    assert.equal(reopened.jobsFor(ALICE).length, 25);
    assert.equal((await readdir(path.join(h.directory, 'blobs'))).length, 25);
  });
});

describe('validation on load', () => {
  it('refuses a damaged queue file and does not touch it', async () => {
    const h = await harness();
    await (await h.open()).putCredential(ALICE, 'pw', 'ok');
    const file = path.join(h.directory, 'queue.json');
    for (const bad of ['{not json', '[]', '{"version":2,"credentials":{},"jobs":[]}', '{"version":1,"credentials":{},"jobs":[],"extra":1}', '']) {
      await writeFile(file, bad);
      await assert.rejects(h.open(), ScheduleStoreError, bad);
      assert.equal(await readFile(file, 'utf8'), bad, 'the file was not changed');
    }
  });

  it('refuses duplicate ids, owners that are not normalised and unsafe ids', async () => {
    const h = await harness();
    const store = await h.open();
    const id = await addJob(store);
    const file = path.join(h.directory, 'queue.json');
    const good = JSON.parse(await readFile(file, 'utf8')) as { jobs: Record<string, unknown>[] };
    const [job] = good.jobs;
    for (const jobs of [[job, job], [{ ...job, owner: 'Alice@Example.test' }], [{ ...job, id: '../../etc/passwd' }], [{ ...job, id: 'short' }]]) {
      await writeFile(file, JSON.stringify({ ...good, jobs }));
      await assert.rejects(h.open(), ScheduleStoreError);
    }
    assert.ok(id);
  });

  it('refuses a directory it cannot use', async () => {
    const h = await harness();
    await writeFile(path.dirname(h.directory) + '/blocker', 'a file');
    await assert.rejects(
      ScheduleStore.open({ directory: path.join(path.dirname(h.directory), 'blocker', 'queue'), crypto: new ScheduleCrypto(KEY), limits: LIMITS }),
      ScheduleStoreError,
    );
  });
});

describe('caps', () => {
  it('limits pending jobs per owner, and frees a slot when one ends', async () => {
    const h = await harness();
    const store = await h.open({ limits: { maxPendingPerUser: 2 } });
    const first = await addJob(store);
    await addJob(store);
    assert.deepEqual(await store.add({ owner: ALICE, sendAt: T0 + HOUR, meta: meta(), message: message() }), { ok: false, reason: 'user_limit' });
    assert.ok((await store.add({ owner: BOB, sendAt: T0 + HOUR, meta: meta(), message: message() })).ok, 'another owner is not affected');
    assert.equal(await store.remove(ALICE, first), 'removed');
    assert.ok((await store.add({ owner: ALICE, sendAt: T0 + HOUR, meta: meta(), message: message() })).ok);
  });

  it('limits one message and all stored bytes', async () => {
    const h = await harness();
    const store = await h.open({ limits: { maxMessageBytes: 100, maxTotalBytes: 250, maxPendingPerUser: 50 } });
    assert.deepEqual(await store.add({ owner: ALICE, sendAt: T0 + HOUR, meta: meta(), message: Buffer.alloc(101) }), { ok: false, reason: 'too_large' });
    assert.ok((await store.add({ owner: ALICE, sendAt: T0 + HOUR, meta: meta(), message: Buffer.alloc(100) })).ok);
    assert.ok((await store.add({ owner: BOB, sendAt: T0 + HOUR, meta: meta(), message: Buffer.alloc(100) })).ok);
    assert.deepEqual(await store.add({ owner: 'carol@example.test', sendAt: T0 + HOUR, meta: meta(), message: Buffer.alloc(100) }), { ok: false, reason: 'total_limit' });
  });

  it('limits pending jobs overall', async () => {
    const h = await harness();
    const store = await h.open({ limits: { maxPendingTotal: 2 } });
    await addJob(store, ALICE);
    await addJob(store, BOB);
    assert.deepEqual(await store.add({ owner: 'carol@example.test', sendAt: T0 + HOUR, meta: meta(), message: message() }), { ok: false, reason: 'total_limit' });
  });

  it('holds the caps under parallel requests', async () => {
    const h = await harness();
    const store = await h.open({ limits: { maxPendingPerUser: 5, maxTotalBytes: 1_000_000 } });
    const results = await Promise.all(Array.from({ length: 30 }, () => store.add({ owner: ALICE, sendAt: T0 + HOUR, meta: meta(), message: message() })));
    assert.equal(results.filter((result) => result.ok).length, 5);
    assert.equal((await readdir(path.join(h.directory, 'blobs'))).length, 5);
  });

  it('keeps the newest finished jobs per owner and forgets old ones', async () => {
    const h = await harness();
    const store = await h.open({ limits: { maxPendingPerUser: 5, maxPendingTotal: 500, maxTotalBytes: 1_000_000 } });
    for (let index = 0; index < MAX_FINISHED_PER_USER + 5; index += 1) {
      const id = await addJob(store, ALICE, T0 + index);
      h.clock.now = T0 + HOUR + index;
      await store.markSending(id);
      await store.finish(id, { status: 'sent', copy: 'filed' });
    }
    await addJob(store);
    assert.equal(store.jobsFor(ALICE).length, MAX_FINISHED_PER_USER);
    h.clock.now += FINISHED_RETENTION_MS + 1;
    await store.expire(h.clock.now);
    assert.deepEqual(store.jobsFor(ALICE).map((job) => job.status), ['pending']);
  });
});

describe('crash recovery and at-most-once', () => {
  it('writes "sending" to disk before returning, so a crash never leads to a second send', async () => {
    const h = await harness();
    const store = await h.open();
    const id = await addJob(store);
    assert.equal(await store.markSending(id), true);
    assert.equal(await store.markSending(id), false, 'a second claim fails');
    // The process dies here: a new process reads what was written.
    const afterCrash = await h.open();
    const job = afterCrash.job(id);
    assert.equal(job?.status, 'failed');
    assert.equal(job?.meta?.error, JOB_NOT_SENT_RESTART);
    assert.equal(job?.delivered, false);
    assert.equal(afterCrash.due(T0 + 10 * HOUR).length, 0, 'never due again');
    assert.equal(await afterCrash.readMessage(id), undefined, 'the stored message is gone');
    assert.deepEqual(await readdir(path.join(h.directory, 'blobs')), []);
  });

  it('knows that a delivered message was sent even if the process died before the Sent copy', async () => {
    const h = await harness();
    const store = await h.open();
    const id = await addJob(store);
    await store.markSending(id);
    await store.markDelivered(id);
    const afterCrash = await h.open();
    assert.equal(afterCrash.job(id)?.status, 'sent');
    assert.equal(afterCrash.job(id)?.copy, 'not_filed');
    assert.equal(afterCrash.due(T0 + 10 * HOUR).length, 0);
  });

  it('only retries a job that went back to pending on purpose', async () => {
    const h = await harness();
    const store = await h.open();
    const id = await addJob(store, ALICE, T0 + 1000);
    await store.markSending(id);
    await store.retryLater(id, T0 + 5000);
    assert.equal(store.job(id)?.attempts, 1);
    assert.equal(store.due(T0 + 2000).length, 0, 'waits for the retry time');
    assert.equal(store.due(T0 + 5000).length, 1);
    await store.retryLater(id, T0 + 9000);
    assert.equal(store.job(id)?.status, 'pending', 'retryLater only applies to a job being sent');
    assert.equal(store.job(id)?.attempts, 1);
  });

  it('fails a pending job whose message file is missing, and removes files nobody uses', async () => {
    const h = await harness();
    const store = await h.open();
    const id = await addJob(store);
    await rm(path.join(h.directory, 'blobs', `${id}.msg`));
    await writeFile(path.join(h.directory, 'blobs', 'orphan.msg'), 'x');
    const reopened = await h.open();
    assert.equal(reopened.job(id)?.status, 'failed');
    assert.match(reopened.job(id)?.meta?.error ?? '', /missing/);
    assert.deepEqual(await readdir(path.join(h.directory, 'blobs')), []);
  });

  it('deletes the message and keeps only a summary when a job ends', async () => {
    const h = await harness();
    const store = await h.open();
    const id = await addJob(store);
    await store.markSending(id);
    await store.finish(id, { status: 'sent', copy: 'filed', note: 'one recipient refused' });
    assert.deepEqual(await readdir(path.join(h.directory, 'blobs')), []);
    const reopened = await h.open();
    const job = reopened.job(id);
    assert.equal(job?.status, 'sent');
    assert.equal(job?.meta?.envelope, undefined);
    assert.equal(job?.meta?.sentFolder, undefined);
    assert.equal(job?.meta?.note, 'one recipient refused');
    assert.deepEqual(job?.meta?.summary, meta().summary);
  });
});

describe('records that cannot be decrypted', () => {
  it('shows them as unreadable, never sends them and lets the owner remove them', async () => {
    const h = await harness();
    const store = await h.open();
    const id = await addJob(store, ALICE, T0 + 1000);
    await store.putCredential(ALICE, 'pw', 'ok');
    const rotated = await h.open({ key: randomBytes(32) });
    const job = rotated.job(id);
    assert.equal(job?.status, 'pending');
    assert.equal(job?.meta, undefined, 'needs attention');
    assert.equal(rotated.due(T0 + HOUR).length, 0, 'never due');
    assert.equal(await rotated.readMessage(id), undefined);
    assert.equal(rotated.readPassword(ALICE), undefined);
    assert.equal(rotated.credential(ALICE)?.readable, false);
    assert.equal(await rotated.remove(BOB, id), 'not_found');
    assert.equal(await rotated.remove(ALICE, id), 'removed');
    assert.deepEqual(await readdir(path.join(h.directory, 'blobs')), []);
  });

  it('replaces an unreadable app password when the user enters it again, and works again with the old key restored', async () => {
    const h = await harness();
    await (await h.open()).putCredential(ALICE, 'old', 'ok');
    const rotated = await h.open({ key: randomBytes(32) });
    await rotated.putCredential(ALICE, 'new', 'rejected');
    assert.equal(rotated.readPassword(ALICE), 'new');
    assert.equal(rotated.credential(ALICE)?.readable, true);
    assert.equal(rotated.credential(ALICE)?.imap, 'rejected');
  });

  it('forgets unreadable jobs a day after their send time', async () => {
    const h = await harness();
    const id = await addJob(await h.open());
    const rotated = await h.open({ key: randomBytes(32) });
    await rotated.expire(T0 + HOUR + FINISHED_RETENTION_MS - 1);
    assert.ok(rotated.job(id));
    await rotated.expire(T0 + HOUR + FINISHED_RETENTION_MS + 1);
    assert.equal(rotated.job(id), undefined);
  });

  it('fails closed when a stored message file is changed, and when two are swapped', async () => {
    const h = await harness();
    const store = await h.open();
    const first = await addJob(store, ALICE, T0 + HOUR, 'first message');
    const second = await addJob(store, ALICE, T0 + HOUR, 'second message');
    const firstFile = path.join(h.directory, 'blobs', `${first}.msg`);
    const secondFile = path.join(h.directory, 'blobs', `${second}.msg`);
    const [a, b] = [await readFile(firstFile), await readFile(secondFile)];
    await writeFile(firstFile, b);
    await writeFile(secondFile, a);
    assert.equal(await store.readMessage(first), undefined, 'a swapped file does not open');
    assert.equal(await store.readMessage(second), undefined);
    await writeFile(firstFile, a);
    assert.equal((await store.readMessage(first))?.toString(), 'first message');
    const flipped = Buffer.from(a);
    flipped[flipped.length - 20] = (flipped.at(-20) ?? 0) ^ 1;
    await writeFile(firstFile, flipped);
    assert.equal(await store.readMessage(first), undefined, 'a changed byte does not open');
  });

  it('fails closed when the sealed details in the index are changed', async () => {
    const h = await harness();
    const id = await addJob(await h.open());
    const file = path.join(h.directory, 'queue.json');
    const index = JSON.parse(await readFile(file, 'utf8')) as { jobs: { meta: string }[] };
    const sealed = Buffer.from(index.jobs[0]?.meta ?? '', 'base64');
    sealed[sealed.length - 3] = (sealed.at(-3) ?? 0) ^ 1;
    const record = index.jobs[0];
    assert.ok(record);
    record.meta = sealed.toString('base64');
    await writeFile(file, JSON.stringify(index));
    assert.equal((await h.open()).job(id)?.meta, undefined);
  });

  it('does not let one owner use another owner\'s sealed record', async () => {
    const h = await harness();
    const store = await h.open();
    await store.putCredential(ALICE, 'alice-password', 'ok');
    await store.putCredential(BOB, 'bob-password', 'ok');
    const file = path.join(h.directory, 'queue.json');
    const index = JSON.parse(await readFile(file, 'utf8')) as { credentials: Record<string, { sealed: string }> };
    const aliceSealed = index.credentials[ALICE]?.sealed ?? '';
    const bobRecord = index.credentials[BOB];
    assert.ok(bobRecord);
    bobRecord.sealed = aliceSealed;
    await writeFile(file, JSON.stringify(index));
    const swapped = await h.open();
    assert.equal(swapped.readPassword(BOB), undefined, 'a copied record does not open for another owner');
    assert.equal(swapped.readPassword(ALICE), 'alice-password');
  });
});

describe('app passwords', () => {
  it('stores, updates and removes them, failing the owner\'s pending jobs when removed', async () => {
    const h = await harness();
    const store = await h.open();
    assert.equal(store.credential(ALICE), undefined);
    await store.putCredential(ALICE, 'one', 'not_configured');
    assert.equal(await store.updateCredential(ALICE, { copyToSelf: true }), true);
    await store.putCredential(ALICE, 'two', 'ok');
    assert.equal(store.credential(ALICE)?.copyToSelf, true, 'replacing the password keeps the option');
    assert.equal(store.readPassword(ALICE), 'two');
    assert.equal(await store.updateCredential(BOB, { copyToSelf: true }), false);
    const mine = await addJob(store, ALICE);
    const theirs = await addJob(store, BOB);
    assert.equal(await store.removeCredential(ALICE, 'Removed.'), 1);
    assert.equal(store.credential(ALICE), undefined);
    assert.equal(store.readPassword(ALICE), undefined);
    assert.equal(store.job(mine)?.status, 'failed');
    assert.equal(store.job(mine)?.meta?.error, 'Removed.');
    assert.equal(store.job(theirs)?.status, 'pending');
    assert.deepEqual(await readdir(path.join(h.directory, 'blobs')), [`${theirs}.msg`]);
  });

  it('keeps the old state when a change cannot be written', async (t) => {
    if (process.getuid?.() === 0) {
      t.skip('permissions are not enforced for root');
      return;
    }
    const h = await harness();
    const store = await h.open();
    await store.putCredential(ALICE, 'one', 'ok');
    await chmod(h.directory, 0o500);
    await assert.rejects(store.putCredential(ALICE, 'two', 'ok'));
    await assert.rejects(store.add({ owner: ALICE, sendAt: T0 + HOUR, meta: meta(), message: message() }));
    await chmod(h.directory, 0o700);
    assert.equal(store.readPassword(ALICE), 'one');
    assert.equal(store.jobsFor(ALICE).length, 0);
    assert.deepEqual(await readdir(path.join(h.directory, 'blobs')), []);
    await store.putCredential(ALICE, 'three', 'ok');
    assert.equal(store.readPassword(ALICE), 'three');
  });
});

describe('app passwords created in mailcow', () => {
  it('remembers the name and id with the credential, across a restart', async () => {
    const h = await harness();
    const store = await h.open();
    await store.putCredential(ALICE, 'secret-password-1', 'ok', { name: 'astral-mail scheduled send aaaaaa', id: 7 });
    assert.deepEqual((await h.open()).credential(ALICE)?.managed, { name: 'astral-mail scheduled send aaaaaa', id: 7 });
    assert.equal(store.readPassword(ALICE), 'secret-password-1');
    assert.doesNotMatch(await readFile(path.join(h.directory, 'queue.json'), 'utf8'), /secret-password-1/);
  });

  it('queues the previous one for deletion in the same write when it is replaced, and settles the note written before creating', async () => {
    const h = await harness();
    const store = await h.open();
    await store.putCredential(ALICE, 'one', 'ok', { name: 'astral-mail scheduled send aaaaaa', id: 7 });
    assert.equal(await store.addPendingRevocation(ALICE, { name: 'astral-mail scheduled send bbbbbb' }), true);
    await store.putCredential(ALICE, 'two', 'ok', { name: 'astral-mail scheduled send bbbbbb', id: 8 });
    assert.deepEqual(store.pendingRevocations(ALICE).map((entry) => [entry.name, entry.id]), [['astral-mail scheduled send aaaaaa', 7]]);
    const again = await h.open();
    assert.equal(again.pendingRevocations(ALICE).length, 1);
    await again.settlePendingRevocation(ALICE, 'astral-mail scheduled send aaaaaa');
    assert.deepEqual((await h.open()).pendingRevocations(ALICE), []);
    assert.deepEqual((await h.open()).usersWithPendingRevocations(), []);
  });

  it('queues it when a pasted password replaces it, and when it is removed', async () => {
    const h = await harness();
    const store = await h.open();
    await store.putCredential(ALICE, 'one', 'ok', { name: 'astral-mail scheduled send aaaaaa', id: 7 });
    await store.putCredential(ALICE, 'pasted', 'ok');
    assert.equal(store.credential(ALICE)?.managed, undefined);
    assert.equal(store.pendingRevocations(ALICE).length, 1);
    await store.putCredential(BOB, 'one', 'ok', { name: 'astral-mail scheduled send cccccc' });
    await store.removeCredential(BOB, 'gone');
    assert.deepEqual(store.pendingRevocations(BOB).map((entry) => entry.name), ['astral-mail scheduled send cccccc']);
    assert.deepEqual(store.usersWithPendingRevocations().sort(), [ALICE, BOB]);
    await store.removeCredential(ALICE, 'gone');
    assert.equal(store.pendingRevocations(ALICE).length, 1, 'removing a pasted password adds nothing');
  });

  it('counts failed attempts, caps how many wait, and ignores a repeated note', async () => {
    const h = await harness();
    const store = await h.open();
    assert.equal(await store.addPendingRevocation(ALICE, { name: 'astral-mail scheduled send aaaaaa' }), true);
    assert.equal(await store.addPendingRevocation(ALICE, { name: 'astral-mail scheduled send aaaaaa' }), true);
    await store.notePendingFailure(ALICE, 'astral-mail scheduled send aaaaaa', 'unreachable');
    assert.deepEqual(store.pendingRevocations(ALICE).map((entry) => [entry.attempts, entry.error]), [[1, 'unreachable']]);
    for (let count = 0; count < 9; count += 1) assert.equal(await store.addPendingRevocation(ALICE, { name: `astral-mail scheduled send x${count}` }), true);
    assert.equal(await store.addPendingRevocation(ALICE, { name: 'astral-mail scheduled send over' }), false);
    assert.equal(store.pendingRevocations(ALICE).length, 10);
  });

  it('does not write the note into the file when there is none, so an older reader still understands it', async () => {
    const h = await harness();
    const store = await h.open();
    await store.putCredential(ALICE, 'one', 'ok');
    assert.equal('pending' in JSON.parse(await readFile(path.join(h.directory, 'queue.json'), 'utf8')), false);
  });
});
