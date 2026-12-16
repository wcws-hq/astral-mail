import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { UNKNOWN_CLIENT } from '../server/audit.ts';
import { ScheduleCrypto } from '../server/schedule-crypto.ts';
import { ImapFailure, type SentCopy, type SentFiler } from '../server/schedule-imap.ts';
import { SmtpFailure, type MailTransport, type OutgoingMessage, type SendResult } from '../server/schedule-smtp.ts';
import { ScheduleStore, type StoreLimits } from '../server/schedule-store.ts';
import { GLOBAL_CONCURRENCY, MAX_LATE_MS, MIN_LEAD_MS, RETRY_DELAYS_MS, Scheduler, USER_CONCURRENCY, USER_SCHEDULING, type ScheduleInput } from '../server/scheduler.ts';
import type { Session } from '../server/sessions.ts';
import type { UpstreamRequest } from '../server/sogo.ts';
import { LoginThrottle, type ThrottleLimits } from '../server/throttle.ts';

const MINUTE = 60_000;
const HOUR = 3_600_000;
const T0 = Date.UTC(2030, 0, 1, 12, 0, 0);
const ALICE = 'alice@example.test';
const MALLORY = 'mallory@example.test';
const PASSWORD = 'app-password-for-alice';
const KEY = randomBytes(32);
const LIMITS: StoreLimits = { maxPendingPerUser: 20, maxPendingTotal: 500, maxMessageBytes: 1_000_000, maxTotalBytes: 20_000_000 };
const DRAFT_SEGMENTS = ['Mail', '0', 'folderDrafts', '12'];
const PART_URL = 'https://mail.example.test/SOGo/so/alice%40example.test/Mail/0/folderDrafts/12/2/asAttachment/Report.pdf';

/** What SOGo lists for a user by default: their own address, and for Alice a second identity. */
function defaultAccounts(uid: string): unknown {
  const identities = [{ email: uid, fullName: uid }, ...(uid === ALICE ? [{ email: 'sales@example.test', fullName: 'Sales' }] : [])];
  return [{ identities, specialMailboxes: { Sent: 'Sent' } }];
}

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

class FakeMail implements MailTransport {
  public readonly sends: OutgoingMessage[] = [];
  public readonly verifies: { user: string; password: string }[] = [];
  private readonly waiters: { count: number; resolve: () => void }[] = [];
  public onSend: (message: OutgoingMessage) => Promise<SendResult> = () => Promise.resolve({ refused: [] });
  public onVerify: (user: string, password: string) => Promise<void> = (_user, password) =>
    password === PASSWORD || password.startsWith('good') ? Promise.resolve() : Promise.reject(new SmtpFailure('auth', 'refused', 535));

  public verify(user: string, password: string): Promise<void> {
    this.verifies.push({ user, password });
    return this.onVerify(user, password);
  }

  public send(message: OutgoingMessage): Promise<SendResult> {
    this.sends.push(message);
    for (const waiter of this.waiters.filter((entry) => entry.count <= this.sends.length)) waiter.resolve();
    return this.onSend(message);
  }

  /** Resolves once this many messages have been handed to the mail server. */
  public whenSent(count: number): Promise<void> {
    if (this.sends.length >= count) return Promise.resolve();
    return new Promise((resolve) => {
      this.waiters.push({ count, resolve });
    });
  }
}

class FakeFiler implements SentFiler {
  public readonly copies: SentCopy[] = [];
  public onAppend: (copy: SentCopy) => Promise<void> = () => Promise.resolve();
  public onVerify: () => Promise<void> = () => Promise.resolve();

  public verify(): Promise<void> {
    return this.onVerify();
  }

  public append(copy: SentCopy): Promise<void> {
    this.copies.push(copy);
    return this.onAppend(copy);
  }
}

interface SogoState {
  accounts: unknown;
  view: unknown;
  parts: Map<string, Buffer>;
  status: number;
  requests: UpstreamRequest[];
}

interface Harness {
  clock: { now: number };
  directory: string;
  store: ScheduleStore;
  scheduler: Scheduler;
  throttle: LoginThrottle;
  mail: FakeMail;
  filer: FakeFiler;
  sogo: SogoState;
  logs: unknown[];
  login(username?: string): Session;
  reopen(withKey?: Buffer): Promise<{ store: ScheduleStore; scheduler: Scheduler }>;
}

async function harness(options: { imap?: boolean; limits?: Partial<StoreLimits>; maxMessageBytes?: number; throttle?: Partial<ThrottleLimits> } = {}): Promise<Harness> {
  const directory = path.join(await mkdtemp(path.join(os.tmpdir(), 'scheduler-')), 'queue');
  directories.push(path.dirname(directory));
  const clock = { now: T0 };
  const mail = new FakeMail();
  const filer = new FakeFiler();
  const logs: unknown[] = [];
  const sogo: SogoState = {
    accounts: undefined,
    view: { parts: [{ type: 'UIxMailPartLinkViewer', filename: 'Report.pdf', contentType: 'application/pdf', downloadURL: PART_URL }] },
    parts: new Map([['/SOGo/so/alice%40example.test/Mail/0/folderDrafts/12/2/asAttachment/Report.pdf', Buffer.from('%PDF-1.4 the report')]]),
    status: 200,
    requests: [],
  };
  const limits = { ...LIMITS, ...options.limits };
  const throttle = new LoginThrottle({ windowMs: 10 * MINUTE, maxPerIp: 50, maxPerUser: 50, maxGlobal: 50, ...options.throttle }, () => clock.now);
  const build = async (key: Buffer): Promise<{ store: ScheduleStore; scheduler: Scheduler }> => {
    const store = await ScheduleStore.open({ directory, crypto: new ScheduleCrypto(key), limits, now: () => clock.now });
    const scheduler = new Scheduler({
      store,
      mail,
      ...(options.imap === false ? {} : { filer }),
      sogo: {
        request: (_session, request) => {
          sogo.requests.push(request);
          if (sogo.status !== 200) return Promise.resolve(new Response(null, { status: sogo.status }));
          if (request.path.endsWith('/Mail/mailAccounts')) {
            const uid = decodeURIComponent(request.path.split('/')[3] ?? '');
            return Promise.resolve(Response.json(sogo.accounts ?? defaultAccounts(uid)));
          }
          if (request.path.endsWith('/view')) return Promise.resolve(Response.json(sogo.view));
          const part = sogo.parts.get(request.path);
          return Promise.resolve(part ? new Response(part, { headers: { 'content-type': 'application/pdf' } }) : new Response(null, { status: 404 }));
        },
      },
      throttle,
      limits: { maxHorizonMs: 72 * HOUR, maxMessageBytes: options.maxMessageBytes ?? 1_000_000 },
      now: () => clock.now,
      log: { info: (fields) => logs.push(fields), warn: (fields) => logs.push(fields) },
    });
    return { store, scheduler };
  };
  const first = await build(KEY);
  return {
    clock,
    directory,
    ...first,
    throttle,
    mail,
    filer,
    sogo,
    logs,
    login: (username = ALICE) => ({ id: `session-${username}`, username, displayName: 'Test', cookies: new Map([['MCSESSID', 'x']]), createdAt: T0, lastSeenAt: T0, client: UNKNOWN_CLIENT, signInEventId: undefined, alertSeenId: undefined }),
    reopen: (withKey = KEY) => build(withKey),
  };
}

