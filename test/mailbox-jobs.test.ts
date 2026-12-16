import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { MailboxJobs, changeBody, registerBody, type RegisterInput } from '../server/mailbox-jobs.ts';
import { RETENTION_MS, RETRY_DELAYS_MS, type ReplyCandidate } from '../server/mailbox-jobs-model.ts';
import { ReminderStore } from '../server/mailbox-jobs-store.ts';
import { ScheduleCrypto } from '../server/schedule-crypto.ts';
import { ImapFailure, type MailboxAccess, type ReplySearch, type ReturnRequest } from '../server/schedule-imap.ts';
import type { CredentialInfo, ImapState } from '../server/schedule-store.ts';
import { LoginThrottle } from '../server/throttle.ts';

const T0 = Date.UTC(2030, 0, 1, 12, 0, 0);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ALICE = 'alice@example.test';
const BOB = 'bob@example.test';
const PASSWORD = 'app-password-1';

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

class FakeCredentials {
  public readonly info = new Map<string, { imap: ImapState; rejected: boolean; readable: boolean }>();
  public readonly passwords = new Map<string, string>();
  public readonly updates: { user: string; patch: { imap?: ImapState; rejected?: boolean } }[] = [];

  public constructor(users: readonly string[] = [ALICE]) {
    for (const user of users) this.set(user, {});
  }

  public set(user: string, patch: Partial<{ imap: ImapState; rejected: boolean; readable: boolean }>): void {
    this.info.set(user, { imap: 'ok', rejected: false, readable: true, ...this.info.get(user), ...patch });
    this.passwords.set(user, PASSWORD);
  }

  public credential(user: string): CredentialInfo | undefined {
    const info = this.info.get(user);
    return info ? { createdAt: T0, copyToSelf: false, ...info } : undefined;
  }

  public readPassword(user: string): string | undefined {
    return this.passwords.get(user);
  }

  public updateCredential(user: string, patch: { imap?: ImapState; rejected?: boolean }): Promise<boolean> {
    this.updates.push({ user, patch });
    const info = this.info.get(user);
    if (info) this.info.set(user, { ...info, ...patch });
    return Promise.resolve(info !== undefined);
  }
}

class FakeAccess implements MailboxAccess {
  public readonly returns: ReturnRequest[] = [];
  public readonly searches: ReplySearch[] = [];
  public onReturn: (request: ReturnRequest) => Promise<'moved' | 'missing'> = () => Promise.resolve('moved');
  public onFind: (search: ReplySearch) => Promise<ReplyCandidate[]> = () => Promise.resolve([]);

  public returnSnoozed(request: ReturnRequest): Promise<'moved' | 'missing'> {
    this.returns.push(request);
    return this.onReturn(request);
  }

  public findReplies(search: ReplySearch): Promise<ReplyCandidate[]> {
    this.searches.push(search);
    return this.onFind(search);
  }
}

interface Harness {
  directory: string;
  clock: { now: number };
  credentials: FakeCredentials;
  access: FakeAccess;
  throttle: LoginThrottle;
  store: ReminderStore;
  jobs: MailboxJobs;
  logs: { fields: object; message: string }[];
  reopen(): Promise<MailboxJobs>;
}

async function harness(options: { users?: string[]; withAccess?: boolean } = {}): Promise<Harness> {
  const directory = path.join(await mkdtemp(path.join(os.tmpdir(), 'reminders-')), 'queue');
  directories.push(path.dirname(directory));
  const clock = { now: T0 };
  const key = randomBytes(32);
  const credentials = new FakeCredentials(options.users);
  const access = new FakeAccess();
  const throttle = new LoginThrottle({ windowMs: 600_000, maxPerIp: 5, maxPerUser: 5, maxGlobal: 6 }, () => clock.now);
  const logs: { fields: object; message: string }[] = [];
  const open = () => ReminderStore.open({ directory, crypto: new ScheduleCrypto(key), now: () => clock.now });
  const build = (store: ReminderStore) =>
    new MailboxJobs({
      store,
      credentials,
      ...(options.withAccess === false ? {} : { access }),
      throttle,
      now: () => clock.now,
      log: {
        info: (fields, message) => logs.push({ fields, message }),
        warn: (fields, message) => logs.push({ fields, message }),
      },
    });
  const store = await open();
  return { directory, clock, credentials, access, throttle, store, jobs: build(store), logs, reopen: async () => build(await open()) };
}

