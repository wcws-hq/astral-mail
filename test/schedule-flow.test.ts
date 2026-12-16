import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { csrfToken } from '../server/csrf.ts';
import { ScheduleCrypto } from '../server/schedule-crypto.ts';
import { ImapFlowFiler } from '../server/schedule-imap.ts';
import { NodemailerTransport } from '../server/schedule-smtp.ts';
import { ScheduleStore } from '../server/schedule-store.ts';
import { Scheduler } from '../server/scheduler.ts';
import { startFakeImap, startFakeSmtp, type FakeImap, type FakeSmtp } from '../dev/fake-mail.ts';
import { GOOD_USER, SECRET, signIn, startApp, type TestApp, type UpstreamHook } from './helpers.ts';

const HOUR = 3_600_000;
const T0 = Date.UTC(2030, 0, 1, 12, 0, 0);
const APP_PASSWORD = 'mailcow-app-password-1';
const MALLORY = 'mallory@example.test';
const PDF = Buffer.from('%PDF-1.4 flow test file');
const PART_PATH = '/SOGo/so/alice%40example.test/Mail/0/folderDrafts/12/2/asAttachment/Report.pdf';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

interface Flow {
  test: TestApp;
  smtp: FakeSmtp;
  imap: FakeImap;
  directory: string;
  clock: { now: number };
  alice: { cookie: string; csrf: string };
  state: { sogoStatus: number };
  mallory(): { cookie: string; csrf: string };
  headers(user: { cookie: string; csrf: string }): Record<string, string>;
  scheduler: Scheduler;
}

