import assert from 'node:assert/strict';
import net from 'node:net';
import { describe, it, type TestContext } from 'node:test';
import { ImapFailure } from '../server/schedule-imap.ts';
import { ImapFlowWatcher, type MailWatch } from '../server/mobile-imap.ts';
import { startFakeImap, type FakeImap, type FakeImapOptions } from '../dev/fake-mail.ts';

const USER = 'alice@example.test';
const PASSWORD = 'app password';
const POLL_MS = 10;
const DEADLINE_MS = 5_000;

async function server(t: TestContext, options: Partial<FakeImapOptions> = {}): Promise<FakeImap> {
  const imap = await startFakeImap({ users: { [USER]: PASSWORD }, folders: ['INBOX', 'Sent'], ...options });
  t.after(() => imap.close());
  return imap;
}

const watcher = (port: number): ImapFlowWatcher =>
  new ImapFlowWatcher({ host: '127.0.0.1', port, security: 'none', rejectUnauthorized: true, connectTimeoutMs: 2_000 });

const mail = (from: string, subject: string): string => `From: ${from}\r\nTo: ${USER}\r\nSubject: ${subject}\r\nDate: Mon, 02 Jan 2034 10:00:00 +0000\r\n\r\nBody text\r\n`;

/** Polls until `ready` is true; fails after the deadline instead of hanging. */
async function until(ready: () => boolean, what: string): Promise<void> {
  const end = Date.now() + DEADLINE_MS;
  while (!ready()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await new Promise<void>((resolve) => setTimeout(resolve, POLL_MS));
  }
}

async function failureOf(promise: Promise<unknown>): Promise<ImapFailure> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ImapFailure, 'rejects with ImapFailure');
    return error;
  }
  return assert.fail('expected a rejection');
}

async function deadPort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => {
    probe.listen(0, '127.0.0.1', resolve);
  });
  const address = probe.address();
  await new Promise<void>((resolve) => {
    probe.close(() => {
      resolve();
    });
  });
  assert.ok(address !== null && typeof address === 'object');
  return address.port;
}

interface Seen {
  readonly news: number[];
  others: number;
  readonly closed: ImapFailure[];
}

/** A running watch on a fresh fake server, idling. */
async function watching(t: TestContext, options: Partial<FakeImapOptions> = {}): Promise<{ imap: FakeImap; seen: Seen; watch: MailWatch }> {
  const imap = await server(t, options);
  const seen: Seen = { news: [], others: 0, closed: [] };
  const watch = await watcher(imap.port).watch(USER, PASSWORD, {
    onNew: (count) => seen.news.push(count),
    onOther: () => {
      seen.others += 1;
    },
    onClosed: (failure) => seen.closed.push(failure),
  });
  t.after(() => watch.close());
  await until(() => imap.idling() === 1, 'the connection to idle');
  return { imap, seen, watch };
}

describe('ImapFlowWatcher.status', { concurrency: true }, () => {
  it('reads the numbers of the inbox with one short connection', async (t) => {
    const imap = await server(t);
    imap.mailboxes.add('INBOX', mail('a@x.test', 'one'), { flags: ['\\Seen'] });
    imap.mailboxes.add('INBOX', mail('b@x.test', 'two'));
    imap.mailboxes.add('INBOX', mail('c@x.test', 'three'));
    const snapshot = await watcher(imap.port).status(USER, PASSWORD);
    const info = imap.mailboxes.info('INBOX');
    assert.deepEqual(snapshot, { uidValidity: info.uidValidity, uidNext: 4, messages: 3, unseen: 2, highestModseq: undefined });
    await until(() => imap.connections() === 0, 'the connection to close');
    assert.deepEqual(imap.authAttempts, [`${USER}:accepted`]);
  });

  it('reports highestModseq as text when the server supports CONDSTORE', async (t) => {
    const imap = await server(t, { condstore: true });
    imap.mailboxes.add('INBOX', mail('a@x.test', 'one'));
    const before = await watcher(imap.port).status(USER, PASSWORD);
    assert.equal(before.highestModseq, String(imap.mailboxes.info('INBOX').highestModseq));
    imap.mailboxes.setFlags('INBOX', 1, ['\\Seen']);
    const after = await watcher(imap.port).status(USER, PASSWORD);
    assert.equal(after.highestModseq, String(imap.mailboxes.info('INBOX').highestModseq));
    assert.ok(Number(after.highestModseq) > Number(before.highestModseq));
    assert.equal(after.unseen, 0);
    await until(() => imap.connections() === 0, 'the connections to close');
  });

  it('rejects a wrong password as auth and a dead port as failed', async (t) => {
    const imap = await server(t);
    const refused = await failureOf(watcher(imap.port).status(USER, 'wrong'));
    assert.equal(refused.kind, 'auth');
    await until(() => imap.connections() === 0, 'the connection to close');
    const unreachable = await failureOf(watcher(await deadPort()).status(USER, PASSWORD));
    assert.equal(unreachable.kind, 'failed');
  });
});