const snooze = (overrides: Partial<Extract<RegisterInput, { kind: 'snooze' }>> = {}): RegisterInput => ({
  kind: 'snooze',
  dueAt: new Date(T0 + HOUR).toISOString(),
  subject: 'Quarterly numbers',
  from: 'Dana <dana@example.test>',
  folder: 'INBOX',
  snoozed: { path: 'Snoozed', uid: 7 },
  messageId: '<q3@example.test>',
  flag: false,
  ...overrides,
});
const followUp = (overrides: Partial<Extract<RegisterInput, { kind: 'followup' }>> = {}): RegisterInput => ({
  kind: 'followup',
  sentAt: new Date(T0).toISOString(),
  days: 3,
  subject: 'Contract draft',
  to: ['bob@example.test'],
  messageId: '<sent@example.test>',
  sent: { path: 'Sent', uid: 12 },
  ...overrides,
});

async function register(h: Harness, input: RegisterInput, user = ALICE) {
  const result = await h.jobs.register(user, input);
  assert.ok(result.ok, JSON.stringify(result));
  return result.job;
}

const statusOf = (h: Harness, id: string) => h.jobs.list(ALICE).find((job) => job.id === id)?.status;

describe('background', () => {
  it('says why the server cannot do reminders on its own', async () => {
    const h = await harness();
    assert.deepEqual(h.jobs.background(ALICE), { ready: true, reason: 'ready' });
    assert.equal(h.jobs.background(BOB).reason, 'no_credential');
    h.credentials.set(ALICE, { readable: false });
    assert.equal(h.jobs.background(ALICE).reason, 'unreadable');
    h.credentials.set(ALICE, { readable: true, rejected: true });
    assert.equal(h.jobs.background(ALICE).reason, 'rejected');
    h.credentials.set(ALICE, { rejected: false, imap: 'rejected' });
    assert.equal(h.jobs.background(ALICE).reason, 'imap_rejected');
    h.credentials.set(ALICE, { imap: 'unreachable' });
    assert.equal(h.jobs.background(ALICE).reason, 'imap_unchecked');
    h.credentials.set(ALICE, { imap: 'not_configured' });
    assert.equal(h.jobs.background(ALICE).ready, false);
    assert.deepEqual((await harness({ withAccess: false })).jobs.background(ALICE), { ready: false, reason: 'no_imap' });
  });
});