let draftCounter = 0;

function input(overrides: { sendAt?: number; to?: string[]; subject?: string; from?: string; draftId?: string; attachments?: string[]; accountId?: string; text?: string; uid?: number } = {}, base = T0): ScheduleInput {
  draftCounter += 1;
  const accountId = overrides.accountId ?? '0';
  // Every draft has its own message, except where a test wants the same one; attachments are served from message 12.
  const uid = overrides.uid ?? (overrides.attachments?.length ? 12 : 1000 + draftCounter);
  return {
    sendAt: new Date(overrides.sendAt ?? base + HOUR).toISOString(),
    message: {
      from: overrides.from ?? 'Alice <alice@example.test>',
      to: overrides.to ?? ['Bob <bob@example.test>'],
      cc: [],
      bcc: [],
      subject: overrides.subject ?? 'Quarterly numbers',
      priority: 3,
      receipt: false,
      isHTML: true,
      text: overrides.text ?? '<p>Secret body text</p>',
    },
    attachments: overrides.attachments ?? [],
    draft: {
      accountId,
      folder: 'Drafts',
      uid,
      draftId: overrides.draftId ?? `newDraft-${draftCounter}`,
      segments: ['Mail', accountId, ...DRAFT_SEGMENTS.slice(2, -1), String(uid)],
    },
  };
}

async function ready(h: Harness, username = ALICE): Promise<Session> {
  const saved = await h.scheduler.saveCredential(username, PASSWORD);
  assert.ok(saved.ok);
  return h.login(username);
}

async function queued(h: Harness, session: Session, overrides: Parameters<typeof input>[0] = {}): Promise<string> {
  const result = await h.scheduler.schedule(session, input(overrides));
  assert.ok(result.ok, JSON.stringify(result));
  return result.job.id;
}

const statuses = (h: Harness, user = ALICE): string[] => h.scheduler.list(user).map((job) => job.status);

describe('the whole flow', () => {
  it('sends at the due time, once, with the owner\'s app password and the built message', async () => {
    const h = await harness();
    const session = await ready(h);
    const id = await queued(h, session);
    await h.scheduler.tick();
    assert.equal(h.mail.sends.length, 0, 'not due yet');
    h.clock.now = T0 + HOUR - 1;
    await h.scheduler.tick();
    assert.equal(h.mail.sends.length, 0);

    h.clock.now = T0 + HOUR;
    await h.scheduler.tick();
    await h.scheduler.tick();
    h.clock.now += 5 * HOUR;
    await h.scheduler.tick();
    assert.equal(h.mail.sends.length, 1, 'runs at most once');
    const [sent] = h.mail.sends;
    assert.equal(sent?.user, ALICE);
    assert.equal(sent?.password, PASSWORD);
    assert.equal(sent?.from, 'alice@example.test');
    assert.deepEqual(sent?.recipients, ['bob@example.test']);
    const text = sent?.raw.toString() ?? '';
    assert.match(text, /^Subject: Quarterly numbers/m);
    assert.match(text, /Secret body text/);
    assert.match(text, /^Date: Tue, 01 Jan 2030 13:00:00 \+0000/m);
    const [job] = h.scheduler.list(ALICE);
    assert.equal(job?.id, id);
    assert.equal(job?.status, 'sent');
    assert.equal(job?.copy, 'filed');
    assert.equal(job?.error, undefined);
  });

  it('works without any SOGo session after the message is queued', async () => {
    const h = await harness();
    const id = await queued(h, await ready(h));
    const before = h.sogo.requests.length;
    h.sogo.status = 401;
    h.clock.now = T0 + HOUR;
    await h.scheduler.tick();
    assert.equal(h.sogo.requests.length, before, 'the scheduler never talks to SOGo');
    assert.equal(h.scheduler.list(ALICE).find((job) => job.id === id)?.status, 'sent');
  });

  it('survives a restart: the queued message is sent by the next process', async () => {
    const h = await harness();
    await queued(h, await ready(h));
    const next = await h.reopen();
    h.clock.now = T0 + HOUR;
    await next.scheduler.tick();
    assert.equal(h.mail.sends.length, 1);
    assert.equal(next.scheduler.list(ALICE)[0]?.status, 'sent');
  });

  it('files the sent copy in the folder SOGo named when scheduling, marked as read', async () => {
    const h = await harness();
    h.sogo.accounts = [{ identities: [{ email: ALICE }], specialMailboxes: { Sent: 'Sent Items' } }];
    await queued(h, await ready(h));
    h.clock.now = T0 + HOUR;
    await h.scheduler.tick();
    assert.equal(h.filer.copies.length, 1);
    assert.equal(h.filer.copies[0]?.folder, 'Sent Items');
    assert.equal(h.filer.copies[0]?.user, ALICE);
    assert.equal(h.filer.copies[0]?.password, PASSWORD);
    assert.equal(h.filer.copies[0]?.raw.toString(), h.mail.sends[0]?.raw.toString());
  });

  it('deletes the stored message and keeps only a summary once the outcome is known', async () => {
    const h = await harness();
    const id = await queued(h, await ready(h));
    assert.equal((await readdir(path.join(h.directory, 'blobs'))).length, 1);
    h.clock.now = T0 + HOUR;
    await h.scheduler.tick();
    assert.deepEqual(await readdir(path.join(h.directory, 'blobs')), []);
    assert.equal(await h.store.readMessage(id), undefined);
    assert.equal(h.store.job(id)?.meta?.envelope, undefined);
    assert.equal(h.store.job(id)?.meta?.sentFolder, undefined);
    assert.deepEqual(h.scheduler.list(ALICE)[0]?.summary, { to: ['Bob <bob@example.test>'], subject: 'Quarterly numbers' });
  });

  it('never returns the message or the app password from any listing', async () => {
    const h = await harness();
    await queued(h, await ready(h));
    const listing = JSON.stringify([h.scheduler.list(ALICE), h.scheduler.credential(ALICE)]);
    assert.doesNotMatch(listing, /Secret body|app-password|Content-Type|MIME-Version/);
    h.clock.now = T0 + HOUR;
    await h.scheduler.tick();
    assert.doesNotMatch(JSON.stringify(h.scheduler.list(ALICE)), /Secret body|app-password|Content-Type|MIME-Version/);
  });
});

