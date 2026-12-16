import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { startFakeImap, startFakeSmtp, type FakeImap, type FakeSmtp } from '../dev/fake-mail.ts';
import { csrfToken } from '../server/csrf.ts';
import { MailboxJobs } from '../server/mailbox-jobs.ts';
import { ReminderStore } from '../server/mailbox-jobs-store.ts';
import { ScheduleCrypto } from '../server/schedule-crypto.ts';
import { ImapFlowFiler } from '../server/schedule-imap.ts';
import { NodemailerTransport } from '../server/schedule-smtp.ts';
import { ScheduleStore } from '../server/schedule-store.ts';
import { Scheduler } from '../server/scheduler.ts';
import { GOOD_USER, SECRET, signIn, startApp, type TestApp } from './helpers.ts';
import { raw } from './mail-fixtures.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2030, 0, 1, 12, 0, 0);
const APP_PASSWORD = 'mailcow-app-password-1';
const MALLORY = 'mallory@example.test';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

interface Flow {
  test: TestApp;
  smtp: FakeSmtp;
  imap: FakeImap;
  users: Record<string, string>;
  clock: { now: number };
  jobs: MailboxJobs;
  alice: { cookie: string; csrf: string };
  headers(user: { cookie: string; csrf: string }): Record<string, string>;
  mallory(): { cookie: string; csrf: string };
}

async function startFlow(env: Record<string, string> = {}): Promise<Flow> {
  const users: Record<string, string> = { [GOOD_USER]: APP_PASSWORD, [MALLORY]: APP_PASSWORD };
  const smtp = await startFakeSmtp({ users: { ...users } });
  const imap = await startFakeImap({ users, folders: ['INBOX', 'Sent', 'Drafts', 'Trash', 'Junk', 'Snoozed', 'Lists'] });
  const directory = path.join(await mkdtemp(path.join(os.tmpdir(), 'reminder-flow-')), 'queue');
  const clock = { now: T0 };
  let built: MailboxJobs | undefined;
  const test = await startApp(
    { SCHEDULED_SEND_ENABLED: 'true', SCHEDULE_STORE_PATH: directory, SMTP_HOST: '127.0.0.1', IMAP_HOST: '127.0.0.1', ...env },
    {
      scheduler: async (sogo, config, throttle) => {
        assert.ok(config.scheduledSend.enabled);
        const crypto = ScheduleCrypto.fromEnvironment({ encryptionKey: config.scheduledSend.encryptionKey, sessionSecret: SECRET });
        const store = await ScheduleStore.open({ directory, crypto, limits: { ...config.scheduledSend.limits, maxPendingTotal: 500 }, now: () => clock.now });
        const filer = new ImapFlowFiler({ host: '127.0.0.1', port: imap.port, security: 'none', rejectUnauthorized: true, connectTimeoutMs: 2000, idleTimeoutMs: 2000 });
        built = new MailboxJobs({ store: await ReminderStore.open({ directory, crypto, now: () => clock.now }), credentials: store, access: filer, throttle, now: () => clock.now });
        return new Scheduler({
          store,
          mail: new NodemailerTransport({ host: '127.0.0.1', port: smtp.port, security: 'none', rejectUnauthorized: true, connectTimeoutMs: 2000, idleTimeoutMs: 2000 }),
          filer,
          sogo,
          throttle,
          limits: { maxHorizonMs: config.scheduledSend.maxMs, maxMessageBytes: config.scheduledSend.limits.maxMessageBytes },
          now: () => clock.now,
        });
      },
      reminders: () => built,
    },
  );
  cleanups.push(async () => {
    await test.close();
    await smtp.close();
    await imap.close();
    await rm(path.dirname(directory), { recursive: true, force: true });
  });
  assert.ok(built);
  return {
    test,
    smtp,
    imap,
    users,
    clock,
    jobs: built,
    alice: await signIn(test),
    mallory: () => {
      const session = test.sessions.create({ username: MALLORY, displayName: 'M', cookies: new Map() });
      return { cookie: `wm_sid=${session.id}`, csrf: csrfToken(SECRET, session.id) };
    },
    headers: (user) => ({ cookie: user.cookie, 'x-csrf-token': user.csrf }),
  };
}