describe('registering', () => {
  it('stores a snooze and shows it back', async () => {
    const h = await harness();
    const job = await register(h, snooze());
    assert.equal(job.kind, 'snooze');
    assert.equal(job.status, 'waiting');
    assert.equal(job.dueAt, new Date(T0 + HOUR).toISOString());
    assert.deepEqual(job.snoozed, { path: 'Snoozed', uid: 7 });
    assert.equal(job.messageId, '<q3@example.test>');
    assert.deepEqual(h.jobs.list(ALICE), [job]);
    assert.deepEqual(h.jobs.list(BOB), []);
  });

  it('works out the due time of a follow-up itself', async () => {
    const h = await harness();
    const job = await register(h, followUp({ days: 5 }));
    assert.equal(job.dueAt, new Date(T0 + 5 * DAY).toISOString());
    assert.equal(job.sentAt, new Date(T0).toISOString());
    assert.deepEqual(job.to, ['bob@example.test']);
    assert.deepEqual(job.sent, { path: 'Sent', uid: 12 });
  });

  it('refuses times that are in the past or too far ahead, and follow-up days that are not offered', async () => {
    const h = await harness();
    assert.deepEqual(await h.jobs.register(ALICE, snooze({ dueAt: new Date(T0 - HOUR).toISOString() })), { ok: false, reason: 'invalid_time' });
    assert.deepEqual(await h.jobs.register(ALICE, snooze({ dueAt: new Date(T0 + 400 * DAY).toISOString() })), { ok: false, reason: 'invalid_time' });
    assert.deepEqual(await h.jobs.register(ALICE, followUp({ days: 0 })), { ok: false, reason: 'invalid_time' });
    assert.deepEqual(await h.jobs.register(ALICE, followUp({ days: 31 })), { ok: false, reason: 'invalid_time' });
    assert.deepEqual(await h.jobs.register(ALICE, followUp({ sentAt: new Date(T0 + DAY).toISOString() })), { ok: false, reason: 'invalid_time' });
    assert.deepEqual(h.jobs.list(ALICE), []);
  });

  it('truncates the subject and the sender, and keeps at most ten valid recipients', () => {
    const parsed = registerBody.parse({
      ...followUp(),
      subject: 'x'.repeat(1_500),
      to: ['not an address', ...Array.from({ length: 14 }, (_unused, index) => `user${index}@example.test`)],
    });
    assert.equal(parsed.kind === 'followup' ? parsed.subject.length : 0, 200);
    assert.equal(parsed.kind === 'followup' ? parsed.to.length : 0, 10);
    assert.equal(registerBody.safeParse({ ...followUp(), to: ['bad'] }).success, false);
  });

  it('rejects unknown fields, so a body can never be stored', () => {
    assert.equal(registerBody.safeParse({ ...snooze(), body: 'the message text' }).success, false);
    assert.equal(registerBody.safeParse({ ...followUp(), text: 'the message text' }).success, false);
    assert.equal(registerBody.safeParse({ kind: 'other' }).success, false);
    assert.equal(changeBody.safeParse({ action: 'reschedule' }).success, false);
    assert.equal(changeBody.safeParse({ action: 'locate', uid: 0 }).success, false);
    assert.equal(changeBody.safeParse({ action: 'mark_due' }).success, true);
  });

  it('reports the limit', async () => {
    const h = await harness();
    for (let index = 0; index < 200; index += 1) await register(h, snooze());
    assert.deepEqual(await h.jobs.register(ALICE, snooze()), { ok: false, reason: 'user_limit' });
  });
});

describe('changing', () => {
  it('reschedules, marks due, records the uid and removes', async () => {
    const h = await harness();
    const snoozed = await register(h, snooze({ snoozed: { path: 'Snoozed' } }));
    const follow = await register(h, followUp({ days: 1 }));

    const moved = await h.jobs.change(ALICE, snoozed.id, { action: 'reschedule', dueAt: new Date(T0 + 2 * DAY).toISOString() });
    assert.ok(moved.ok && moved.job.dueAt === new Date(T0 + 2 * DAY).toISOString());
    assert.deepEqual(await h.jobs.change(ALICE, snoozed.id, { action: 'reschedule', dueAt: new Date(T0 - DAY).toISOString() }), { ok: false, reason: 'invalid_time' });

    const located = await h.jobs.change(ALICE, snoozed.id, { action: 'locate', uid: 31 });
    assert.ok(located.ok && located.job.snoozed?.uid === 31);

    h.clock.now = T0 + DAY;
    const due = await h.jobs.change(ALICE, follow.id, { action: 'mark_due' });
    assert.ok(due.ok && due.job.status === 'due');
    assert.deepEqual(await h.jobs.change(BOB, follow.id, { action: 'mark_due' }), { ok: false, reason: 'not_found' });
    assert.deepEqual(await h.jobs.change(ALICE, snoozed.id, { action: 'mark_due' }), { ok: false, reason: 'invalid' });

    assert.equal(await h.jobs.remove(BOB, follow.id), 'not_found');
    assert.equal(await h.jobs.remove(ALICE, follow.id), 'removed');
    assert.equal(await h.jobs.remove(ALICE, follow.id), 'not_found');
  });
});