async function startFlow(env: Record<string, string> = {}, options: { imap?: boolean; imapKnowsUsers?: boolean } = {}): Promise<Flow> {
  const smtp = await startFakeSmtp({ users: { [GOOD_USER]: APP_PASSWORD, [MALLORY]: APP_PASSWORD } });
  const imap = await startFakeImap({ users: options.imapKnowsUsers === false ? {} : { [GOOD_USER]: APP_PASSWORD, [MALLORY]: APP_PASSWORD }, folders: ['INBOX', 'Sent'] });
  const directory = path.join(await mkdtemp(path.join(os.tmpdir(), 'schedule-flow-')), 'queue');
  const clock = { now: T0 };
  const state = { sogoStatus: 200 };
  const hook: UpstreamHook = ({ path: requested }) => {
    const [, , , uidRaw, area, ...rest] = requested.split('/');
    if (area !== 'Mail' || state.sogoStatus === 0) return undefined;
    if (state.sogoStatus !== 200) return { status: state.sogoStatus, body: '' };
    const uid = decodeURIComponent(uidRaw ?? '');
    if (rest.join('/') === 'mailAccounts') {
      return { status: 200, body: JSON.stringify([{ identities: [{ email: uid }, ...(uid === GOOD_USER ? [{ email: 'sales@example.test' }] : [])], specialMailboxes: { Sent: 'Sent' } }]) };
    }
    if (requested.endsWith('/Mail/0/folderDrafts/12/view')) {
      return {
        status: 200,
        body: JSON.stringify({ parts: [{ type: 'UIxMailPartLinkViewer', filename: 'Report.pdf', contentType: 'application/pdf', downloadURL: `https://mail.example.test${PART_PATH}` }] }),
      };
    }
    if (requested === PART_PATH) return { status: 200, type: 'application/pdf', body: PDF };
    return undefined;
  };
  let built: Scheduler | undefined;
  const test = await startApp(
    {
      SCHEDULED_SEND_ENABLED: 'true',
      SCHEDULE_STORE_PATH: directory,
      SMTP_HOST: '127.0.0.1',
      ...(options.imap === false ? {} : { IMAP_HOST: '127.0.0.1' }),
      SCHEDULE_MAX_HOURS: '72',
      ...env,
    },
    {
      hook,
      scheduler: async (sogo, config, throttle) => {
        assert.ok(config.scheduledSend.enabled);
        const store = await ScheduleStore.open({
          directory,
          crypto: ScheduleCrypto.fromEnvironment({ encryptionKey: config.scheduledSend.encryptionKey, sessionSecret: SECRET }),
          limits: { ...config.scheduledSend.limits, maxPendingTotal: 500 },
          now: () => clock.now,
        });
        built = new Scheduler({
          store,
          mail: new NodemailerTransport({ host: '127.0.0.1', port: smtp.port, security: 'none', rejectUnauthorized: true, connectTimeoutMs: 2000, idleTimeoutMs: 2000 }),
          ...(options.imap === false ? {} : { filer: new ImapFlowFiler({ host: '127.0.0.1', port: imap.port, security: 'none', rejectUnauthorized: true, connectTimeoutMs: 2000, idleTimeoutMs: 2000 }) }),
          sogo,
          throttle,
          limits: { maxHorizonMs: config.scheduledSend.maxMs, maxMessageBytes: config.scheduledSend.limits.maxMessageBytes },
          now: () => clock.now,
        });
        return built;
      },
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
    directory,
    clock,
    state,
    scheduler: built,
    alice: await signIn(test),
    mallory: () => {
      const session = test.sessions.create({ username: MALLORY, displayName: 'M', cookies: new Map() });
      return { cookie: `wm_sid=${session.id}`, csrf: csrfToken(SECRET, session.id) };
    },
    headers: (user) => ({ cookie: user.cookie, 'x-csrf-token': user.csrf }),
  };
}

/** A saved draft of its own, so that several messages of one user are not the same draft. */
function draftOf(uid: number): Record<string, unknown> {
  return { accountId: '0', folder: 'Drafts', uid, draftId: `newDraft-${uid}`, segments: ['Mail', '0', 'folderDrafts', String(uid)] };
}

function body(overrides: Record<string, unknown> = {}, draftId = 'newDraft-1'): Record<string, unknown> {
  return {
    sendAt: new Date(T0 + HOUR).toISOString(),
    message: {
      from: 'Alice <alice@example.test>',
      to: ['Bob <bob@example.test>'],
      cc: [],
      bcc: ['Hidden <hidden@example.test>'],
      subject: 'Quarterly numbers',
      priority: 3,
      receipt: false,
      isHTML: true,
      text: '<p>Secret body text</p>',
    },
    attachments: ['Report.pdf'],
    draft: { accountId: '0', folder: 'Drafts', uid: 12, draftId, segments: ['Mail', '0', 'folderDrafts', '12'] },
    ...overrides,
  };
}

async function enterPassword(flow: Flow, user = flow.alice, password = APP_PASSWORD) {
  return flow.test.app.inject({ method: 'POST', url: '/api/scheduled/credential', headers: flow.headers(user), payload: { password } });
}

describe('scheduled send, end to end', () => {
  it('stores the app password after checking it, queues a message with its attachment, and sends it later over SMTP', async () => {
    const flow = await startFlow();
    const { app } = flow.test;

    const wrong = await enterPassword(flow, flow.alice, 'not the one');
    assert.equal(wrong.statusCode, 400);
    assert.equal(wrong.json<{ error: string }>().error, 'credential_rejected');
    assert.doesNotMatch(wrong.body, /not the one/);
    assert.equal((await app.inject({ method: 'GET', url: '/api/scheduled', headers: { cookie: flow.alice.cookie } })).json<{ credential: { configured: boolean } }>().credential.configured, false);

    const entered = await enterPassword(flow);
    assert.equal(entered.statusCode, 200);
    const credential = entered.json<Record<string, unknown>>();
    assert.deepEqual({ configured: credential['configured'], state: credential['state'], imap: credential['imap'], imapAvailable: credential['imapAvailable'], copyToSelf: credential['copyToSelf'] }, { configured: true, state: 'ok', imap: 'ok', imapAvailable: true, copyToSelf: false });
    assert.doesNotMatch(entered.body, new RegExp(APP_PASSWORD));
    assert.deepEqual(flow.smtp.authAttempts, [`${GOOD_USER}:rejected`, `${GOOD_USER}:accepted`]);
    assert.equal(flow.smtp.deliveries.length, 0, 'checking the password sends nothing');

    const created = await app.inject({ method: 'POST', url: '/api/scheduled', headers: flow.headers(flow.alice), payload: body() });
    assert.equal(created.statusCode, 201, created.body);
    const job = created.json<{ id: string; status: string; summary: unknown }>();
    assert.equal(job.status, 'pending');
    assert.deepEqual(job.summary, { to: ['Bob <bob@example.test>', 'Hidden <hidden@example.test>'], subject: 'Quarterly numbers' });
    assert.doesNotMatch(created.body, /Secret body|Content-Type/);

    const listed = await app.inject({ method: 'GET', url: '/api/scheduled', headers: { cookie: flow.alice.cookie } });
    assert.equal(listed.headers['cache-control'], 'private, no-store');
    assert.doesNotMatch(listed.body, /Secret body|Content-Type|MIME-Version|mailcow-app-password/);
    assert.equal(listed.json<{ jobs: unknown[] }>().jobs.length, 1);

    // Nothing readable is on the volume.
    for (const file of [path.join(flow.directory, 'queue.json'), ...(await readdir(path.join(flow.directory, 'blobs'))).map((name) => path.join(flow.directory, 'blobs', name))]) {
      assert.doesNotMatch((await readFile(file)).toString('latin1'), /Secret body|bob@example|Quarterly|mailcow-app-password|Report\.pdf/, file);
    }

    await flow.scheduler.tick();
    assert.equal(flow.smtp.deliveries.length, 0, 'not due yet');
    flow.clock.now = T0 + HOUR;
    await flow.scheduler.tick();
    await flow.scheduler.tick();

    assert.equal(flow.smtp.deliveries.length, 1);
    const [delivery] = flow.smtp.deliveries;
    assert.equal(delivery?.user, GOOD_USER);
    assert.equal(delivery?.from, 'alice@example.test');
    assert.deepEqual(delivery?.recipients, ['bob@example.test', 'hidden@example.test']);
    assert.match(delivery?.data ?? '', /^Subject: Quarterly numbers/m);
    assert.match(delivery?.data ?? '', /Secret body text/);
    assert.match(delivery?.data ?? '', /filename="?Report\.pdf"?/);
    assert.ok((delivery?.data ?? '').includes(PDF.toString('base64')));
    assert.doesNotMatch(delivery?.data ?? '', /hidden@example|^Bcc:/im);

    assert.equal(flow.imap.appends.length, 1);
    assert.equal(flow.imap.appends[0]?.folder, 'Sent');
    assert.equal(flow.imap.appends[0]?.flags, '\\Seen');
    assert.equal(flow.imap.appends[0]?.raw, delivery?.data + '\r\n');

    const done = (await app.inject({ method: 'GET', url: '/api/scheduled', headers: { cookie: flow.alice.cookie } })).json<{ jobs: { id: string; status: string; copy: string }[] }>();
    assert.deepEqual(done.jobs.map((entry) => [entry.id, entry.status, entry.copy]), [[job.id, 'sent', 'filed']]);
    assert.deepEqual(await readdir(path.join(flow.directory, 'blobs')), [], 'the message is gone');
    assert.equal((await app.inject({ method: 'DELETE', url: `/api/scheduled/${job.id}`, headers: flow.headers(flow.alice) })).statusCode, 204);
  });

  it('keeps the queue through sign-out and sends with no SOGo session at all', async () => {
    const flow = await startFlow();
    const { app } = flow.test;
    await enterPassword(flow);
    assert.equal((await app.inject({ method: 'POST', url: '/api/scheduled', headers: flow.headers(flow.alice), payload: body() })).statusCode, 201);
    assert.equal((await app.inject({ method: 'POST', url: '/api/auth/logout', headers: flow.headers(flow.alice) })).statusCode, 204);
    flow.test.sessions.sweep();
    const seenBefore = flow.test.upstream.seen.length;
    flow.clock.now = T0 + HOUR;
    await flow.scheduler.tick();
    assert.equal(flow.test.upstream.seen.length, seenBefore, 'the scheduler never touched SOGo');
    assert.equal(flow.smtp.deliveries.length, 1);
    const again = await signIn(flow.test);
    assert.equal((await app.inject({ method: 'GET', url: '/api/scheduled', headers: { cookie: again.cookie } })).json<{ jobs: { status: string }[] }>().jobs[0]?.status, 'sent');
  });

  it('survives a restart of the whole app with the same volume and key', async () => {
    const flow = await startFlow({ SCHEDULE_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') });
    await enterPassword(flow);
    await flow.test.app.inject({ method: 'POST', url: '/api/scheduled', headers: flow.headers(flow.alice), payload: body() });
    const store = await ScheduleStore.open({ directory: flow.directory, crypto: new ScheduleCrypto(Buffer.alloc(32, 7)), limits: { maxPendingPerUser: 20, maxPendingTotal: 500, maxMessageBytes: 26_214_400, maxTotalBytes: 524_288_000 }, now: () => flow.clock.now });
    assert.equal(store.pendingFor(GOOD_USER).length, 1);
    assert.equal((await store.readMessage(store.pendingFor(GOOD_USER)[0]?.id ?? ''))?.toString().includes('Secret body text'), true);
  });

  it('files nothing and says so when the server has no IMAP, and can add a hidden copy to the sender instead', async () => {
    const flow = await startFlow({}, { imap: false });
    const { app } = flow.test;
    const entered = await enterPassword(flow);
    assert.deepEqual([entered.json<{ imap: string }>().imap, entered.json<{ imapAvailable: boolean }>().imapAvailable], ['not_configured', false]);
    const setting = await app.inject({ method: 'PUT', url: '/api/scheduled/settings', headers: flow.headers(flow.alice), payload: { copyToSelf: true } });
    assert.equal(setting.statusCode, 200);
    assert.equal(setting.json<{ copyToSelf: boolean }>().copyToSelf, true);
    await app.inject({ method: 'POST', url: '/api/scheduled', headers: flow.headers(flow.alice), payload: body({ attachments: [] }) });
    flow.clock.now = T0 + HOUR;
    await flow.scheduler.tick();
    assert.deepEqual(flow.smtp.deliveries[0]?.recipients, ['bob@example.test', 'hidden@example.test', 'alice@example.test']);
    assert.doesNotMatch(flow.smtp.deliveries[0]?.data ?? '', /^Bcc:|hidden@example/im);
    assert.equal(flow.imap.appends.length, 0);
    const job = (await app.inject({ method: 'GET', url: '/api/scheduled', headers: { cookie: flow.alice.cookie } })).json<{ jobs: { copy: string }[] }>().jobs[0];
    assert.equal(job?.copy, 'skipped');
  });

  it('removing the app password cancels what was queued with it', async () => {
    const flow = await startFlow();
    const { app } = flow.test;
    await enterPassword(flow);
    await app.inject({ method: 'POST', url: '/api/scheduled', headers: flow.headers(flow.alice), payload: body() });
    const removed = await app.inject({ method: 'DELETE', url: '/api/scheduled/credential', headers: flow.headers(flow.alice) });
    assert.deepEqual(removed.json(), { removed: true, cancelled: 1, revocation: 'none' });
    assert.deepEqual(await readdir(path.join(flow.directory, 'blobs')), []);
    const status = (await app.inject({ method: 'GET', url: '/api/scheduled', headers: { cookie: flow.alice.cookie } })).json<{ credential: { configured: boolean }; jobs: { status: string }[] }>();
    assert.equal(status.credential.configured, false);
    assert.equal(status.jobs[0]?.status, 'failed');
    const blocked = await app.inject({ method: 'POST', url: '/api/scheduled', headers: flow.headers(flow.alice), payload: body({}, 'newDraft-2') });
    assert.equal(blocked.statusCode, 409);
    assert.equal(blocked.json<{ error: string }>().error, 'no_credential');
  });

  it('tests a stored app password again and notices when it was revoked', async () => {
    const flow = await startFlow();
    const { app } = flow.test;
    await enterPassword(flow);
    const ok = await app.inject({ method: 'POST', url: '/api/scheduled/credential/test', headers: flow.headers(flow.alice) });
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.json<{ state: string }>().state, 'ok');
    // The user revokes it in mailcow: the fake server stops accepting it.
    flow.smtp.authAttempts.length = 0;
    await flow.smtp.close();
    const down = await app.inject({ method: 'POST', url: '/api/scheduled/credential/test', headers: flow.headers(flow.alice) });
    assert.equal(down.statusCode, 502);
    const none = await app.inject({ method: 'POST', url: '/api/scheduled/credential/test', headers: flow.headers(flow.mallory()) });
    assert.equal(none.statusCode, 409);
  });
});

describe('access control', () => {
  const routes = [
    ['GET', '/api/scheduled'],
    ['POST', '/api/scheduled'],
    ['DELETE', '/api/scheduled/abc'],
    ['POST', '/api/scheduled/credential'],
    ['POST', '/api/scheduled/credential/test'],
    ['DELETE', '/api/scheduled/credential'],
    ['PUT', '/api/scheduled/settings'],
  ] as const;

  it('needs a session and the CSRF token on every route, and refuses cross-site requests', async () => {
    const flow = await startFlow();
    const { app } = flow.test;
    for (const [method, url] of routes) {
      const payload = method === 'GET' || method === 'DELETE' ? {} : { x: 1 };
      assert.equal((await app.inject({ method, url, ...(method === 'POST' || method === 'PUT' ? { payload } : {}) })).statusCode, 401, `${method} ${url} without a session`);
      if (method !== 'GET') {
        assert.equal((await app.inject({ method, url, headers: { cookie: flow.alice.cookie }, ...(method === 'POST' || method === 'PUT' ? { payload } : {}) })).statusCode, 403, `${method} ${url} without CSRF`);
        assert.equal(
          (await app.inject({ method, url, headers: { cookie: flow.alice.cookie, 'x-csrf-token': 'forged' }, ...(method === 'POST' || method === 'PUT' ? { payload } : {}) })).statusCode,
          403,
          `${method} ${url} with a wrong token`,
        );
      }
      assert.equal(
        (await app.inject({ method, url, headers: { ...flow.headers(flow.alice), 'sec-fetch-site': 'cross-site' }, ...(method === 'POST' || method === 'PUT' ? { payload } : {}) })).statusCode,
        403,
        `${method} ${url} cross-site`,
      );
      assert.equal(
        (await app.inject({ method, url, headers: { ...flow.headers(flow.alice), origin: 'https://evil.example' }, ...(method === 'POST' || method === 'PUT' ? { payload } : {}) })).statusCode,
        method === 'GET' ? 200 : 403,
        `${method} ${url} with a foreign origin`,
      );
    }
  });

  it('keeps users apart: no listing, no cancelling, no using their password, no sending as them', async () => {
    const flow = await startFlow();
    const { app } = flow.test;
    await enterPassword(flow);
    const created = await app.inject({ method: 'POST', url: '/api/scheduled', headers: flow.headers(flow.alice), payload: body() });
    const { id } = created.json<{ id: string }>();
    const mallory = flow.mallory();
    assert.deepEqual((await app.inject({ method: 'GET', url: '/api/scheduled', headers: { cookie: mallory.cookie } })).json<{ jobs: unknown[]; credential: { configured: boolean } }>(), {
      jobs: [],
      credential: { configured: false, imapAvailable: true, imap: 'not_configured', copyToSelf: false },
      autoSetup: null,
    });
    assert.equal((await app.inject({ method: 'DELETE', url: `/api/scheduled/${id}`, headers: flow.headers(mallory) })).statusCode, 404);
    assert.equal((await app.inject({ method: 'POST', url: '/api/scheduled', headers: flow.headers(mallory), payload: body({}, 'newDraft-m') })).statusCode, 409, 'no password of her own');
    await enterPassword(flow, mallory);
    const spoof = await app.inject({ method: 'POST', url: '/api/scheduled', headers: flow.headers(mallory), payload: body({ attachments: [] }, 'newDraft-m2') });
    assert.equal(spoof.statusCode, 403, 'cannot send as alice');
    assert.equal(spoof.json<{ error: string }>().error, 'from_not_allowed');
    assert.equal((await app.inject({ method: 'GET', url: '/api/scheduled', headers: { cookie: flow.alice.cookie } })).json<{ jobs: unknown[] }>().jobs.length, 1);
    flow.clock.now = T0 + HOUR;
    await flow.scheduler.tick();
    assert.equal(flow.smtp.deliveries.length, 1);
    assert.equal(flow.smtp.deliveries[0]?.user, GOOD_USER);
  });

  it('is not there at all when scheduled send is off', async () => {
    const test = await startApp();
    cleanups.push(() => test.close());
    const user = await signIn(test);
    for (const [method, url] of routes) {
      const response = await test.app.inject({ method, url, headers: { cookie: user.cookie, 'x-csrf-token': user.csrf }, ...(method === 'POST' || method === 'PUT' ? { payload: {} } : {}) });
      assert.equal(response.statusCode, 404, `${method} ${url}`);
    }
    const session = await test.app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie: user.cookie } });
    assert.equal(session.json<{ scheduledSend: boolean }>().scheduledSend, false);
    assert.equal(test.scheduler, undefined);
  });

  it('tells the browser the feature is on and how far ahead it may schedule', async () => {
    const flow = await startFlow();
    const session = (await flow.test.app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie: flow.alice.cookie } })).json<{ scheduledSend: boolean; scheduleMaxHours: number }>();
    assert.deepEqual([session.scheduledSend, session.scheduleMaxHours], [true, 72]);
  });
});