describe('at most once', () => {
  it('does not start a job twice from overlapping runs, and cannot cancel one being sent', async () => {
    const h = await harness();
    const session = await ready(h);
    for (let index = 0; index < 2; index += 1) await queued(h, session);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.mail.onSend = async () => {
      await gate;
      return { refused: [] };
    };
    h.clock.now = T0 + HOUR;
    const first = h.scheduler.tick();
    const second = h.scheduler.tick();
    const third = h.scheduler.tick();
    await h.mail.whenSent(2);
    assert.equal(h.mail.sends.length, 2, 'each job started once');
    assert.deepEqual(statuses(h), ['sending', 'sending']);
    assert.equal(await h.scheduler.cancel(ALICE, h.scheduler.list(ALICE)[0]?.id ?? ''), 'busy');
    release();
    await Promise.all([first, second, third]);
    assert.equal(h.mail.sends.length, 2);
    assert.deepEqual(statuses(h), ['sent', 'sent']);
  });

  it('marks the job as sending on disk before the transaction starts', async () => {
    const h = await harness();
    const id = await queued(h, await ready(h));
    let seenByNextProcess: string | undefined;
    h.mail.onSend = async () => {
      const probe = await h.reopen();
      seenByNextProcess = probe.store.job(id)?.status;
      return { refused: [] };
    };
    h.clock.now = T0 + HOUR;
    await h.scheduler.tick();
    assert.equal(seenByNextProcess, 'failed', 'a process starting in the middle of the send finds it "not certain" and never retries');
  });

  it('after a crash, a job that was being sent is reported as not certain and never sent again', async () => {
    const h = await harness();
    const id = await queued(h, await ready(h));
    assert.equal(await h.store.markSending(id), true);
    const next = await h.reopen();
    const [job] = next.scheduler.list(ALICE);
    assert.equal(job?.status, 'failed');
    assert.match(job?.error ?? '', /not certain it was sent/);
    assert.match(job?.error ?? '', /Check Sent/);
    h.clock.now = T0 + 5 * HOUR;
    await next.scheduler.tick();
    assert.equal(h.mail.sends.length, 0);
  });

  it('after a crash following the mail server accepting it, the job counts as sent', async () => {
    const h = await harness();
    const id = await queued(h, await ready(h));
    await h.store.markSending(id);
    await h.store.markDelivered(id);
    const next = await h.reopen();
    assert.equal(next.scheduler.list(ALICE)[0]?.status, 'sent');
    assert.equal(next.scheduler.list(ALICE)[0]?.copy, 'not_filed');
    h.clock.now = T0 + 5 * HOUR;
    await next.scheduler.tick();
    assert.equal(h.mail.sends.length, 0);
  });

  it('does not retry an unclear outcome and tells the user to check Sent', async () => {
    const h = await harness();
    const session = await ready(h);
    await queued(h, session);
    h.mail.onSend = () => Promise.reject(new SmtpFailure('unsure', 'The connection to the mail server was lost while sending, so it is not certain the message was sent.'));
    h.clock.now = T0 + HOUR;
    for (let index = 0; index < 5; index += 1) {
      await h.scheduler.tick();
      h.clock.now += 20_000;
    }
    assert.equal(h.mail.sends.length, 1);
    assert.equal(h.scheduler.list(ALICE)[0]?.status, 'failed');
    assert.match(h.scheduler.list(ALICE)[0]?.error ?? '', /Check Sent/);
  });

  it('treats an error it does not understand as unclear', async () => {
    const h = await harness();
    await queued(h, await ready(h));
    h.mail.onSend = () => Promise.reject(new Error('something with secret details'));
    h.clock.now = T0 + HOUR;
    await h.scheduler.tick();
    await h.scheduler.tick();
    assert.equal(h.mail.sends.length, 1);
    const [job] = h.scheduler.list(ALICE);
    assert.equal(job?.status, 'failed');
    assert.match(job?.error ?? '', /Check Sent/);
    assert.doesNotMatch(job?.error ?? '', /secret details/);
  });

  it('keeps a delivered message delivered even if filing the copy fails or hangs the wrong way', async () => {
    const h = await harness();
    const session = await ready(h);
    await queued(h, session);
    h.filer.onAppend = () => Promise.reject(new ImapFailure('failed', 'no folder'));
    h.clock.now = T0 + HOUR;
    await h.scheduler.tick();
    await h.scheduler.tick();
    const [job] = h.scheduler.list(ALICE);
    assert.equal(h.mail.sends.length, 1);
    assert.equal(job?.status, 'sent');
    assert.equal(job?.copy, 'not_filed');
  });
});

describe('retries', () => {
  it('retries only what is known to have sent nothing, with growing waits, and then succeeds', async () => {
    const h = await harness();
    await queued(h, await ready(h));
    let attempts = 0;
    h.mail.onSend = () => {
      attempts += 1;
      return attempts <= 2 ? Promise.reject(new SmtpFailure('unreachable', 'The mail server could not be reached.')) : Promise.resolve({ refused: [] });
    };
    h.clock.now = T0 + HOUR;
    await h.scheduler.tick();
    assert.equal(attempts, 1);
    assert.deepEqual(statuses(h), ['pending']);
    await h.scheduler.tick();
    assert.equal(attempts, 1, 'waits before the next try');
    h.clock.now += RETRY_DELAYS_MS[0] ?? 0;
    await h.scheduler.tick();
    assert.equal(attempts, 2);
    h.clock.now += (RETRY_DELAYS_MS[1] ?? 0) - 1;
    await h.scheduler.tick();
    assert.equal(attempts, 2);
    h.clock.now += 1;
    await h.scheduler.tick();
    assert.equal(attempts, 3);
    assert.deepEqual(statuses(h), ['sent']);
  });

  it('gives up after the last wait with a message that nothing was sent', async () => {
    const h = await harness();
    await queued(h, await ready(h));
    h.mail.onSend = () => Promise.reject(new SmtpFailure('unreachable', 'The mail server asked to try again later (4.7.1 greylisted).', 450));
    h.clock.now = T0 + HOUR;
    for (let step = 0; step < 100; step += 1) {
      await h.scheduler.tick();
      h.clock.now += 5000;
    }
    assert.equal(h.mail.sends.length, RETRY_DELAYS_MS.length + 1);
    const [job] = h.scheduler.list(ALICE);
    assert.equal(job?.status, 'failed');
    assert.match(job?.error ?? '', /not sent/i);
    assert.doesNotMatch(job?.error ?? '', /Check Sent/);
  });

  it('never retries past the lateness limit', async () => {
    const h = await harness();
    await queued(h, await ready(h));
    h.mail.onSend = () => Promise.reject(new SmtpFailure('unreachable', 'The mail server could not be reached.'));
    h.clock.now = T0 + HOUR + MAX_LATE_MS - 10_000;
    await h.scheduler.tick();
    assert.equal(h.mail.sends.length, 1);
    assert.equal(h.scheduler.list(ALICE)[0]?.status, 'failed', 'the next try would be too late');
  });

  it('fails a refusal without retrying and shows the server\'s reason to the owner', async () => {
    const h = await harness();
    await queued(h, await ready(h));
    h.mail.onSend = () => Promise.reject(new SmtpFailure('rejected', 'The mail server refused the message (5.7.1 Sender address rejected).', 553));
    h.clock.now = T0 + HOUR;
    await h.scheduler.tick();
    await h.scheduler.tick();
    assert.equal(h.mail.sends.length, 1);
    assert.match(h.scheduler.list(ALICE)[0]?.error ?? '', /Sender address rejected.*not sent/i);
  });
});