const snoozeBody = (overrides: Record<string, unknown> = {}) => ({
  kind: 'snooze',
  dueAt: new Date(T0 + HOUR).toISOString(),
  subject: 'Quarterly numbers',
  from: 'Dana <dana@example.test>',
  folder: 'INBOX',
  snoozed: { path: 'Snoozed' },
  messageId: '<q3@example.test>',
  flag: false,
  ...overrides,
});
const followUpBody = (overrides: Record<string, unknown> = {}) => ({
  kind: 'followup',
  sentAt: new Date(T0).toISOString(),
  days: 2,
  subject: 'Contract draft',
  to: ['bob@example.test'],
  messageId: '<sent-1@example.test>',
  ...overrides,
});

const list = async (flow: Flow, user = flow.alice) => (await flow.test.app.inject({ method: 'GET', url: '/api/reminders', headers: { cookie: user.cookie } })).json<{ jobs: { id: string; status: string; kind: string }[]; background: { ready: boolean; reason: string } }>();
const send = (flow: Flow, method: 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown, user = flow.alice) =>
  flow.test.app.inject({ method, url, headers: flow.headers(user), ...(payload === undefined ? {} : { payload: payload as object }) });
const saveAppPassword = (flow: Flow) => send(flow, 'POST', '/api/scheduled/credential', { password: APP_PASSWORD });