describe('the worker: snoozed messages', () => {
  it('leaves a snooze alone until its time', async () => {
    const h = await harness();
    await register(h, snooze());
    await h.jobs.tick();
    assert.equal(h.access.returns.length, 0);
  });

  it('brings a message back with the owner\'s app password, as asked, and keeps a note for a day', async () => {
    const h = await harness();
    const job = await register(h, snooze({ flag: true, folder: 'Projects' }));
    h.clock.now = T0 + HOUR;
    await h.jobs.tick();

    assert.deepEqual(h.access.returns, [{ user: ALICE, password: PASSWORD, folder: 'Snoozed', destination: 'Projects', messageId: '<q3@example.test>', uid: 7, flag: true }]);
    assert.equal(statusOf(h, job.id), 'returned');
    await h.jobs.tick();
    assert.equal(h.access.returns.length, 1);

    h.clock.now += RETENTION_MS.returned + 1;
    await h.jobs.tick();
    assert.deepEqual(h.jobs.list(ALICE), []);
  });

  it('forgets a snooze whose message was moved away by hand', async () => {
    const h = await harness();
    await register(h, snooze());
    h.access.onReturn = () => Promise.resolve('missing');
    h.clock.now = T0 + HOUR;
    await h.jobs.tick();
    assert.deepEqual(h.jobs.list(ALICE), []);
  });

  it('retries with growing waits after a failure, never earlier, and gives up visibly', async () => {
    const h = await harness();
    const job = await register(h, snooze());
    h.access.onReturn = () => Promise.reject(new ImapFailure('failed', 'down'));
    h.clock.now = T0 + HOUR;
    let calls = 0;
    for (const delay of RETRY_DELAYS_MS) {
      await h.jobs.tick();
      calls += 1;
      assert.equal(h.access.returns.length, calls);
      assert.equal(statusOf(h, job.id), 'waiting');
      // Not before the wait is over.
      h.clock.now += delay - 1;
      await h.jobs.tick();
      assert.equal(h.access.returns.length, calls);
      h.clock.now += 1;
    }
    await h.jobs.tick();
    assert.equal(h.access.returns.length, calls + 1);
    const failed = h.jobs.list(ALICE)[0];
    assert.equal(failed?.status, 'attention');
    assert.match(failed?.error ?? '', /could not be reached/);
    await h.jobs.tick();
    assert.equal(h.access.returns.length, calls + 1);
  });

  it('succeeds on a later try', async () => {
    const h = await harness();
    const job = await register(h, snooze());
    let fail = true;
    h.access.onReturn = () => (fail ? Promise.reject(new ImapFailure('failed', 'down')) : Promise.resolve('moved'));
    h.clock.now = T0 + HOUR;
    await h.jobs.tick();
    fail = false;
    h.clock.now += RETRY_DELAYS_MS[0] ?? 0;
    await h.jobs.tick();
    assert.equal(statusOf(h, job.id), 'returned');
  });

  it('shows "needs attention" at once when the Snoozed folder is gone, and tries again when asked', async () => {
    const h = await harness();
    const job = await register(h, snooze());
    h.access.onReturn = () => Promise.reject(new ImapFailure('no_folder', 'gone'));
    h.clock.now = T0 + HOUR;
    await h.jobs.tick();
    assert.equal(statusOf(h, job.id), 'attention');
    assert.match(h.jobs.list(ALICE)[0]?.error ?? '', /Snoozed folder no longer exists/);

    h.access.onReturn = () => Promise.resolve('moved');
    const again = await h.jobs.change(ALICE, job.id, { action: 'reschedule', dueAt: new Date(h.clock.now).toISOString() });
    assert.ok(again.ok);
    await h.jobs.tick();
    assert.equal(statusOf(h, job.id), 'returned');
  });

  it('stops using a refused app password and leaves the job for the open app', async () => {
    const h = await harness();
    const job = await register(h, snooze());
    h.access.onReturn = () => Promise.reject(new ImapFailure('auth', 'refused'));
    h.clock.now = T0 + HOUR;
    await h.jobs.tick();

    assert.deepEqual(h.credentials.updates, [{ user: ALICE, patch: { imap: 'rejected' } }]);
    assert.equal(h.jobs.background(ALICE).reason, 'imap_rejected');
    assert.equal(statusOf(h, job.id), 'waiting');
    h.clock.now += 10 * DAY;
    await h.jobs.tick();
    assert.equal(h.access.returns.length, 1);
    assert.equal(h.store.jobsFor(ALICE)[0]?.attempts, 0);
  });

  it('does nothing without IMAP, without a credential, or when the stored password cannot be read', async () => {
    const none = await harness({ withAccess: false });
    await register(none, snooze());
    none.clock.now = T0 + HOUR;
    await none.jobs.tick();
    assert.equal(none.access.returns.length, 0);
    assert.equal(none.jobs.list(ALICE)[0]?.status, 'waiting');

    const missing = await harness({ users: [] });
    await register(missing, snooze());
    missing.clock.now = T0 + HOUR;
    await missing.jobs.tick();
    assert.equal(missing.access.returns.length, 0);

    const unreadable = await harness();
    await register(unreadable, snooze());
    unreadable.credentials.set(ALICE, { readable: false });
    unreadable.clock.now = T0 + HOUR;
    await unreadable.jobs.tick();
    assert.equal(unreadable.access.returns.length, 0);
  });

  it('serves each person with their own app password', async () => {
    const h = await harness({ users: [ALICE, BOB] });
    h.credentials.passwords.set(BOB, 'bobs-password');
    await register(h, snooze(), ALICE);
    await register(h, snooze({ messageId: '<b@example.test>' }), BOB);
    h.clock.now = T0 + HOUR;
    await h.jobs.tick();
    assert.deepEqual(h.access.returns.map((request) => [request.user, request.password]).sort(), [[ALICE, PASSWORD], [BOB, 'bobs-password']]);
  });
});