describe('lateness', () => {
  it('does not send a message more than five minutes late, and says so', async () => {
    const h = await harness();
    await queued(h, await ready(h));
    h.clock.now = T0 + HOUR + MAX_LATE_MS + 1;
    await h.scheduler.tick();
    assert.equal(h.mail.sends.length, 0);
    const [job] = h.scheduler.list(ALICE);
    assert.equal(job?.status, 'failed');
    assert.match(job?.error ?? '', /five minutes/);
    assert.deepEqual(await readdir(path.join(h.directory, 'blobs')), [], 'the message is deleted');
  });

  it('sends a message that is exactly at the limit', async () => {
    const h = await harness();
    await queued(h, await ready(h));
    h.clock.now = T0 + HOUR + MAX_LATE_MS;
    await h.scheduler.tick();
    assert.equal(h.mail.sends.length, 1);
  });

  it('fails messages a restart held up for too long instead of sending them in a burst', async () => {
    const h = await harness();
    const session = await ready(h);
    for (let index = 0; index < 3; index += 1) await queued(h, session);
    const next = await h.reopen();
    h.clock.now = T0 + 10 * HOUR;
    await next.scheduler.tick();
    assert.equal(h.mail.sends.length, 0);
    assert.deepEqual(next.scheduler.list(ALICE).map((job) => job.status), ['failed', 'failed', 'failed']);
  });
});

describe('concurrency limits', () => {
  it('runs at most two sends per user and four overall, and picks up the rest later', async () => {
    const h = await harness();
    const users = [ALICE, MALLORY, 'carol@example.test', 'dave@example.test'];
    for (const user of users) {
      const session = await ready(h, user);
      for (let index = 0; index < 4; index += 1) await queued(h, session, { from: user });
    }
    let active = 0;
    let peak = 0;
    const activeByUser = new Map<string, number>();
    const peakByUser = new Map<string, number>();
    const release: (() => void)[] = [];
    let hold = true;
    h.mail.onSend = (message) => {
      active += 1;
      peak = Math.max(peak, active);
      activeByUser.set(message.user, (activeByUser.get(message.user) ?? 0) + 1);
      peakByUser.set(message.user, Math.max(peakByUser.get(message.user) ?? 0, activeByUser.get(message.user) ?? 0));
      const finish = (): void => {
        active -= 1;
        activeByUser.set(message.user, (activeByUser.get(message.user) ?? 1) - 1);
      };
      if (!hold) {
        finish();
        return Promise.resolve({ refused: [] });
      }
      return new Promise((resolve) => {
        release.push(() => {
          finish();
          resolve({ refused: [] });
        });
      });
    };
    h.clock.now = T0 + HOUR;
    const running = h.scheduler.tick();
    await h.mail.whenSent(GLOBAL_CONCURRENCY);
    await h.scheduler.tick();
    assert.equal(h.mail.sends.length, GLOBAL_CONCURRENCY, 'a second run does not start more while four are in flight');
    assert.equal(peak, GLOBAL_CONCURRENCY);
    for (const count of peakByUser.values()) assert.ok(count <= USER_CONCURRENCY);
    hold = false;
    for (const done of release.splice(0)) done();
    await running;
    for (let round = 0; round < 10 && h.mail.sends.length < 16; round += 1) await h.scheduler.tick();
    assert.equal(h.mail.sends.length, 16, 'everything is sent eventually');
    assert.ok(peak <= GLOBAL_CONCURRENCY);
    for (const count of peakByUser.values()) assert.ok(count <= USER_CONCURRENCY);
  });
});