describe('ImapFlowWatcher.preview', { concurrency: true }, () => {
  it('returns the newest message since a uid with its sender name and subject, and marks nothing read', async (t) => {
    const imap = await server(t);
    imap.mailboxes.add('INBOX', mail('"Old Sender" <old@x.test>', 'Old'));
    imap.mailboxes.add('INBOX', mail('"Alice Example" <alice@x.test>', 'Second'));
    imap.mailboxes.add('INBOX', mail('Bea Example <bea@x.test>', 'Third'));
    const found = await watcher(imap.port).preview(USER, PASSWORD, 2);
    assert.deepEqual(found, { uid: 3, from: 'Bea Example', subject: 'Third' });
    assert.deepEqual(
      imap.mailboxes.messages('INBOX').map((message) => [...message.flags]),
      [[], [], []],
    );
    await until(() => imap.connections() === 0, 'the connection to close');
  });

  it('uses the address when the sender has no name and clips a long subject', async (t) => {
    const imap = await server(t);
    imap.mailboxes.add('INBOX', mail('plain@x.test', 'y'.repeat(400)));
    const found = await watcher(imap.port).preview(USER, PASSWORD, 1);
    assert.equal(found?.from, 'plain@x.test');
    assert.equal(found?.subject, 'y'.repeat(240));
  });

  it('returns undefined when nothing is new, even though n:* always names the last message', async (t) => {
    const imap = await server(t);
    assert.equal(await watcher(imap.port).preview(USER, PASSWORD, 1), undefined);
    imap.mailboxes.add('INBOX', mail('a@x.test', 'one'));
    assert.equal(await watcher(imap.port).preview(USER, PASSWORD, 2), undefined);
  });

  it('fails as auth with a wrong password', async (t) => {
    const imap = await server(t);
    assert.equal((await failureOf(watcher(imap.port).preview(USER, 'wrong', 1))).kind, 'auth');
  });
});