describe('the worker: follow-ups', () => {
  const reply: ReplyCandidate = { messageId: '<r@example.test>', inReplyTo: '<sent@example.test>', references: [], from: ['bob@example.test'], subject: 'Re: Contract draft', receivedAt: T0 + HOUR };

  it('removes the follow-up when a reply came, searching with what was sent', async () => {
    const h = await harness();
    await register(h, followUp({ days: 2 }));
    h.access.onFind = () => Promise.resolve([reply]);
    h.clock.now = T0 + 2 * DAY;
    await h.jobs.tick();

    assert.deepEqual(h.access.searches, [{ user: ALICE, password: PASSWORD, since: T0, messageId: '<sent@example.test>', recipients: ['bob@example.test'], subject: 'Contract draft', skipFolders: [] }]);
    assert.deepEqual(h.jobs.list(ALICE), []);
  });

  it('becomes due when nobody replied, and stays until dismissed', async () => {
    const h = await harness();
    const job = await register(h, followUp({ days: 2 }));
    h.access.onFind = () => Promise.resolve([{ ...reply, inReplyTo: '<another@example.test>', from: ['stranger@example.test'], subject: 'Unrelated' }]);
    h.clock.now = T0 + 2 * DAY - 1;
    await h.jobs.tick();
    assert.equal(h.access.searches.length, 0);
    h.clock.now = T0 + 2 * DAY;
    await h.jobs.tick();
    assert.equal(statusOf(h, job.id), 'due');
    h.clock.now += 10 * DAY;
    await h.jobs.tick();
    assert.equal(statusOf(h, job.id), 'due');
    assert.equal(h.access.searches.length, 1);
    assert.equal(await h.jobs.remove(ALICE, job.id), 'removed');
  });

  it('checks again when snoozed again, and a reply that arrived meanwhile cancels it', async () => {
    const h = await harness();
    const job = await register(h, followUp({ days: 1 }));
    h.clock.now = T0 + DAY;
    await h.jobs.tick();
    assert.equal(statusOf(h, job.id), 'due');

    await h.jobs.change(ALICE, job.id, { action: 'reschedule', dueAt: new Date(T0 + 2 * DAY).toISOString() });
    assert.equal(statusOf(h, job.id), 'waiting');
    h.access.onFind = () => Promise.resolve([reply]);
    h.clock.now = T0 + 2 * DAY;
    await h.jobs.tick();
    assert.deepEqual(h.jobs.list(ALICE), []);
  });

  it('never concludes "no reply" from a failed look', async () => {
    const h = await harness();
    const job = await register(h, followUp({ days: 1 }));
    h.access.onFind = () => Promise.reject(new ImapFailure('failed', 'folder failed'));
    h.clock.now = T0 + DAY;
    await h.jobs.tick();
    assert.equal(statusOf(h, job.id), 'waiting');
  });

  it('never cancels a follow-up for a forged look-alike: it becomes due and names the address that looked like a reply', async () => {
    const h = await harness();
    const job = await register(h, followUp({ days: 1 }));
    // Same subject and a recipient's address, but no In-Reply-To or References: the From header proves nothing.
    h.access.onFind = () => Promise.resolve([{ messageId: '<forged@example.test>', references: [], from: ['Bob@Example.test'], subject: 'RE: contract draft', receivedAt: T0 + HOUR }]);
    h.clock.now = T0 + DAY;
    await h.jobs.tick();
    assert.equal(statusOf(h, job.id), 'due');
    assert.equal(h.jobs.list(ALICE).find((entry) => entry.id === job.id)?.possibleReplyFrom, 'bob@example.test');

    const reopened = await h.reopen();
    assert.equal(reopened.list(ALICE).find((entry) => entry.id === job.id)?.possibleReplyFrom, 'bob@example.test', 'it survives a restart');

    await h.jobs.change(ALICE, job.id, { action: 'reschedule', dueAt: new Date(T0 + 3 * DAY).toISOString() });
    assert.equal(h.jobs.list(ALICE).find((entry) => entry.id === job.id)?.possibleReplyFrom, undefined, 'snoozing again forgets the note');
  });

  it('without a Message-ID, a real thread cannot be shown, so a matching sender and subject is still only a possible reply', async () => {
    const h = await harness();
    const job = await register(h, followUp({ days: 1, messageId: undefined }));
    h.access.onFind = () => Promise.resolve([{ messageId: '<m@example.test>', references: [], from: ['bob@example.test'], subject: 'Re: Contract draft', receivedAt: T0 + HOUR }]);
    h.clock.now = T0 + DAY;
    await h.jobs.tick();
    assert.equal(statusOf(h, job.id), 'due');
  });

  it('takes a possible reply from the open app as well, and checks the address', async () => {
    const h = await harness();
    const job = await register(h, followUp({ days: 1 }));
    h.clock.now = T0 + DAY;
    const marked = await h.jobs.change(ALICE, job.id, { action: 'mark_due', possibleReplyFrom: 'bob@example.test' });
    assert.ok(marked.ok && marked.job.possibleReplyFrom === 'bob@example.test');
    assert.equal(changeBody.safeParse({ action: 'mark_due', possibleReplyFrom: 'not an address' }).success, false);
    assert.equal(changeBody.safeParse({ action: 'mark_due', possibleReplyFrom: 'x'.repeat(300) }).success, false);
  });

  it('gives every person a turn in each pass, so one person with many due jobs cannot hold up the others', async () => {
    const h = await harness({ users: [ALICE, BOB] });
    for (let index = 0; index < 25; index += 1) await register(h, snooze({ messageId: `<a${index}@example.test>`, dueAt: new Date(T0 + HOUR).toISOString() }), ALICE);
    await register(h, snooze({ messageId: '<b@example.test>', dueAt: new Date(T0 + 2 * HOUR).toISOString() }), BOB);
    h.clock.now = T0 + 3 * HOUR;
    await h.jobs.tick();
    assert.equal(h.access.returns.length, 20, 'a pass still handles at most twenty');
    assert.ok(h.access.returns.some((request) => request.user === BOB), "Bob's job was handled in the first pass, though Alice's came first");
  });
});