describe('the app password', () => {
  it('is checked against the mail server before it is stored, and a refused one is not stored', async () => {
    const h = await harness();
    assert.deepEqual(await h.scheduler.saveCredential(ALICE, 'wrong'), { ok: false, reason: 'rejected' });
    assert.equal(h.scheduler.credential(ALICE).configured, false);
    h.mail.onVerify = () => Promise.reject(new SmtpFailure('unreachable', 'down'));
    assert.deepEqual(await h.scheduler.saveCredential(ALICE, PASSWORD), { ok: false, reason: 'unreachable' });
    assert.equal(h.scheduler.credential(ALICE).configured, false);
    h.mail.onVerify = () => Promise.resolve();
    const saved = await h.scheduler.saveCredential(ALICE, PASSWORD);
    assert.ok(saved.ok);
    assert.equal(saved.credential.configured, true);
    assert.equal(saved.credential.state, 'ok');
    assert.equal(saved.credential.imap, 'ok');
    assert.equal(saved.credential.imapAvailable, true);
    assert.equal(saved.credential.copyToSelf, false);
    assert.deepEqual(Object.keys(saved.credential).sort(), ['configured', 'configuredAt', 'copyToSelf', 'imap', 'imapAvailable', 'source', 'state']);
    assert.equal(saved.credential.source, 'manual');
    assert.doesNotMatch(JSON.stringify(saved), /app-password/);
  });

  it('is stored encrypted and never logged', async () => {
    const h = await harness();
    await queued(h, await ready(h));
    h.clock.now = T0 + HOUR;
    await h.scheduler.tick();
    const onDisk = (await readFile(path.join(h.directory, 'queue.json'))).toString('latin1');
    assert.doesNotMatch(onDisk, /app-password/);
    assert.doesNotMatch(JSON.stringify(h.logs), /app-password|Secret body|bob@example|alice@example|Quarterly/);
    assert.ok(h.logs.length >= 3);
  });

  it('records what IMAP allows: ok, refused, unreachable, or not set up on this server', async () => {
    const h = await harness();
    h.filer.onVerify = () => Promise.reject(new ImapFailure('auth', 'refused'));
    const refused = await h.scheduler.saveCredential(ALICE, PASSWORD);
    assert.ok(refused.ok);
    assert.equal(refused.credential.imap, 'rejected');
    h.filer.onVerify = () => Promise.reject(new ImapFailure('failed', 'down'));
    const down = await h.scheduler.saveCredential(ALICE, PASSWORD);
    assert.ok(down.ok);
    assert.equal(down.credential.imap, 'unreachable');
    const none = await harness({ imap: false });
    const without = await none.scheduler.saveCredential(ALICE, PASSWORD);
    assert.ok(without.ok);
    assert.equal(without.credential.imap, 'not_configured');
    assert.equal(without.credential.imapAvailable, false);
  });

  it('can be tested again, which notices a revoked password and a restored one', async () => {
    const h = await harness();
    await ready(h);
    h.mail.onVerify = () => Promise.reject(new SmtpFailure('auth', 'refused', 535));
    assert.deepEqual(await h.scheduler.testCredential(ALICE), { ok: false, reason: 'rejected' });
    assert.equal(h.scheduler.credential(ALICE).state, 'rejected');
    h.mail.onVerify = () => Promise.reject(new SmtpFailure('unreachable', 'down'));
    assert.deepEqual(await h.scheduler.testCredential(ALICE), { ok: false, reason: 'unreachable' });
    assert.equal(h.scheduler.credential(ALICE).state, 'rejected', 'an outage does not change what is known');
    h.mail.onVerify = () => Promise.resolve();
    const again = await h.scheduler.testCredential(ALICE);
    assert.ok(again.ok);
    assert.equal(h.scheduler.credential(ALICE).state, 'ok');
    assert.deepEqual(await h.scheduler.testCredential(MALLORY), { ok: false, reason: 'rejected' });
  });

  it('stops scheduling and fails queued messages fast when the mail server rejects it at send time', async () => {
    const h = await harness();
    const session = await ready(h);
    await queued(h, session, { sendAt: T0 + HOUR });
    await queued(h, session, { sendAt: T0 + 2 * HOUR });
    h.mail.onSend = () => Promise.reject(new SmtpFailure('auth', 'refused', 535));
    h.clock.now = T0 + HOUR;
    await h.scheduler.tick();
    assert.match(h.scheduler.list(ALICE)[0]?.error ?? '', /no longer accepts your app password/);
    assert.equal(h.scheduler.credential(ALICE).state, 'rejected');
    assert.deepEqual(await h.scheduler.schedule(session, input()), { ok: false, reason: 'credential_rejected' });
    h.clock.now = T0 + 2 * HOUR;
    await h.scheduler.tick();
    assert.equal(h.mail.sends.length, 1, 'the second message never reached the mail server');
    assert.deepEqual(statuses(h), ['failed', 'failed']);
    const renewed = await h.scheduler.saveCredential(ALICE, PASSWORD);
    assert.ok(renewed.ok);
    assert.equal(renewed.credential.state, 'ok');
  });

  it('removing it fails what was queued, deletes the stored messages and forgets the password', async () => {
    const h = await harness();
    const session = await ready(h);
    await queued(h, session);
    const other = await ready(h, MALLORY);
    h.sogo.accounts = [{ identities: [{ email: ALICE }, { email: MALLORY }], specialMailboxes: { Sent: 'Sent' } }];
    await queued(h, other, { from: MALLORY });
    assert.equal(await h.scheduler.removeCredential(ALICE), 1);
    assert.equal(h.scheduler.credential(ALICE).configured, false);
    assert.equal(h.store.readPassword(ALICE), undefined);
    assert.equal(h.scheduler.list(ALICE)[0]?.status, 'failed');
    assert.match(h.scheduler.list(ALICE)[0]?.error ?? '', /removed/);
    assert.equal(h.scheduler.list(MALLORY)[0]?.status, 'pending', 'another user is not affected');
    assert.equal((await readdir(path.join(h.directory, 'blobs'))).length, 1);
    h.clock.now = T0 + HOUR;
    await h.scheduler.tick();
    assert.equal(h.mail.sends.length, 1);
    assert.equal(h.mail.sends[0]?.user, MALLORY);
    assert.deepEqual(await h.scheduler.schedule(session, input()), { ok: false, reason: 'no_credential' });
  });

  it('adds the sender to the delivery list, not to the headers, only when asked', async () => {
    const h = await harness();
    const session = await ready(h);
    assert.equal(await h.scheduler.setCopyToSelf(ALICE, true), true);
    assert.equal(h.scheduler.credential(ALICE).copyToSelf, true);
    await queued(h, session);
    assert.equal(await h.scheduler.setCopyToSelf(ALICE, false), true);
    await queued(h, session);
    h.clock.now = T0 + HOUR;
    await h.scheduler.tick();
    const withCopy = h.mail.sends.find((message) => message.recipients.includes('alice@example.test'));
    assert.deepEqual(withCopy?.recipients, ['bob@example.test', 'alice@example.test']);
    assert.doesNotMatch(withCopy?.raw.toString() ?? '', /^Bcc:/im);
    assert.equal(h.mail.sends.filter((message) => message.recipients.length === 1).length, 1);
    assert.equal(await h.scheduler.setCopyToSelf(MALLORY, true), false, 'no password, no setting');
  });

  it('skips the sent copy when IMAP did not accept the app password, and when there is no IMAP', async () => {
    const h = await harness();
    h.filer.onVerify = () => Promise.reject(new ImapFailure('auth', 'refused'));
    await queued(h, await ready(h));
    h.clock.now = T0 + HOUR;
    await h.scheduler.tick();
    assert.equal(h.filer.copies.length, 0);
    assert.equal(h.scheduler.list(ALICE)[0]?.copy, 'skipped');
    const none = await harness({ imap: false });
    await queued(none, await ready(none));
    none.clock.now = T0 + HOUR;
    await none.scheduler.tick();
    assert.equal(none.scheduler.list(ALICE)[0]?.status, 'sent');
    assert.equal(none.scheduler.list(ALICE)[0]?.copy, 'skipped');
  });

  it('notes a recipient the mail server refused while taking the message for the others', async () => {
    const h = await harness();
    await queued(h, await ready(h), { to: ['bob@example.test', 'cara@example.test'] });
    h.mail.onSend = () => Promise.resolve({ refused: ['cara@example.test'] });
    h.clock.now = T0 + HOUR;
    await h.scheduler.tick();
    const [job] = h.scheduler.list(ALICE);
    assert.equal(job?.status, 'sent');
    assert.match(job?.note ?? '', /did not accept cara@example\.test/);
  });
});