describe('ImapFlowWatcher.watch', { concurrency: true }, () => {
  it('opens the inbox read-only, reports the snapshot and idles on a single connection', async (t) => {
    const commands: string[] = [];
    const imap = await server(t, {
      condstore: true,
      dropAtCommand: (line) => {
        commands.push(line.split(' ').slice(1, 3).join(' ').toUpperCase());
        return false;
      },
    });
    imap.mailboxes.add('INBOX', mail('a@x.test', 'one'));
    const watch = await watcher(imap.port).watch(USER, PASSWORD, { onNew: () => undefined, onOther: () => undefined, onClosed: () => undefined });
    t.after(() => watch.close());
    const info = imap.mailboxes.info('INBOX');
    assert.deepEqual(watch.snapshot, {
      uidValidity: info.uidValidity,
      uidNext: 2,
      messages: 1,
      unseen: undefined,
      highestModseq: String(info.highestModseq),
    });
    await until(() => imap.idling() === 1, 'the connection to idle');
    assert.equal(imap.connections(), 1);
    assert.equal(commands.filter((command) => command.startsWith('EXAMINE')).length, 1);
    assert.equal(commands.filter((command) => command.startsWith('SELECT')).length, 0);
    assert.equal(commands.filter((command) => command.startsWith('IDLE')).length, 1);
    assert.equal(commands.filter((command) => command.includes('STORE')).length, 0);
  });

  it('tells how many messages arrived, also for a burst', async (t) => {
    const { imap, seen } = await watching(t);
    imap.deliver('INBOX', mail('a@x.test', 'one'));
    await until(() => seen.news.length === 1, 'the first arrival');
    assert.deepEqual(seen.news, [1]);
    imap.deliver('INBOX', mail('a@x.test', 'two'));
    imap.deliver('INBOX', mail('a@x.test', 'three'));
    imap.deliver('INBOX', mail('a@x.test', 'four'));
    await until(() => seen.news.length === 2, 'the burst');
    assert.deepEqual(seen.news, [1, 3]);
    assert.equal(seen.others, 0);
    assert.equal(imap.connections(), 1);
  });

  it('reports a flag change and a removal as something else', async (t) => {
    const { imap, seen } = await watching(t);
    const uid = imap.deliver('INBOX', mail('a@x.test', 'one'));
    await until(() => seen.news.length === 1, 'the arrival');
    imap.mailboxes.setFlags('INBOX', uid, ['\\Seen']);
    await until(() => seen.others === 1, 'the flag change');
    imap.mailboxes.setFlags('INBOX', uid, ['\\Seen', '\\Deleted']);
    await until(() => seen.others === 2, 'the second flag change');
    imap.mailboxes.expunge('INBOX');
    await until(() => seen.others === 3, 'the removal');
    assert.deepEqual(seen.news, [1]);
    assert.equal(imap.mailboxes.info('INBOX').exists, 0);
  });

  it('ignores changes in other folders', async (t) => {
    const { imap, seen } = await watching(t);
    imap.deliver('Sent', mail('a@x.test', 'in sent'));
    imap.deliver('INBOX', mail('a@x.test', 'in inbox'));
    await until(() => seen.news.length === 1, 'the inbox arrival');
    assert.deepEqual(seen.news, [1]);
    assert.equal(seen.others, 0);
  });

  it('previews the new message on the open connection without opening another', async (t) => {
    const { imap, seen, watch } = await watching(t);
    assert.equal(await watch.preview(1), undefined);
    await until(() => imap.idling() === 1, 'idling again after the first look');
    const uid = imap.deliver('INBOX', mail('"Carol Example" <carol@x.test>', 'Lunch?'));
    await until(() => seen.news.length === 1, 'the arrival');
    assert.deepEqual(await watch.preview(uid), { uid, from: 'Carol Example', subject: 'Lunch?' });
    assert.equal(imap.connections(), 1);
    assert.deepEqual([...(imap.mailboxes.messages('INBOX')[0]?.flags ?? ['unread'])], []);
    // The connection goes back to idling by itself and still reports.
    await until(() => imap.idling() === 1, 'idling again');
    imap.deliver('INBOX', mail('a@x.test', 'next'));
    await until(() => seen.news.length === 2, 'the next arrival');
  });

  it('leaves no connection behind and reports no close when the caller closes it', async (t) => {
    const { imap, seen, watch } = await watching(t);
    await watch.close();
    await until(() => imap.connections() === 0, 'the connection to close');
    assert.equal(imap.idling(), 0);
    assert.deepEqual(seen.closed, []);
  });

  it('reports an unexpected close once, as a failure', async (t) => {
    const { imap, seen, watch } = await watching(t);
    imap.dropIdlers();
    await until(() => seen.closed.length === 1, 'the close report');
    assert.ok(seen.closed[0] instanceof ImapFailure);
    assert.equal(seen.closed[0].kind, 'failed');
    await until(() => imap.connections() === 0, 'the socket to go');
    await watch.close();
    assert.equal(seen.closed.length, 1);
  });

  it('fails as auth with a wrong password and leaves no connection', async (t) => {
    const imap = await server(t);
    const refused = await failureOf(watcher(imap.port).watch(USER, 'wrong', { onNew: () => undefined, onOther: () => undefined, onClosed: () => undefined }));
    assert.equal(refused.kind, 'auth');
    await until(() => imap.connections() === 0, 'the connection to close');
  });
});