describe('what a request may do', () => {
  async function ready(): Promise<Flow> {
    const flow = await startFlow();
    await enterPassword(flow);
    return flow;
  }
  const post = (flow: Flow, payload: unknown) => flow.test.app.inject({ method: 'POST', url: '/api/scheduled', headers: flow.headers(flow.alice), payload: payload as object });

  it('rejects unknown fields, bad times and malformed bodies, and queues nothing', async () => {
    const flow = await ready();
    const base = body();
    assert.equal((await post(flow, { ...base, owner: 'someone' })).statusCode, 400);
    assert.equal((await post(flow, { ...base, message: { ...(base['message'] as object), bogus: 1 } })).statusCode, 400);
    assert.equal((await post(flow, { ...base, sendAt: 'tomorrow' })).statusCode, 400);
    assert.equal((await post(flow, { ...base, attachments: ['x'.repeat(300)] })).statusCode, 400);
    assert.equal((await post(flow, { ...base, draft: { ...(base['draft'] as object), segments: ['Mail'] } })).statusCode, 400);
    assert.equal((await post(flow, { ...base, draft: undefined })).statusCode, 400, 'attachments need the saved draft');
    const past = await post(flow, { ...base, sendAt: new Date(T0 - HOUR).toISOString() });
    assert.equal(past.json<{ error: string }>().error, 'invalid_time');
    const far = await post(flow, { ...base, sendAt: new Date(T0 + 100 * HOUR).toISOString() });
    assert.equal(far.json<{ error: string }>().error, 'invalid_time');
    const text = await flow.test.app.inject({ method: 'POST', url: '/api/scheduled', headers: { ...flow.headers(flow.alice), 'content-type': 'application/json' }, payload: '{not json' });
    assert.equal(text.statusCode, 400);
    assert.deepEqual((await flow.test.app.inject({ method: 'GET', url: '/api/scheduled', headers: { cookie: flow.alice.cookie } })).json<{ jobs: unknown[] }>().jobs, []);
  });

  it('refuses header injection in any field with a plain message', async () => {
    const flow = await ready();
    const message = body()['message'] as Record<string, unknown>;
    const attacks: [string, Record<string, unknown>][] = [
      ['recipient', { to: ['bob@example.test\r\nBcc: eve@example.test'] }],
      ['display name', { to: ['Bob\r\nBcc: eve@example.test <bob@example.test>'] }],
      ['subject', { subject: 'Hello\r\nBcc: eve@example.test' }],
      ['from', { from: 'Alice <alice@example.test>\r\nBcc: eve@example.test' }],
      ['reply to', { replyTo: 'eve@example.test\nBcc: eve@example.test' }],
    ];
    for (const [name, change] of attacks) {
      const response = await post(flow, body({ message: { ...message, ...change }, attachments: [] }, `newDraft-${name.replace(' ', '')}`));
      assert.equal(response.statusCode, 400, name);
      assert.equal(response.json<{ error: string }>().error, 'invalid_request', name);
    }
    assert.equal(flow.smtp.deliveries.length, 0);
  });

  it('refuses a draft it cannot read attachments from, instead of dropping them', async () => {
    const flow = await ready();
    const response = await post(flow, body({ attachments: ['Report.pdf', 'Missing.pdf'] }));
    assert.equal(response.statusCode, 409);
    assert.equal(response.json<{ error: string }>().error, 'attachment_unavailable');
  });

  it('ends the session when SOGo no longer accepts it at scheduling time', async () => {
    const flow = await ready();
    flow.state.sogoStatus = 401;
    const response = await post(flow, body());
    assert.equal(response.statusCode, 401);
    assert.equal(response.json<{ error: string }>().error, 'session_expired');
    assert.equal((await flow.test.app.inject({ method: 'GET', url: '/api/scheduled', headers: { cookie: flow.alice.cookie } })).statusCode, 401);
    flow.state.sogoStatus = 500;
    const other = await signIn(flow.test);
    const unavailable = await flow.test.app.inject({ method: 'POST', url: '/api/scheduled', headers: flow.headers(other), payload: body() });
    assert.equal(unavailable.statusCode, 502);
  });

  it('limits the size of a request body and of a message', async () => {
    const flow = await startFlow({ SCHEDULE_MAX_MESSAGE_MB: '1', SCHEDULE_MAX_TOTAL_MB: '4' });
    await enterPassword(flow);
    const message = body()['message'] as Record<string, unknown>;
    const huge = await post(flow, body({ message: { ...message, text: 'x'.repeat(2 * 1024 * 1024) }, attachments: [] }));
    assert.equal(huge.statusCode, 413);
    const big = await post(flow, body({ message: { ...message, text: `<p>${'x'.repeat(1_100_000)}</p>` }, attachments: [] }));
    assert.equal(big.statusCode, 413);
    assert.equal(big.json<{ error: string }>().error, 'too_large');
  });

  it('limits how many messages one user can hold', async () => {
    const flow = await startFlow({ SCHEDULE_MAX_PENDING_PER_USER: '2' });
    await enterPassword(flow);
    for (const uid of [101, 102]) assert.equal((await post(flow, body({ attachments: [], draft: draftOf(uid) }))).statusCode, 201);
    const third = await post(flow, body({ attachments: [], draft: draftOf(103) }));
    assert.equal(third.statusCode, 429);
    assert.equal(third.json<{ error: string }>().error, 'schedule_limit');
  });

  it('rate limits creation and the app password routes', async () => {
    const flow = await ready();
    const results: number[] = [];
    for (let index = 0; index < 35; index += 1) results.push((await post(flow, { ...body(), sendAt: 'bad' })).statusCode);
    assert.ok(results.includes(429));
    const attempts: number[] = [];
    for (let index = 0; index < 12; index += 1) attempts.push((await flow.test.app.inject({ method: 'POST', url: '/api/scheduled/credential/test', headers: flow.headers(flow.alice) })).statusCode);
    assert.deepEqual(attempts, [...Array.from({ length: 10 }, () => 200), 429, 429]);
  });

  it('counts wrong app passwords against the sign-in protection, so the mail server\'s ban is never triggered by this app', async () => {
    const flow = await startFlow({ LOGIN_MAX_FAILURES_PER_USER: '3', LOGIN_MAX_FAILURES_PER_IP: '50', LOGIN_MAX_FAILURES_GLOBAL: '50' });
    const codes: number[] = [];
    for (let index = 0; index < 5; index += 1) codes.push((await enterPassword(flow, flow.alice, `wrong-${index}`)).statusCode);
    assert.deepEqual(codes, [400, 400, 400, 429, 429]);
    assert.equal(flow.smtp.authAttempts.length, 3, 'the mail server only saw three attempts');
    const blocked = await enterPassword(flow);
    assert.equal(blocked.statusCode, 429);
    assert.ok(Number(blocked.headers['retry-after']) > 0);
  });

  it('keeps the throttle slot when only the IMAP login is refused, so saving and testing cannot hammer mailcow', async () => {
    const flow = await startFlow({ LOGIN_MAX_FAILURES_PER_USER: '2', LOGIN_MAX_FAILURES_PER_IP: '50', LOGIN_MAX_FAILURES_GLOBAL: '50' }, { imapKnowsUsers: false });
    const first = await enterPassword(flow);
    assert.equal(first.statusCode, 200);
    assert.equal(first.json<{ imap: string }>().imap, 'rejected');
    const test = () => flow.test.app.inject({ method: 'POST', url: '/api/scheduled/credential/test', headers: flow.headers(flow.alice) });
    assert.equal((await test()).statusCode, 200);
    assert.equal((await test()).statusCode, 429, 'two refused IMAP logins used up the allowance');
    assert.equal((await enterPassword(flow)).statusCode, 429);
    assert.equal(flow.imap.authAttempts.length, 2, 'the mail server saw only two IMAP logins');
  });

  it('rejects an empty or oversized app password and unknown fields', async () => {
    const flow = await startFlow();
    const send = (payload: unknown) => flow.test.app.inject({ method: 'POST', url: '/api/scheduled/credential', headers: flow.headers(flow.alice), payload: payload as object });
    assert.equal((await send({ password: '' })).statusCode, 400);
    assert.equal((await send({ password: 'x'.repeat(2000) })).statusCode, 400);
    assert.equal((await send({ password: 'x', extra: 1 })).statusCode, 400);
    assert.equal((await send({})).statusCode, 400);
    assert.equal(flow.smtp.authAttempts.length, 0, 'nothing reached the mail server');
    const setting = (payload: unknown) => flow.test.app.inject({ method: 'PUT', url: '/api/scheduled/settings', headers: flow.headers(flow.alice), payload: payload as object });
    assert.equal((await setting({ copyToSelf: 'yes' })).statusCode, 400);
    assert.equal((await setting({ copyToSelf: true })).statusCode, 409, 'no password yet');
  });
});