describe('scheduling checks', () => {
  it('needs an app password first', async () => {
    const h = await harness();
    assert.deepEqual(await h.scheduler.schedule(h.login(), input()), { ok: false, reason: 'no_credential' });
    assert.equal(h.sogo.requests.length, 0);
  });

  it('enforces the time window', async () => {
    const h = await harness();
    const session = await ready(h);
    assert.deepEqual(await h.scheduler.schedule(session, input({ sendAt: T0 + MIN_LEAD_MS - 1 })), { ok: false, reason: 'too_soon' });
    assert.deepEqual(await h.scheduler.schedule(session, input({ sendAt: T0 - HOUR })), { ok: false, reason: 'too_soon' });
    assert.ok((await h.scheduler.schedule(session, input({ sendAt: T0 + MIN_LEAD_MS }))).ok);
    assert.deepEqual(await h.scheduler.schedule(session, input({ sendAt: T0 + 72 * HOUR + 1 })), { ok: false, reason: 'too_far' });
    assert.ok((await h.scheduler.schedule(session, input({ sendAt: T0 + 72 * HOUR }))).ok);
  });

  it('only allows the user\'s own addresses as From', async () => {
    const h = await harness();
    const session = await ready(h);
    assert.ok((await h.scheduler.schedule(session, input({ from: 'Sales <SALES@example.test>' }))).ok, 'a SOGo identity, any case');
    assert.deepEqual(await h.scheduler.schedule(session, input({ from: 'CEO <ceo@example.test>' })), { ok: false, reason: 'from_not_allowed' });
    assert.deepEqual(await h.scheduler.schedule(session, input({ from: 'Alice <alice@example.test.evil.test>' })), { ok: false, reason: 'from_not_allowed' });
    assert.deepEqual(await h.scheduler.schedule(session, input({ from: 'bob@example.test' })), { ok: false, reason: 'from_not_allowed' });
    assert.deepEqual(await h.scheduler.schedule(session, input({ from: 'not an address' })), { ok: false, reason: 'invalid_message', problem: 'invalid_from' });
    assert.equal(h.store.pendingFor(ALICE).length, 1);
  });

  it('allows the login address even when SOGo lists no identity for it', async () => {
    const h = await harness();
    h.sogo.accounts = [{ identities: [], specialMailboxes: {} }];
    const session = await ready(h);
    assert.ok((await h.scheduler.schedule(session, input())).ok);
    assert.equal(h.store.pendingFor(ALICE)[0]?.meta?.sentFolder, undefined);
  });

  it('only supports the main mailbox', async () => {
    const h = await harness();
    assert.deepEqual(await h.scheduler.schedule(await ready(h), input({ accountId: '1' })), { ok: false, reason: 'unsupported_account' });
  });

  it('rejects an invalid message with the reason, without touching the queue', async () => {
    const h = await harness();
    const session = await ready(h);
    const bad = input({ to: ['bob@example.test\r\nBcc: eve@example.test'] });
    assert.deepEqual(await h.scheduler.schedule(session, bad), { ok: false, reason: 'invalid_message', problem: 'invalid_recipient' });
    assert.deepEqual(await h.scheduler.schedule(session, input({ to: [] })), { ok: false, reason: 'invalid_message', problem: 'no_recipient' });
    assert.deepEqual(await h.scheduler.schedule(session, input({ subject: 'Hi\r\nBcc: eve@example.test' })), { ok: false, reason: 'invalid_message', problem: 'invalid_subject' });
    assert.equal(h.store.jobsFor(ALICE).length, 0);
    assert.deepEqual(await readdir(path.join(h.directory, 'blobs')), []);
  });

  it('reports a SOGo session that has ended or a SOGo that does not answer', async () => {
    const h = await harness();
    const session = await ready(h);
    h.sogo.status = 401;
    assert.deepEqual(await h.scheduler.schedule(session, input()), { ok: false, reason: 'session_ended' });
    h.sogo.status = 500;
    assert.deepEqual(await h.scheduler.schedule(session, input()), { ok: false, reason: 'unavailable' });
    h.sogo.status = 200;
    h.sogo.accounts = { not: 'a list' };
    assert.deepEqual(await h.scheduler.schedule(session, input()), { ok: false, reason: 'unavailable' });
  });

  it('refuses the same draft twice while it is queued, including two requests at once', async () => {
    const h = await harness();
    const session = await ready(h);
    const results = await Promise.all([1, 2, 3].map(() => h.scheduler.schedule(session, input({ draftId: 'newDraft-same' }))));
    assert.equal(results.filter((result) => result.ok).length, 1);
    assert.deepEqual(results.filter((result) => !result.ok), [{ ok: false, reason: 'duplicate' }, { ok: false, reason: 'duplicate' }]);
    assert.deepEqual(await h.scheduler.schedule(session, input({ draftId: 'newDraft-same' })), { ok: false, reason: 'duplicate' });
    assert.ok((await h.scheduler.schedule(session, input({ draftId: 'newDraft-other' }))).ok);
  });

  it('lets a cancelled draft be scheduled again', async () => {
    const h = await harness();
    const session = await ready(h);
    const first = await h.scheduler.schedule(session, input({ draftId: 'newDraft-again' }));
    assert.ok(first.ok);
    assert.equal(await h.scheduler.cancel(ALICE, first.job.id), 'removed');
    assert.ok((await h.scheduler.schedule(session, input({ draftId: 'newDraft-again' }))).ok);
  });

  it('enforces the per-user, overall and size caps', async () => {
    const h = await harness({ limits: { maxPendingPerUser: 2, maxPendingTotal: 3, maxMessageBytes: 3000, maxTotalBytes: 100_000 }, maxMessageBytes: 3000 });
    const alice = await ready(h);
    const mallory = await ready(h, MALLORY);
    h.sogo.accounts = [{ identities: [{ email: ALICE }, { email: MALLORY }], specialMailboxes: { Sent: 'Sent' } }];
    await queued(h, alice);
    await queued(h, alice);
    assert.deepEqual(await h.scheduler.schedule(alice, input()), { ok: false, reason: 'user_limit' });
    await queued(h, mallory, { from: MALLORY });
    assert.deepEqual(await h.scheduler.schedule(mallory, input({ from: MALLORY })), { ok: false, reason: 'total_limit' });
    const big = await harness({ limits: { maxMessageBytes: 3000 }, maxMessageBytes: 3000 });
    assert.deepEqual(await big.scheduler.schedule(await ready(big), input({ text: `<p>${'x'.repeat(5000)}</p>` })), { ok: false, reason: 'too_large' });
  });
});

describe('protecting the mail server from failed logins', () => {
  it('keeps the throttle slot when the mail server refuses the app password at send time, and hands it back otherwise', async () => {
    const refused = await harness({ throttle: { maxPerUser: 1 } });
    await queued(refused, await ready(refused));
    refused.mail.onSend = () => Promise.reject(new SmtpFailure('auth', 'refused', 535));
    refused.clock.now = T0 + HOUR;
    await refused.scheduler.tick();
    assert.equal(refused.throttle.reserve('scheduler', ALICE).allowed, false, 'the refused login still counts');

    const fine = await harness({ throttle: { maxPerUser: 1 } });
    await queued(fine, await ready(fine));
    fine.clock.now = T0 + HOUR;
    await fine.scheduler.tick();
    assert.deepEqual(statuses(fine), ['sent']);
    assert.equal(fine.throttle.reserve('scheduler', ALICE).allowed, true, 'a login that worked leaves no mark');
  });

  it('waits instead of logging in when the limits are spent, and sends once they allow it', async () => {
    const h = await harness({ throttle: { maxGlobal: 1, windowMs: MINUTE } });
    await queued(h, await ready(h));
    h.clock.now = T0 + HOUR;
    assert.ok(h.throttle.reserve('someone-else', 'bob@example.test').allowed);
    await h.scheduler.tick();
    assert.equal(h.mail.sends.length, 0, 'no login was made');
    assert.deepEqual(statuses(h), ['pending']);
    h.clock.now += MINUTE + 1;
    await h.scheduler.tick();
    assert.equal(h.mail.sends.length, 1);
    assert.deepEqual(statuses(h), ['sent']);
  });

  it('fails the message when the pause would outlast the lateness limit', async () => {
    const h = await harness({ throttle: { maxGlobal: 1 } });
    await queued(h, await ready(h));
    h.clock.now = T0 + HOUR;
    assert.ok(h.throttle.reserve('someone-else', 'bob@example.test').allowed);
    await h.scheduler.tick();
    assert.equal(h.mail.sends.length, 0);
    assert.deepEqual(statuses(h), ['failed']);
    assert.match(h.scheduler.list(ALICE)[0]?.error ?? '', /paused/);
  });

  it('remembers that IMAP refused the app password, so later messages do not try it again', async () => {
    const h = await harness();
    const session = await ready(h);
    await queued(h, session, { sendAt: T0 + HOUR });
    await queued(h, session, { sendAt: T0 + 2 * HOUR });
    h.filer.onAppend = () => Promise.reject(new ImapFailure('auth', 'refused'));
    h.clock.now = T0 + HOUR;
    await h.scheduler.tick();
    assert.equal(h.scheduler.credential(ALICE).imap, 'rejected');
    h.clock.now = T0 + 2 * HOUR;
    await h.scheduler.tick();
    assert.equal(h.filer.copies.length, 1, 'the second message did not make another IMAP login');
    assert.deepEqual(statuses(h), ['sent', 'sent']);
  });
});