describe('safety', () => {
  it('writes "working" to disk before the mail server is touched', async () => {
    const h = await harness();
    const job = await register(h, snooze());
    let seen: string | undefined;
    h.access.onReturn = async () => {
      const stored = JSON.parse(await readFile(path.join(h.directory, 'reminders.json'), 'utf8')) as { jobs: { id: string; status: string }[] };
      seen = stored.jobs.find((entry) => entry.id === job.id)?.status;
      return 'moved';
    };
    h.clock.now = T0 + HOUR;
    await h.jobs.tick();
    assert.equal(seen, 'working');
  });

  it('never handles a job twice when passes overlap', async () => {
    const h = await harness();
    await register(h, snooze());
    let started: () => void = () => undefined;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    let release: () => void = () => undefined;
    h.access.onReturn = () => {
      started();
      return new Promise((resolve) => {
        release = () => {
          resolve('moved');
        };
      });
    };
    h.clock.now = T0 + HOUR;
    const first = h.jobs.tick();
    const second = h.jobs.tick();
    await running;
    release();
    await Promise.all([first, second]);
    assert.equal(h.access.returns.length, 1);
  });

  it('picks a job up again after a restart in the middle of it', async () => {
    const h = await harness();
    const job = await register(h, snooze());
    await h.store.markWorking(job.id);
    const restarted = await h.reopen();
    assert.equal(restarted.list(ALICE)[0]?.status, 'waiting');
    h.clock.now = T0 + HOUR;
    await restarted.tick();
    assert.equal(h.access.returns.length, 1);
    assert.equal(restarted.list(ALICE)[0]?.status, 'returned');
  });

  it('treats a mail server that never answers as a failed try', async () => {
    const h = await harness();
    const job = await register(h, snooze());
    h.access.onReturn = () => Promise.reject(new Error('timeout'));
    h.clock.now = T0 + HOUR;
    await h.jobs.tick();
    assert.equal(statusOf(h, job.id), 'waiting');
  });

  it('logs ids and statuses, never subjects, addresses or passwords', async () => {
    const h = await harness();
    await register(h, snooze({ subject: 'Top secret subject', from: 'someone@example.test' }));
    await register(h, followUp({ subject: 'Merger plans' }));
    h.clock.now = T0 + 4 * DAY;
    await h.jobs.tick();
    const text = JSON.stringify(h.logs);
    assert.ok(h.logs.length > 0);
    for (const secret of ['Top secret', 'someone@', 'Merger', 'bob@example.test', PASSWORD, 'q3@example']) assert.equal(text.includes(secret), false, secret);
  });
});