describe('reminders, end to end', () => {
  it('needs a session, and the CSRF token for every change', async () => {
    const flow = await startFlow();
    const { app } = flow.test;
    assert.equal((await app.inject({ method: 'GET', url: '/api/reminders' })).statusCode, 401);
    assert.equal((await app.inject({ method: 'POST', url: '/api/reminders', payload: snoozeBody() })).statusCode, 401);
    const noToken = { cookie: flow.alice.cookie };
    assert.equal((await app.inject({ method: 'POST', url: '/api/reminders', headers: noToken, payload: snoozeBody() })).statusCode, 403);
    const created = await send(flow, 'POST', '/api/reminders', snoozeBody());
    assert.equal(created.statusCode, 201, created.body);
    const { id } = created.json<{ id: string }>();
    assert.equal((await app.inject({ method: 'PATCH', url: `/api/reminders/${id}`, headers: noToken, payload: { action: 'mark_due' } })).statusCode, 403);
    assert.equal((await app.inject({ method: 'DELETE', url: `/api/reminders/${id}`, headers: noToken })).statusCode, 403);
    const crossSite = await app.inject({ method: 'GET', url: '/api/reminders', headers: { cookie: flow.alice.cookie, 'sec-fetch-site': 'cross-site' } });
    assert.equal(crossSite.statusCode, 403);
  });

  it('has no routes when scheduled send is off', async () => {
    const test = await startApp();
    cleanups.push(() => test.close());
    const { cookie } = await signIn(test);
    assert.equal((await test.app.inject({ method: 'GET', url: '/api/reminders', headers: { cookie } })).statusCode, 404);
  });

  it('lists a person\'s own reminders only, and never answers with a cacheable response', async () => {
    const flow = await startFlow();
    await send(flow, 'POST', '/api/reminders', snoozeBody());
    const response = await flow.test.app.inject({ method: 'GET', url: '/api/reminders', headers: { cookie: flow.alice.cookie } });
    assert.match(String(response.headers['cache-control']), /no-store/);
    assert.equal(response.json<{ jobs: unknown[] }>().jobs.length, 1);
    assert.deepEqual((await list(flow, flow.mallory())).jobs, []);
  });

  it('keeps one person\'s reminders out of reach of another', async () => {
    const flow = await startFlow();
    const { id } = (await send(flow, 'POST', '/api/reminders', snoozeBody())).json<{ id: string }>();
    const mallory = flow.mallory();
    assert.equal((await send(flow, 'DELETE', `/api/reminders/${id}`, undefined, mallory)).statusCode, 404);
    assert.equal((await send(flow, 'PATCH', `/api/reminders/${id}`, { action: 'locate', uid: 5 }, mallory)).statusCode, 404);
    assert.equal((await list(flow)).jobs.length, 1);
  });

  it('refuses bad requests without storing anything', async () => {
    const flow = await startFlow();
    const bad = [
      { kind: 'snooze' },
      { ...snoozeBody(), body: 'the text of the message' },
      { ...snoozeBody(), dueAt: 'tomorrow' },
      { ...followUpBody(), to: [] },
      { ...followUpBody(), text: 'hello' },
      { kind: 'other' },
    ];
    for (const payload of bad) assert.equal((await send(flow, 'POST', '/api/reminders', payload)).statusCode, 400, JSON.stringify(payload));
    const late = await send(flow, 'POST', '/api/reminders', snoozeBody({ dueAt: new Date(T0 - 2 * DAY).toISOString() }));
    assert.equal(late.statusCode, 400);
    assert.equal(late.json<{ error: string }>().error, 'invalid_time');
    assert.equal((await send(flow, 'POST', '/api/reminders', followUpBody({ days: 99 }))).statusCode, 400);
    assert.equal((await send(flow, 'PATCH', '/api/reminders/anything', { action: 'explode' })).statusCode, 400);
    assert.equal((await send(flow, 'PATCH', '/api/reminders/anything', { action: 'mark_due' })).statusCode, 404);
    assert.deepEqual((await list(flow)).jobs, []);
  });

  it('changes a job: reschedule, locate, and dismiss', async () => {
    const flow = await startFlow();
    const { id } = (await send(flow, 'POST', '/api/reminders', snoozeBody())).json<{ id: string }>();
    const moved = await send(flow, 'PATCH', `/api/reminders/${id}`, { action: 'reschedule', dueAt: new Date(T0 + 2 * DAY).toISOString() });
    assert.equal(moved.statusCode, 200);
    assert.equal(moved.json<{ dueAt: string }>().dueAt, new Date(T0 + 2 * DAY).toISOString());
    const located = await send(flow, 'PATCH', `/api/reminders/${id}`, { action: 'locate', uid: 9 });
    assert.deepEqual(located.json<{ snoozed: unknown }>().snoozed, { path: 'Snoozed', uid: 9 });
    assert.equal((await send(flow, 'PATCH', `/api/reminders/${id}`, { action: 'mark_due' })).statusCode, 409);
    assert.equal((await send(flow, 'PATCH', `/api/reminders/${id}`, { action: 'reschedule', dueAt: new Date(T0 - 2 * DAY).toISOString() })).statusCode, 400);
    assert.equal((await send(flow, 'DELETE', `/api/reminders/${id}`)).statusCode, 204);
    assert.equal((await send(flow, 'DELETE', `/api/reminders/${id}`)).statusCode, 404);
  });

  describe('with an app password that allows IMAP', () => {
    it('reports that background access is ready only after the app password is saved', async () => {
      const flow = await startFlow();
      assert.deepEqual((await list(flow)).background, { ready: false, reason: 'no_credential' });
      assert.equal((await saveAppPassword(flow)).statusCode, 200);
      assert.deepEqual((await list(flow)).background, { ready: true, reason: 'ready' });
    });

    it('brings a snoozed message back to the inbox as unread at its time', async () => {
      const flow = await startFlow();
      await saveAppPassword(flow);
      const uid = flow.imap.mailboxes.add('Snoozed', raw({ subject: 'Quarterly numbers', messageId: '<q3@example.test>' }), { flags: ['\\Seen'] });
      const created = await send(flow, 'POST', '/api/reminders', snoozeBody({ snoozed: { path: 'Snoozed', uid }, flag: true }));
      assert.equal(created.statusCode, 201);

      await flow.jobs.tick();
      assert.equal(flow.imap.mailboxes.messages('INBOX').length, 0, 'not before its time');

      flow.clock.now = T0 + HOUR;
      await flow.jobs.tick();
      const [back] = flow.imap.mailboxes.messages('INBOX');
      assert.match(back?.raw ?? '', /Subject: Quarterly numbers/);
      assert.deepEqual([...(back?.flags ?? [])], ['\\Flagged']);
      assert.equal(flow.imap.mailboxes.messages('Snoozed').length, 0);
      assert.deepEqual((await list(flow)).jobs.map((job) => job.status), ['returned']);
      assert.equal((await send(flow, 'DELETE', `/api/reminders/${created.json<{ id: string }>().id}`)).statusCode, 204);
    });

    it('asks about a follow-up at its time: a reply cancels it, silence makes it due', async () => {
      const flow = await startFlow();
      await saveAppPassword(flow);
      const answered = (await send(flow, 'POST', '/api/reminders', followUpBody())).json<{ id: string }>();
      const silent = (await send(flow, 'POST', '/api/reminders', followUpBody({ messageId: '<sent-2@example.test>', subject: 'Budget', to: ['carol@example.test'] }))).json<{ id: string }>();
      flow.imap.mailboxes.add('INBOX', raw({ subject: 'Re: Contract draft', messageId: '<r1@example.test>', inReplyTo: '<sent-1@example.test>' }), { internalDate: new Date(T0 + HOUR) });
      flow.imap.mailboxes.add('INBOX', raw({ from: 'carol@example.test', subject: 'Lunch on Friday?', messageId: '<noise@example.test>' }), { internalDate: new Date(T0 + HOUR) });

      flow.clock.now = T0 + 2 * DAY;
      await flow.jobs.tick();

      const after = await list(flow);
      assert.equal(after.jobs.find((job) => job.id === answered.id), undefined);
      assert.equal(after.jobs.find((job) => job.id === silent.id)?.status, 'due');
    });

    it('stops at the first refused login instead of hammering the mail server', async () => {
      const flow = await startFlow();
      await saveAppPassword(flow);
      for (let index = 0; index < 4; index += 1) await send(flow, 'POST', '/api/reminders', snoozeBody({ messageId: `<m${index}@example.test>` }));
      Reflect.deleteProperty(flow.users, GOOD_USER);
      const before = flow.imap.authAttempts.length;

      flow.clock.now = T0 + HOUR;
      await flow.jobs.tick();
      assert.deepEqual(flow.imap.authAttempts.slice(before), [`${GOOD_USER}:rejected`]);
      const after = await list(flow);
      assert.deepEqual(after.background, { ready: false, reason: 'imap_rejected' });
      assert.deepEqual(after.jobs.map((job) => job.status), ['waiting', 'waiting', 'waiting', 'waiting']);

      await flow.jobs.tick();
      assert.equal(flow.imap.authAttempts.length, before + 1);
    });
  });

  it('leaves jobs to the open app when the person has no app password', async () => {
    const flow = await startFlow();
    flow.imap.mailboxes.add('Snoozed', raw({ subject: 'Waiting', messageId: '<q3@example.test>' }));
    await send(flow, 'POST', '/api/reminders', snoozeBody());
    flow.clock.now = T0 + DAY;
    await flow.jobs.tick();
    assert.equal(flow.imap.mailboxes.messages('Snoozed').length, 1);
    assert.equal(flow.imap.authAttempts.length, 0);
    assert.deepEqual((await list(flow)).jobs.map((job) => job.status), ['waiting']);
  });
});