describe('one user cannot use up the queue', () => {
  it('refuses a user who is at the pending limit before downloading anything', async () => {
    const h = await harness({ limits: { maxPendingPerUser: 1 } });
    const session = await ready(h);
    await queued(h, session);
    const before = h.sogo.requests.length;
    assert.deepEqual(await h.scheduler.schedule(session, input({ attachments: ['Report.pdf'] })), { ok: false, reason: 'user_limit' });
    assert.equal(h.sogo.requests.length, before, 'SOGo was not asked for anything');
  });

  it('allows two schedule requests at once per user and turns the rest away', async () => {
    const h = await harness();
    const session = await ready(h);
    const results = await Promise.all(Array.from({ length: USER_SCHEDULING + 1 }, () => h.scheduler.schedule(session, input())));
    assert.deepEqual(results.map((result) => (result.ok ? 'ok' : result.reason)), ['ok', 'ok', 'busy']);
    const other = await ready(h, MALLORY);
    h.sogo.accounts = [{ identities: [{ email: ALICE }, { email: MALLORY }], specialMailboxes: { Sent: 'Sent' } }];
    assert.ok((await h.scheduler.schedule(other, input({ from: MALLORY }))).ok, 'another user is not affected');
    assert.ok((await h.scheduler.schedule(session, input())).ok, 'the slots come back once the requests end');
  });

  it('gives one user at most a fifth of the queue\'s bytes', async () => {
    const h = await harness({ limits: { maxMessageBytes: 10_000, maxTotalBytes: 60_000 }, maxMessageBytes: 10_000 });
    const alice = await ready(h);
    const mallory = await ready(h, MALLORY);
    h.sogo.accounts = [{ identities: [{ email: ALICE }, { email: MALLORY }], specialMailboxes: { Sent: 'Sent' } }];
    const text = `<p>${'x'.repeat(3000)}</p>`;
    assert.ok((await h.scheduler.schedule(alice, input({ text }))).ok);
    assert.deepEqual(await h.scheduler.schedule(alice, input({ text })), { ok: false, reason: 'user_limit' });
    assert.ok((await h.scheduler.schedule(mallory, input({ text, from: MALLORY }))).ok, 'the rest of the queue is still open to others');
  });

  it('treats the same saved draft as one draft whatever id the client gives it', async () => {
    const h = await harness();
    const session = await ready(h);
    assert.ok((await h.scheduler.schedule(session, input({ uid: 77, draftId: 'newDraft-a' }))).ok);
    assert.deepEqual(await h.scheduler.schedule(session, input({ uid: 77, draftId: 'newDraft-b' })), { ok: false, reason: 'duplicate' });
    assert.ok((await h.scheduler.schedule(session, input({ uid: 78, draftId: 'newDraft-b' }))).ok);
  });

  it('rejects a draft location that is not exactly one saved message before any work', async () => {
    const h = await harness();
    const session = await ready(h);
    const bad = input();
    assert.ok(bad.draft);
    const tampered = { ...bad, draft: { ...bad.draft, segments: ['Mail', '0', '..', '12'] } };
    assert.deepEqual(await h.scheduler.schedule(session, tampered), { ok: false, reason: 'invalid_draft' });
    assert.equal(h.sogo.requests.length, 0);
  });
});

describe('attachments', () => {
  it('fetches the draft\'s files with the live session and puts them in the stored message', async () => {
    const h = await harness();
    const session = await ready(h);
    await queued(h, session, { attachments: ['Report.pdf'] });
    const paths = h.sogo.requests.map((request) => request.path);
    assert.ok(paths.includes('/SOGo/so/alice%40example.test/Mail/0/folderDrafts/12/view'));
    assert.ok(paths.includes('/SOGo/so/alice%40example.test/Mail/0/folderDrafts/12/2/asAttachment/Report.pdf'));
    h.clock.now = T0 + HOUR;
    await h.scheduler.tick();
    const text = h.mail.sends[0]?.raw.toString() ?? '';
    assert.match(text, /Content-Disposition: attachment; filename="?Report\.pdf"?/);
    assert.ok(text.includes(Buffer.from('%PDF-1.4 the report').toString('base64')));
  });

  it('does not queue a message when a listed attachment cannot be found or read', async () => {
    const h = await harness();
    const session = await ready(h);
    assert.deepEqual(await h.scheduler.schedule(session, input({ attachments: ['Missing.pdf'] })), { ok: false, reason: 'attachment_unavailable' });
    h.sogo.parts.clear();
    assert.deepEqual(await h.scheduler.schedule(session, input({ attachments: ['Report.pdf'] })), { ok: false, reason: 'attachment_unavailable' });
    assert.deepEqual(await h.scheduler.schedule(session, input({ attachments: ['Report.pdf', 'Report.pdf'] })), { ok: false, reason: 'attachment_unavailable' });
    assert.equal(h.store.jobsFor(ALICE).length, 0);
  });

  it('only follows links that lie inside the saved draft of the same user', async () => {
    const h = await harness();
    const session = await ready(h);
    const evil = [
      'https://mail.example.test/SOGo/so/mallory%40example.test/Mail/0/folderDrafts/12/2/asAttachment/Report.pdf',
      'https://mail.example.test/SOGo/so/alice%40example.test/Mail/0/folderINBOX/99/2/asAttachment/Report.pdf',
      'https://mail.example.test/SOGo/so/alice%40example.test/Mail/0/folderDrafts/12',
      'https://mail.example.test/SOGo/so/alice%40example.test/Mail/0/folderDrafts/12/../99/2/Report.pdf',
      'https://mail.example.test/SOGo/so/alice%40example.test/Mail/0/folderDrafts/12/%2e%2e/99/Report.pdf',
      'https://mail.example.test/SOGo/so/alice%40example.test/Calendar/personal/x.ics',
      'https://mail.example.test/somewhere/else/Report.pdf',
      '/SOGo/so/alice%40example.test/Mail/0/folderDrafts/120/2/Report.pdf',
    ];
    for (const downloadURL of evil) {
      h.sogo.view = { parts: [{ type: 'UIxMailPartLinkViewer', filename: 'Report.pdf', contentType: 'application/pdf', downloadURL }] };
      const before = h.sogo.requests.length;
      assert.deepEqual(await h.scheduler.schedule(session, input({ attachments: ['Report.pdf'] })), { ok: false, reason: 'attachment_unavailable' }, downloadURL);
      const fetched = h.sogo.requests.slice(before).map((request) => request.path);
      assert.ok(fetched.every((requested) => requested.endsWith('/mailAccounts') || requested.endsWith('/view')), `only the listing was read, never a part: ${fetched.join(' ')}`);
    }
  });

  it('refuses a draft location that is not exactly one saved message of this account', async () => {
    const h = await harness();
    const session = await ready(h);
    for (const segments of [['Mail', '0', 'folderDrafts', '12', 'send'], ['Mail', '0', '12'], ['Mail', '0', 'Drafts', '12'], ['Mail', '1', 'folderDrafts', '12'], ['Calendar', '0', 'folderDrafts', '12'], ['Mail', '0', 'folderDrafts', '..']]) {
      const request = input({ attachments: ['Report.pdf'] });
      assert.ok(request.draft);
      request.draft = { ...request.draft, segments };
      assert.deepEqual(await h.scheduler.schedule(session, request), { ok: false, reason: 'invalid_draft' }, segments.join('/'));
    }
  });

  it('stops downloading when the files would make the message too large', async () => {
    const h = await harness({ maxMessageBytes: 1000 });
    h.sogo.parts.set('/SOGo/so/alice%40example.test/Mail/0/folderDrafts/12/2/asAttachment/Report.pdf', Buffer.alloc(5000));
    assert.deepEqual(await h.scheduler.schedule(await ready(h), input({ attachments: ['Report.pdf'] })), { ok: false, reason: 'too_large' });
  });
});