describe('the shared login limits', () => {
  it('counts every login, and gives the slot back when it worked', async () => {
    const h = await harness();
    for (let index = 0; index < 12; index += 1) await register(h, snooze({ messageId: `<m${index}@example.test>` }));
    h.clock.now = T0 + HOUR;
    await h.jobs.tick();
    // Twelve successful jobs in one window, with a budget of five failures: each slot was handed back.
    assert.equal(h.access.returns.length, 12);
  });

  it('keeps the slot of a refused login and waits instead of logging in once the limits are spent', async () => {
    const h = await harness({ users: [ALICE] });
    for (let index = 0; index < 4; index += 1) await register(h, snooze({ messageId: `<m${index}@example.test>` }));
    h.clock.now = T0 + HOUR;
    // The shared limits are mostly used up by other logins (for example wrong sign-in passwords) before the jobs start.
    for (let index = 0; index < 5; index += 1) assert.ok(h.throttle.reserve('198.51.100.7', `someone${index}@example.test`).allowed);
    assert.equal(h.throttle.reserve('scheduler', ALICE).allowed, true);
    await h.jobs.tick();
    assert.equal(h.access.returns.length, 0);
    const [job] = h.jobs.list(ALICE);
    assert.equal(job?.status, 'waiting');
    // Waiting, not failing: nothing was counted as a failed try.
    assert.equal(h.store.jobsFor(ALICE)[0]?.attempts, 0);
    assert.ok((h.store.jobsFor(ALICE)[0]?.notBefore ?? 0) > h.clock.now);
  });

  it('keeps counting a login the mail server refused', async () => {
    const h = await harness();
    await register(h, snooze());
    h.access.onReturn = () => Promise.reject(new ImapFailure('auth', 'refused'));
    h.clock.now = T0 + HOUR;
    await h.jobs.tick();
    let allowed = 0;
    while (h.throttle.reserve('scheduler', ALICE).allowed) allowed += 1;
    // maxPerUser is 5: the refused login used one slot, so only four more fit.
    assert.equal(allowed, 4);
  });
});