describe('ownership', () => {
  it('never shows, cancels or sends for another user', async () => {
    const h = await harness();
    const alice = await ready(h);
    const mallory = await ready(h, MALLORY);
    const id = await queued(h, alice);
    assert.deepEqual(h.scheduler.list(MALLORY), []);
    assert.equal(await h.scheduler.cancel(MALLORY, id), 'not_found');
    assert.equal(h.scheduler.list(ALICE).length, 1);
    assert.deepEqual(await h.scheduler.schedule(mallory, input({ from: 'Alice <alice@example.test>' })), { ok: false, reason: 'from_not_allowed' });
    h.clock.now = T0 + HOUR;
    await h.scheduler.tick();
    assert.equal(h.mail.sends.length, 1);
    assert.equal(h.mail.sends[0]?.user, ALICE, 'always sent with the owner\'s own password');
    assert.equal(h.mail.sends[0]?.password, PASSWORD);
    assert.equal(h.scheduler.credential(MALLORY).configured, true);
    await h.scheduler.removeCredential(MALLORY);
    assert.equal(h.scheduler.credential(ALICE).configured, true);
  });

  it('matches the account however the address is written, and keeps the job after signing in again', async () => {
    const h = await harness();
    await queued(h, await ready(h));
    assert.equal(h.scheduler.list('Alice@Example.test').length, 1);
    assert.equal(h.scheduler.credential(' ALICE@example.test ').configured, true);
  });

  it('cancels a pending job without sending it and dismisses a finished one', async () => {
    const h = await harness();
    const session = await ready(h);
    const first = await queued(h, session);
    await queued(h, session, { sendAt: T0 + 2 * MINUTE });
    assert.equal(await h.scheduler.cancel(ALICE, first), 'removed');
    assert.equal(await h.scheduler.cancel(ALICE, first), 'not_found');
    h.clock.now = T0 + 3 * MINUTE;
    await h.scheduler.tick();
    assert.equal(h.mail.sends.length, 1);
    const [done] = h.scheduler.list(ALICE);
    assert.equal(done?.status, 'sent');
    assert.equal(await h.scheduler.cancel(ALICE, done?.id ?? ''), 'removed');
    assert.deepEqual(h.scheduler.list(ALICE), []);
  });

  it('lists soonest first and forgets finished jobs after 24 hours', async () => {
    const h = await harness();
    const session = await ready(h);
    await queued(h, session, { sendAt: T0 + 5 * HOUR });
    await queued(h, session, { sendAt: T0 + 2 * MINUTE });
    assert.deepEqual(h.scheduler.list(ALICE).map((job) => job.sendAt), [new Date(T0 + 2 * MINUTE).toISOString(), new Date(T0 + 5 * HOUR).toISOString()]);
    h.clock.now = T0 + 3 * MINUTE;
    await h.scheduler.tick();
    h.clock.now = T0 + 5 * HOUR;
    await h.scheduler.tick();
    assert.deepEqual(statuses(h), ['sent', 'sent']);
    h.clock.now = T0 + 24 * HOUR + 4 * MINUTE;
    await h.scheduler.tick();
    assert.equal(h.scheduler.list(ALICE).length, 1, 'the first one is past the 24 hour window');
    h.clock.now = T0 + 29 * HOUR + 1;
    await h.scheduler.tick();
    assert.equal(h.scheduler.list(ALICE).length, 0);
  });
});

describe('a changed encryption key', () => {
  it('shows queued messages as needing attention, never sends them, and lets the owner remove them', async () => {
    const h = await harness();
    const session = await ready(h);
    const id = await queued(h, session);
    const next = await h.reopen(randomBytes(32));
    const [job] = next.scheduler.list(ALICE);
    assert.equal(job?.status, 'attention');
    assert.match(job?.error ?? '', /different encryption key/);
    assert.deepEqual(job?.summary, { to: [], subject: '' });
    assert.equal(next.scheduler.credential(ALICE).state, 'unreadable');
    h.clock.now = T0 + HOUR;
    await next.scheduler.tick();
    assert.equal(h.mail.sends.length, 0);
    assert.deepEqual(await next.scheduler.schedule(session, input()), { ok: false, reason: 'credential_unreadable' });
    assert.equal(await next.scheduler.cancel(ALICE, id), 'removed');
    assert.deepEqual(next.scheduler.list(ALICE), []);
    const entered = await next.scheduler.saveCredential(ALICE, PASSWORD);
    assert.ok(entered.ok);
    assert.equal(entered.credential.state, 'ok');
    h.clock.now = T0;
    assert.ok((await next.scheduler.schedule(session, input())).ok, 'works again once the password is entered');
  });
});
