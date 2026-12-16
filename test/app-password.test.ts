import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it, mock } from 'node:test';
import { startFakeImap, startFakeSmtp, type FakeImap, type FakeSmtp } from '../dev/fake-mail.ts';
import { startFakeMailcow, type FakeMailcow } from '../dev/fake-mailcow.ts';
import { AppPasswords, requesterOf } from '../server/app-password.ts';
import { AUTO_SETUP_BACKOFF_MS, AutoSetup } from '../server/auto-setup.ts';
import { csrfToken } from '../server/csrf.ts';
import { APP_NAME_PREFIX, MailcowApi } from '../server/mailcow-api.ts';
import { ScheduleCrypto } from '../server/schedule-crypto.ts';
import { ImapFlowFiler } from '../server/schedule-imap.ts';
import { NodemailerTransport } from '../server/schedule-smtp.ts';
import { ScheduleStore } from '../server/schedule-store.ts';
import { Scheduler } from '../server/scheduler.ts';
import type { LoginThrottle } from '../server/throttle.ts';
import { GOOD_PASSWORD, GOOD_USER, NAMELESS_USER, SECRET, signIn, startApp, TOTP_CODE, TOTP_USER, type TestApp } from './helpers.ts';

const KEY = 'TESTKY-ABCDEF-123456-ZYXWVU-987654';
const MALLORY = 'mallory@example.test';
const LOOSE_LIMITS = { LOGIN_MAX_FAILURES_PER_IP: '50', LOGIN_MAX_FAILURES_PER_USER: '50', LOGIN_MAX_FAILURES_GLOBAL: '60' };

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

interface CredentialBody {
  configured: boolean;
  state: string;
  imap: string;
  source: string;
  appName: string;
}

interface AutomaticBody {
  enabled: boolean;
  state: string;
  reason?: string;
  retryAfterSeconds?: number;
  justCreated?: boolean;
}

interface AutoBody {
  state: string;
  retryAfterSeconds: number;
  appName: string;
  imap: boolean;
  pendingRemovals: number;
  automatic?: AutomaticBody;
}

/** What the routes answer, as far as these tests read it. Fields a route does not send are simply not read. */
interface Body {
  error: string;
  message: string;
  status: string;
  revocation: string;
  pendingRemovals: number;
  credential: CredentialBody;
  autoSetup: AutoBody;
  enabled: boolean;
}

interface User {
  readonly cookie: string;
  readonly csrf: string;
}

interface Flow {
  readonly test: TestApp;
  readonly mailcow: FakeMailcow;
  readonly smtp: FakeSmtp;
  readonly imap: FakeImap;
  readonly store: ScheduleStore;
  readonly directory: string;
  readonly alice: User;
  readonly logs: string[];
  readonly appPasswords: AppPasswords | undefined;
  /** The setup that runs after sign-in; only in a flow started with `auto`. */
  readonly auto: AutoSetup | undefined;
  readonly throttle: LoginThrottle | undefined;
  /** Signs in through the route, as a new device would. The answer is kept for the secrecy checks. */
  signInAgain(username?: string): Promise<{ status: number; body: string }>;
  /** What the Settings card would be told about automatic setup (reading it hands out the one-time notice). */
  automatic(user?: User): Promise<AutomaticBody | undefined>;
  /** Waits until the background task is not running any more and returns what the browser is told next. */
  settled(user?: User): Promise<AutomaticBody | undefined>;
  /** Every answer the app gave to the browser (status, headers, body), for the secrecy checks. */
  readonly answers: string[];
  call(user: User | undefined, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown): Promise<{ status: number; body: Body }>;
  setup(payload?: Record<string, unknown>, user?: User): Promise<{ status: number; body: Body }>;
  user(name: string): User;
  /** Every app password this flow made in mailcow, taken from the requests mailcow saw. */
  createdPasswords(): string[];
  assertNoSecrets(): void;
}

async function startFlow(options: { api?: boolean; imap?: boolean; env?: Record<string, string>; auto?: { now?: () => number }; apiTimeoutMs?: number } = {}): Promise<Flow> {
  const withApi = options.api !== false;
  const mailcow = await startFakeMailcow({ apiKey: KEY, mailboxes: [GOOD_USER, TOTP_USER, MALLORY, NAMELESS_USER] });
  const smtp = await startFakeSmtp({ authenticate: (user, password) => mailcow.accepts('smtp', user, password) });
  const imap = await startFakeImap({ authenticate: (user, password) => mailcow.accepts('imap', user, password), folders: ['INBOX', 'Sent'] });
  const directory = path.join(await mkdtemp(path.join(os.tmpdir(), 'app-password-')), 'queue');
  const logs: string[] = [];
  const answers: string[] = [];
  let built: { store: ScheduleStore; scheduler: Scheduler } | undefined;
  let appPasswords: AppPasswords | undefined;
  let auto: AutoSetup | undefined;
  let throttle: LoginThrottle | undefined;
  const log = {
    info: (fields: object, message: string) => logs.push(`${message} ${JSON.stringify(fields)}`),
    warn: (fields: object, message: string) => logs.push(`${message} ${JSON.stringify(fields)}`),
  };
  const test = await startApp(
    {
      SCHEDULED_SEND_ENABLED: 'true',
      SCHEDULE_STORE_PATH: directory,
      SMTP_HOST: '127.0.0.1',
      ...(options.imap === false ? {} : { IMAP_HOST: '127.0.0.1' }),
      ...LOOSE_LIMITS,
      ...options.env,
    },
    {
      scheduler: async (sogo, config, throttle) => {
        assert.ok(config.scheduledSend.enabled);
        const store = await ScheduleStore.open({
          directory,
          crypto: ScheduleCrypto.fromEnvironment({ encryptionKey: undefined, sessionSecret: SECRET }),
          limits: { ...config.scheduledSend.limits, maxPendingTotal: 500 },
        });
        const scheduler = new Scheduler({
          store,
          mail: new NodemailerTransport({ host: '127.0.0.1', port: smtp.port, security: 'none', rejectUnauthorized: true, connectTimeoutMs: 2000, idleTimeoutMs: 2000 }),
          ...(options.imap === false ? {} : { filer: new ImapFlowFiler({ host: '127.0.0.1', port: imap.port, security: 'none', rejectUnauthorized: true, connectTimeoutMs: 2000, idleTimeoutMs: 2000 }) }),
          sogo,
          throttle,
          limits: { maxHorizonMs: config.scheduledSend.maxMs, maxMessageBytes: config.scheduledSend.limits.maxMessageBytes },
        });
        built = { store, scheduler };
        return scheduler;
      },
      appPasswords: (audit, sharedThrottle) => {
        if (!withApi || !built) return undefined;
        appPasswords = new AppPasswords({
          api: new MailcowApi({ origin: mailcow.url, apiKey: KEY, timeoutMs: options.apiTimeoutMs ?? 2000 }),
          store: built.store,
          scheduler: built.scheduler,
          throttle: sharedThrottle,
          audit,
          log,
        });
        return appPasswords;
      },
      autoSetup: (passwords, sharedThrottle) => {
        throttle = sharedThrottle;
        if (!options.auto || !passwords || !built) return undefined;
        auto = new AutoSetup({ passwords, store: built.store, throttle: sharedThrottle, log, ...(options.auto.now ? { now: options.auto.now } : {}) });
        return auto;
      },
      // With automatic setup the fastify log lines are kept too, so the secrecy checks cover them.
      ...(options.auto ? { logger: { level: 'trace', stream: { write: (line: string) => void logs.push(line) } } } : {}),
    },
  );
  assert.ok(built);
  const { store } = built;
  cleanups.push(async () => {
    await test.close();
    await smtp.close();
    await imap.close();
    await mailcow.close();
    await rm(path.dirname(directory), { recursive: true, force: true });
  });

  const call: Flow['call'] = async (user, method, url, payload) => {
    const response = await test.app.inject({
      method,
      url,
      ...(user ? { headers: { cookie: user.cookie, ...(method === 'GET' ? {} : { 'x-csrf-token': user.csrf }) } } : {}),
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });
    answers.push(`${response.statusCode} ${JSON.stringify(response.headers)} ${response.body}`);
    return { status: response.statusCode, body: (response.body === '' ? {} : JSON.parse(response.body)) as Body };
  };
  const makeUser = (name: string): User => {
    const session = test.sessions.create({ username: name, displayName: 'Other', cookies: new Map() });
    return { cookie: `wm_sid=${session.id}`, csrf: csrfToken(SECRET, session.id) };
  };
  // A flow with automatic setup starts with a session made directly, so that the first sign-in is one the test makes itself.
  const alice = options.auto ? makeUser(GOOD_USER) : await signIn(test);
  const createdPasswords = (): string[] =>
    mailcow.requests.filter((request) => request.path === '/api/v1/add/app-passwd').map((request) => (JSON.parse(request.body) as { app_passwd: string }).app_passwd);
  return {
    test,
    mailcow,
    smtp,
    imap,
    store,
    directory,
    alice,
    logs,
    appPasswords,
    auto,
    throttle,
    signInAgain: async (username = GOOD_USER) => {
      const response = await test.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: GOOD_PASSWORD } });
      answers.push(`${response.statusCode} ${JSON.stringify(response.headers)} ${response.body}`);
      return { status: response.statusCode, body: response.body };
    },
    automatic: async (user = alice) => (await call(user, 'GET', '/api/scheduled')).body.autoSetup.automatic,
    settled: async (user = alice) => {
      await auto?.idle();
      return call(user, 'GET', '/api/scheduled').then((result) => result.body.autoSetup.automatic);
    },
    answers,
    call,
    setup: (payload = { password: GOOD_PASSWORD }, user = alice) => call(user, 'POST', '/api/scheduled/app-password', payload),
    user: makeUser,
    createdPasswords,
    assertNoSecrets: () => {
      const everything = [...answers, ...logs];
      for (const secret of [KEY, ...createdPasswords()]) {
        assert.ok(secret.length > 20);
        for (const text of everything) assert.ok(!text.includes(secret), 'a secret appeared in an answer or a log line');
      }
      for (const text of everything) assert.ok(!text.includes(GOOD_PASSWORD), 'the mailbox password appeared in an answer or a log line');
    },
  };
}

const writes = (flow: Flow): number => flow.mailcow.requests.filter((request) => request.method === 'POST').length;
const mailcowTouched = (flow: Flow): number => flow.mailcow.requests.length;

describe('automatic app password setup', () => {
  it('creates a limited app password in mailcow, checks it with SMTP and IMAP, stores it, and never sends it to the browser', async () => {
    const flow = await startFlow();
    const result = await flow.setup();
    assert.equal(result.status, 200);
    assert.equal(result.body.status, 'ready');
    assert.equal(result.body.revocation, 'none');
    assert.deepEqual(
      { configured: result.body.credential.configured, state: result.body.credential.state, imap: result.body.credential.imap, source: result.body.credential.source },
      { configured: true, state: 'ok', imap: 'ok', source: 'app' },
    );

    const [row, ...rest] = flow.mailcow.passwords();
    assert.equal(rest.length, 0);
    assert.equal(row?.mailbox, GOOD_USER);
    assert.ok(row?.name.startsWith(`${APP_NAME_PREFIX} `));
    assert.match(row?.name.slice(APP_NAME_PREFIX.length + 1) ?? '', /^[0-9a-f]{6}$/);
    assert.deepEqual([...(row?.protocols ?? [])].sort(), ['imap_access', 'smtp_access']);
    assert.equal(row?.active, true);

    // The stored password is the one mailcow got, and the mail servers took it.
    assert.equal(flow.store.readPassword(GOOD_USER), row?.plain);
    assert.equal(flow.store.credential(GOOD_USER)?.managed?.name, row?.name);
    assert.equal(flow.store.credential(GOOD_USER)?.managed?.id, row?.id);
    assert.deepEqual(flow.smtp.authAttempts, [`${GOOD_USER}:accepted`]);
    assert.deepEqual(flow.imap.authAttempts, [`${GOOD_USER}:accepted`]);
    assert.equal(flow.smtp.deliveries.length, 0, 'checking the password sends nothing');
    assert.equal(row?.plain.length, 48);

    // Every request mailcow saw named the signed-in mailbox only, with the key and the fixed agent.
    for (const request of flow.mailcow.requests) {
      assert.equal(request.apiKey, KEY);
      assert.equal(request.userAgent, 'AstralMail-mailcow-api/1');
      if (request.method === 'POST') assert.equal((JSON.parse(request.body) as { username?: string }).username ?? GOOD_USER, GOOD_USER);
      else assert.ok(request.path === '/api/v1/get/status/version' || request.path.endsWith(`/${GOOD_USER}`), request.path);
    }
    assert.ok(flow.store.readPassword(GOOD_USER) !== undefined);
    assert.equal(flow.test.audit.actions(GOOD_USER)[0]?.kind, 'app_password_created');
    flow.assertNoSecrets();
  });

  it('shows the credential status and the automatic setup state, and nothing secret, on every route', async () => {
    const flow = await startFlow();
    await flow.setup();
    const listed = await flow.call(flow.alice, 'GET', '/api/scheduled');
    assert.deepEqual(Object.keys(listed.body.autoSetup).sort(), ['appName', 'imap', 'pendingRemovals', 'retryAfterSeconds', 'state']);
    assert.equal(listed.body.autoSetup.state, 'ok');
    assert.equal(listed.body.autoSetup.appName, APP_NAME_PREFIX);
    assert.equal(listed.body.autoSetup.imap, true);
    assert.equal(listed.body.credential.appName.startsWith(APP_NAME_PREFIX), true);

    assert.equal((await flow.call(flow.alice, 'POST', '/api/scheduled/credential/test')).status, 200);
    assert.equal((await flow.call(flow.alice, 'PUT', '/api/scheduled/settings', { copyToSelf: true })).status, 200);
    assert.equal((await flow.call(flow.alice, 'POST', '/api/scheduled/app-password/retry')).status, 200);
    assert.equal((await flow.call(flow.alice, 'GET', '/api/security/signins')).status, 200);
    assert.equal((await flow.call(flow.alice, 'GET', '/api/security/sessions')).status, 200);
    assert.equal((await flow.call(flow.alice, 'GET', '/api/auth/session')).status, 200);
    assert.equal((await flow.call(flow.alice, 'GET', '/api/reminders')).status < 500, true);
    assert.equal((await flow.call(flow.alice, 'POST', '/api/scheduled/app-password', { password: 'wrong' })).status, 401);
    assert.equal((await flow.call(flow.alice, 'DELETE', '/api/scheduled/credential')).status, 200);
    assert.ok(flow.answers.length >= 9);
    flow.assertNoSecrets();
    // The raw password is also nowhere on the volume in readable form.
    for (const secret of flow.createdPasswords()) assert.ok(!(await readFile(path.join(flow.directory, 'queue.json'), 'utf8')).includes(secret));
  });

  it('needs a session and the CSRF token', async () => {
    const flow = await startFlow();
    assert.equal((await flow.call(undefined, 'POST', '/api/scheduled/app-password', { password: GOOD_PASSWORD })).status, 401);
    const noToken = await flow.test.app.inject({ method: 'POST', url: '/api/scheduled/app-password', headers: { cookie: flow.alice.cookie }, payload: { password: GOOD_PASSWORD } });
    assert.equal(noToken.statusCode, 403);
    const crossSite = await flow.test.app.inject({
      method: 'POST',
      url: '/api/scheduled/app-password',
      headers: { cookie: flow.alice.cookie, 'x-csrf-token': flow.alice.csrf, 'sec-fetch-site': 'cross-site' },
      payload: { password: GOOD_PASSWORD },
    });
    assert.equal(crossSite.statusCode, 403);
    assert.equal(mailcowTouched(flow), 0);
  });

  it('asks for the mailbox password again: a wrong one is refused, counted by the sign-in throttle, and mailcow is never asked', async () => {
    const flow = await startFlow({ env: { LOGIN_MAX_FAILURES_PER_IP: '3', LOGIN_MAX_FAILURES_PER_USER: '3', LOGIN_MAX_FAILURES_GLOBAL: '10' } });
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const wrong = await flow.setup({ password: 'not the password' });
      assert.equal(wrong.status, 401);
      assert.equal(wrong.body.error, 'invalid_credentials');
    }
    const blocked = await flow.setup({ password: GOOD_PASSWORD });
    assert.equal(blocked.status, 429, 'even the right password is refused once the budget is spent');
    assert.equal(blocked.body.error, 'too_many_attempts');
    assert.equal(mailcowTouched(flow), 0);
    assert.equal(flow.mailcow.passwords().length, 0);
    assert.equal(flow.store.credential(GOOD_USER), undefined);
  });

  it('refuses a body without the password, and a body that tries to name a mailbox, before anything happens', async () => {
    const flow = await startFlow();
    for (const payload of [{}, { password: '' }, { password: GOOD_PASSWORD, username: MALLORY }, { password: GOOD_PASSWORD, mailbox: MALLORY }, { password: GOOD_PASSWORD, app_name: 'x' }, { password: GOOD_PASSWORD, protocols: ['dav_access'] }]) {
      assert.equal((await flow.setup(payload)).status, 400, JSON.stringify(payload));
    }
    assert.equal(mailcowTouched(flow), 0);
  });

  it('only ever acts on the signed-in mailbox: two users each get their own, and removing one leaves the other', async () => {
    const flow = await startFlow();
    const mallory = flow.user(MALLORY);
    // Mallory's mailbox is not one SOGo accepts the shared test password for, so give her a direct setup through the service.
    const foreign = flow.mailcow.seed({ name: `${APP_NAME_PREFIX} aaaaaa`, mailbox: MALLORY });
    const other = flow.mailcow.seed({ name: 'Thunderbird', mailbox: GOOD_USER });
    assert.equal((await flow.setup()).status, 200);
    assert.equal((await flow.call(flow.alice, 'DELETE', '/api/scheduled/credential')).status, 200);
    const left = flow.mailcow.passwords().map((row) => row.id);
    assert.deepEqual(left.sort(), [foreign.id, other.id].sort(), "Mallory's app password and Alice's own Thunderbird one are untouched");
    assert.equal(mallory.cookie.startsWith('wm_sid='), true);
    for (const request of flow.mailcow.requests.filter((entry) => entry.path.includes('/delete/'))) {
      assert.ok(!request.body.includes(String(foreign.id)) && !request.body.includes(String(other.id)));
    }
    flow.assertNoSecrets();
  });

  it('grants SMTP only when the server has no IMAP', async () => {
    const flow = await startFlow({ imap: false });
    assert.equal((await flow.setup()).status, 200);
    assert.deepEqual(flow.mailcow.passwords()[0]?.protocols, ['smtp_access']);
    const listed = await flow.call(flow.alice, 'GET', '/api/scheduled');
    assert.equal(listed.body.autoSetup.imap, false);
    assert.equal(listed.body.credential.imap, 'not_configured');
  });

  it('asks for the verification code when the account uses one, and does not call mailcow before it is right', async () => {
    const flow = await startFlow();
    const totp = flow.user(TOTP_USER);
    const first = await flow.setup({ password: GOOD_PASSWORD }, totp);
    assert.equal(first.status, 200);
    assert.deepEqual(first.body, { status: 'totp_required' });
    assert.equal(mailcowTouched(flow), 0);
    const wrong = await flow.setup({ password: GOOD_PASSWORD, verificationCode: '000000' }, totp);
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.error, 'invalid_totp');
    assert.equal(mailcowTouched(flow), 0);
    const done = await flow.setup({ password: GOOD_PASSWORD, verificationCode: TOTP_CODE }, totp);
    assert.equal(done.status, 200);
    assert.equal(done.body.status, 'ready');
    assert.equal(flow.mailcow.passwords()[0]?.mailbox, TOTP_USER);
  });

  it('rotates: the new app password works, the old one is deleted in mailcow, and the log says so', async () => {
    const flow = await startFlow();
    await flow.setup();
    const [first] = flow.mailcow.passwords();
    const rotated = await flow.setup();
    assert.equal(rotated.status, 200);
    assert.equal(rotated.body.revocation, 'done');
    const rows = flow.mailcow.passwords();
    assert.equal(rows.length, 1);
    assert.notEqual(rows[0]?.id, first?.id);
    assert.notEqual(rows[0]?.plain, first?.plain);
    assert.equal(flow.store.readPassword(GOOD_USER), rows[0]?.plain);
    assert.equal(flow.store.credential(GOOD_USER)?.managed?.name, rows[0]?.name);
    assert.equal(flow.store.pendingRevocations(GOOD_USER).length, 0);
    assert.equal(flow.mailcow.accepts('smtp', GOOD_USER, first?.plain ?? ''), false, 'the old password no longer works');
    assert.deepEqual(flow.test.audit.actions(GOOD_USER).map((action) => action.kind), ['app_password_removed', 'app_password_rotated', 'app_password_created']);
    flow.assertNoSecrets();
  });

  it('replaces a pasted app password, which stays in mailcow because the person made it', async () => {
    const flow = await startFlow();
    const pasted = flow.mailcow.seed({ name: 'Webmail scheduled send', mailbox: GOOD_USER, plain: 'pasted-password-123' });
    assert.equal((await flow.call(flow.alice, 'POST', '/api/scheduled/credential', { password: 'pasted-password-123' })).status, 200);
    assert.equal((await flow.call(flow.alice, 'GET', '/api/scheduled')).body.credential.source, 'manual');
    assert.equal((await flow.setup()).status, 200);
    assert.ok(flow.mailcow.passwords().some((row) => row.id === pasted.id));
    assert.equal(flow.test.audit.actions(GOOD_USER)[0]?.kind, 'app_password_created', 'replacing a pasted one is a creation, not a rotation');
  });

  it('removes both the stored credential and the app password in mailcow', async () => {
    const flow = await startFlow();
    await flow.setup();
    const removed = await flow.call(flow.alice, 'DELETE', '/api/scheduled/credential');
    assert.deepEqual(removed.body, { removed: true, cancelled: 0, revocation: 'done' });
    assert.equal(flow.mailcow.passwords().length, 0);
    assert.equal(flow.store.credential(GOOD_USER), undefined);
    assert.equal(flow.store.pendingRevocations(GOOD_USER).length, 0);
    assert.equal(flow.test.audit.actions(GOOD_USER)[0]?.kind, 'app_password_removed');
  });

  it('keeps a retry-able pending delete when mailcow cannot delete, survives a restart, and finishes on retry', async () => {
    const flow = await startFlow();
    await flow.setup();
    flow.mailcow.behavior.failDelete = true;
    const removed = await flow.call(flow.alice, 'DELETE', '/api/scheduled/credential');
    assert.equal(removed.status, 200);
    assert.equal(removed.body.revocation, 'pending');
    assert.equal(flow.store.credential(GOOD_USER), undefined, 'forgotten here at once');
    assert.equal(flow.mailcow.passwords().length, 1, 'still in mailcow');

    const listed = await flow.call(flow.alice, 'GET', '/api/scheduled');
    assert.equal(listed.body.credential.configured, false);
    assert.equal(listed.body.autoSetup.pendingRemovals, 1);
    assert.deepEqual(flow.test.audit.actions(GOOD_USER).map((action) => action.kind), ['app_password_removal_pending', 'app_password_created']);

    // A restart reads the same note from the volume.
    const reopened = await ScheduleStore.open({
      directory: flow.directory,
      crypto: ScheduleCrypto.fromEnvironment({ encryptionKey: undefined, sessionSecret: SECRET }),
      limits: { maxPendingPerUser: 20, maxPendingTotal: 500, maxMessageBytes: 1_000_000, maxTotalBytes: 10_000_000 },
    });
    assert.equal(reopened.pendingRevocations(GOOD_USER).length, 1);
    assert.equal(reopened.pendingRevocations(GOOD_USER)[0]?.name, flow.mailcow.passwords()[0]?.name);

    const stillFailing = await flow.call(flow.alice, 'POST', '/api/scheduled/app-password/retry');
    assert.equal(stillFailing.body.pendingRemovals, 1);
    assert.equal(flow.test.audit.actions(GOOD_USER).filter((action) => action.kind === 'app_password_removal_pending').length, 1, 'the pending notice is logged once');

    flow.mailcow.behavior.failDelete = false;
    const retried = await flow.call(flow.alice, 'POST', '/api/scheduled/app-password/retry');
    assert.equal(retried.body.pendingRemovals, 0);
    assert.equal(retried.body.autoSetup.pendingRemovals, 0);
    assert.equal(flow.mailcow.passwords().length, 0);
    assert.deepEqual(flow.test.audit.actions(GOOD_USER).map((action) => action.kind), ['app_password_removed', 'app_password_removal_pending', 'app_password_created']);
  });

  it('forgets a waiting deletion only when mailcow no longer lists the password, and never deletes what it did not create', async () => {
    const flow = await startFlow();
    const mallory = flow.mailcow.seed({ name: `${APP_NAME_PREFIX} bbbbbb`, mailbox: MALLORY });
    const thunderbird = flow.mailcow.seed({ name: 'Thunderbird', mailbox: GOOD_USER });
    // A note that points at another mailbox's password, and one that points at a password without the prefix.
    assert.equal(await flow.store.addPendingRevocation(GOOD_USER, { name: mallory.name, id: mallory.id }), true);
    assert.equal(await flow.store.addPendingRevocation(GOOD_USER, { name: thunderbird.name, id: thunderbird.id }), true);
    assert.equal((await flow.call(flow.alice, 'POST', '/api/scheduled/app-password/retry')).status, 200);
    assert.equal(flow.mailcow.requests.filter((request) => request.path.includes('/delete/')).length, 0);
    assert.deepEqual(flow.mailcow.passwords().map((row) => row.id).sort(), [mallory.id, thunderbird.id].sort());
  });

  it('never deletes the stored, working app password because of a leftover note', async () => {
    const flow = await startFlow();
    await flow.setup();
    const managed = flow.store.credential(GOOD_USER)?.managed;
    assert.ok(managed);
    await flow.store.addPendingRevocation(GOOD_USER, managed);
    await flow.call(flow.alice, 'POST', '/api/scheduled/app-password/retry');
    assert.equal(flow.mailcow.passwords().length, 1);
    assert.equal(flow.store.pendingRevocations(GOOD_USER).length, 0);
  });

  it('removes the app password again when the mail server does not accept it, and stores nothing', async () => {
    const flow = await startFlow();
    flow.mailcow.behavior.mailServersIgnoreNew = true;
    const result = await flow.setup();
    assert.equal(result.status, 502);
    assert.equal(result.body.error, 'verification_failed');
    assert.equal(flow.mailcow.passwords().length, 0, 'rolled back');
    assert.equal(flow.store.credential(GOOD_USER), undefined);
    assert.equal(flow.store.pendingRevocations(GOOD_USER).length, 0);
    assert.deepEqual(flow.test.audit.actions(GOOD_USER), [], 'a setup that did not happen is not logged as one');
    flow.assertNoSecrets();
  });

  it('keeps the note when that rollback cannot delete either', async () => {
    const flow = await startFlow();
    flow.mailcow.behavior.mailServersIgnoreNew = true;
    flow.mailcow.behavior.failDelete = true;
    assert.equal((await flow.setup()).status, 502);
    assert.equal(flow.mailcow.passwords().length, 1);
    assert.equal(flow.store.pendingRevocations(GOOD_USER).length, 1);
    flow.mailcow.behavior.failDelete = false;
    flow.mailcow.behavior.mailServersIgnoreNew = false;
    assert.equal((await flow.call(flow.alice, 'POST', '/api/scheduled/app-password/retry')).body.pendingRemovals, 0);
    assert.equal(flow.mailcow.passwords().length, 0);
  });

  it('does not lose track of a password mailcow created but never confirmed', async () => {
    const flow = await startFlow();
    flow.mailcow.behavior.dropAddAnswer = true;
    flow.mailcow.behavior.failDelete = true;
    const result = await flow.setup();
    assert.equal(result.status, 502);
    assert.equal(result.body.error, 'mailcow_unavailable');
    assert.equal(flow.mailcow.passwords().length, 1, 'mailcow kept it');
    assert.equal(flow.store.credential(GOOD_USER), undefined, 'but it is not stored as a credential');
    assert.equal(flow.store.pendingRevocations(GOOD_USER).length, 1, 'and it is remembered');
    flow.mailcow.behavior.dropAddAnswer = false;
    flow.mailcow.behavior.failDelete = false;
    assert.equal((await flow.call(flow.alice, 'POST', '/api/scheduled/app-password/retry')).body.pendingRemovals, 0);
    assert.equal(flow.mailcow.passwords().length, 0);
  });

  it('fails closed with a clear message when mailcow refuses the key, and stops asking for a while', async () => {
    const flow = await startFlow();
    flow.mailcow.behavior.denyAddress = true;
    const refused = await flow.setup();
    assert.equal(refused.status, 503);
    assert.equal(refused.body.error, 'mailcow_key_refused');
    assert.match(refused.body.message, /administrator/);
    assert.match(refused.body.message, /by hand/);
    assert.ok(!JSON.stringify(refused.body).includes(KEY) && !JSON.stringify(refused.body).includes('127.0.0.1'));
    assert.equal(flow.store.credential(GOOD_USER), undefined);
    assert.equal(flow.store.pendingRevocations(GOOD_USER).length, 0, 'nothing was created, so nothing waits');

    const listed = await flow.call(flow.alice, 'GET', '/api/scheduled');
    assert.equal(listed.body.autoSetup.state, 'unauthorized');
    assert.ok(listed.body.autoSetup.retryAfterSeconds > 0);
    const requestsBefore = mailcowTouched(flow);
    const again = await flow.setup();
    assert.equal(again.status, 503);
    assert.ok(again.body.error === 'mailcow_key_refused');
    assert.equal(mailcowTouched(flow), requestsBefore, 'paused: mailcow is not asked again');
    flow.assertNoSecrets();
  });

  it('says plainly when the key is read-only', async () => {
    const flow = await startFlow();
    flow.mailcow.behavior.readOnly = true;
    const refused = await flow.setup();
    assert.equal(refused.status, 503);
    assert.equal(refused.body.error, 'mailcow_key_read_only');
    assert.equal(flow.mailcow.passwords().length, 0);
    assert.equal((await flow.call(flow.alice, 'GET', '/api/scheduled')).body.autoSetup.state, 'forbidden');
  });

  it('reports a refusal by mailcow (its password rules, say) without creating anything', async () => {
    const flow = await startFlow();
    flow.mailcow.behavior.minLength = 200;
    const refused = await flow.setup();
    assert.equal(refused.status, 502);
    assert.equal(refused.body.error, 'mailcow_refused');
    assert.equal(flow.store.pendingRevocations(GOOD_USER).length, 0);
    assert.equal(flow.mailcow.passwords().length, 0);
  });

  it('copes with mailcow being down', async () => {
    const flow = await startFlow();
    flow.mailcow.behavior.fault = 'server-error';
    const result = await flow.setup();
    assert.equal(result.status, 502);
    assert.equal(result.body.error, 'mailcow_unavailable');
    assert.equal((await flow.call(flow.alice, 'GET', '/api/scheduled')).body.autoSetup.state, 'unreachable');
  });

  it('limits how often one person can start a setup', async () => {
    const flow = await startFlow();
    flow.mailcow.behavior.refuseAdd = 'access_denied';
    for (let attempt = 0; attempt < 6; attempt += 1) assert.equal((await flow.setup()).status, 502);
    const limited = await flow.setup();
    assert.equal(limited.status, 429);
    assert.equal(limited.body.error, 'too_many_attempts');
    assert.equal(writes(flow), 6);
  });

  it('limits setups per client address across people', async () => {
    const flow = await startFlow();
    flow.mailcow.behavior.refuseAdd = 'access_denied';
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const user = flow.user(`user${attempt}@example.test`);
      // Each person fails the SOGo password check, which is counted too, but it is the route's own limit that stops the tenth.
      statuses.push((await flow.setup({ password: 'x' }, user)).status);
    }
    assert.equal(statuses.filter((status) => status === 429).length >= 2, true);
  });

  it('serialises work for one person, so two setups at once make one app password each in turn', async () => {
    const flow = await startFlow();
    const [one, two] = await Promise.all([flow.setup(), flow.setup()]);
    assert.equal(one.status, 200);
    assert.equal(two.status, 200);
    assert.equal(flow.mailcow.passwords().length, 1, 'the second replaced the first, which was deleted');
    assert.equal(flow.store.pendingRevocations(GOOD_USER).length, 0);
  });
});

describe('without a mailcow API key', () => {
  it('has no automatic setup routes, shows none in Settings data, and pasting an app password still works', async () => {
    const flow = await startFlow({ api: false });
    flow.mailcow.seed({ name: 'Webmail', mailbox: GOOD_USER, plain: 'pasted-password-123' });
    assert.equal((await flow.setup()).status, 404);
    assert.equal((await flow.call(flow.alice, 'POST', '/api/scheduled/app-password/retry')).status, 404);
    const listed = await flow.call(flow.alice, 'GET', '/api/scheduled');
    assert.equal(listed.body.autoSetup, null);
    assert.equal((await flow.call(flow.alice, 'POST', '/api/scheduled/credential', { password: 'pasted-password-123' })).status, 200);
    const removed = await flow.call(flow.alice, 'DELETE', '/api/scheduled/credential');
    assert.deepEqual(removed.body, { removed: true, cancelled: 0, revocation: 'none' });
    assert.equal(flow.mailcow.passwords().length, 1, 'the person\'s own password is left alone');
    assert.equal(mailcowTouched(flow), 0);
  });
});

describe('manual path next to a managed one', () => {
  it('deleting the pasted replacement of a managed password also revokes the managed one in mailcow', async () => {
    const flow = await startFlow();
    await flow.setup();
    const managedName = flow.store.credential(GOOD_USER)?.managed?.name;
    flow.mailcow.seed({ name: 'Webmail', mailbox: GOOD_USER, plain: 'pasted-password-123' });
    assert.equal((await flow.call(flow.alice, 'POST', '/api/scheduled/credential', { password: 'pasted-password-123' })).status, 200);
    assert.equal(flow.mailcow.passwords().some((row) => row.name === managedName), false, 'the managed one is gone');
    assert.equal(flow.store.credential(GOOD_USER)?.managed, undefined);
    assert.deepEqual(flow.test.audit.actions(GOOD_USER).map((action) => action.kind), ['app_password_removed', 'app_password_created']);
  });
});

describe('background work', () => {
  it('retries a waiting deletion by itself every few minutes, and stops with stop()', async () => {
    const flow = await startFlow();
    await flow.setup();
    flow.mailcow.behavior.failDelete = true;
    await flow.call(flow.alice, 'DELETE', '/api/scheduled/credential');
    assert.equal(flow.store.pendingRevocations(GOOD_USER).length, 1);
    flow.mailcow.behavior.failDelete = false;

    mock.timers.enable({ apis: ['setInterval'] });
    try {
      flow.appPasswords?.start();
      mock.timers.tick(5 * 60_000);
      for (let waited = 0; waited < 100 && flow.test.audit.actions(GOOD_USER)[0]?.kind !== 'app_password_removed'; waited += 1) await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(flow.store.pendingRevocations(GOOD_USER).length, 0);
      assert.equal(flow.mailcow.passwords().length, 0);
      assert.equal(flow.test.audit.actions(GOOD_USER)[0]?.kind, 'app_password_removed');
      assert.equal(flow.test.audit.actions(GOOD_USER)[0]?.ip, 'unknown', 'done in the background, by no browser');
      flow.appPasswords?.stop();
    } finally {
      mock.timers.reset();
    }
  });

  it('does not touch mailcow from the timer while the key is paused', async () => {
    const flow = await startFlow();
    await flow.setup();
    flow.mailcow.behavior.failDelete = true;
    await flow.call(flow.alice, 'DELETE', '/api/scheduled/credential');
    flow.mailcow.behavior.denyAddress = true;
    await flow.call(flow.alice, 'POST', '/api/scheduled/app-password/retry');
    const before = mailcowTouched(flow);
    mock.timers.enable({ apis: ['setInterval'] });
    try {
      flow.appPasswords?.start();
      mock.timers.tick(5 * 60_000);
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(mailcowTouched(flow), before);
      flow.appPasswords?.stop();
    } finally {
      mock.timers.reset();
    }
  });

  it('checks the key once at start with a harmless read and logs one line without a secret', async () => {
    const flow = await startFlow();
    await flow.appPasswords?.selfCheck();
    assert.deepEqual(flow.mailcow.requests.map((request) => `${request.method} ${request.path}`), ['GET /api/v1/get/status/version']);
    assert.equal(flow.logs.length, 1);
    assert.match(flow.logs[0] ?? '', /mailcow API key accepted/);
    flow.assertNoSecrets();
  });

  it('says what is wrong when the check fails, still without a secret, and never throws', async () => {
    const flow = await startFlow();
    flow.mailcow.behavior.denyAddress = true;
    await flow.appPasswords?.selfCheck();
    assert.equal(flow.logs.length, 1);
    assert.match(flow.logs[0] ?? '', /check failed.*allowed addresses.*pasting one by hand still is/);
    assert.match(flow.logs[0] ?? '', /"kind":"unauthorized"/);
    flow.assertNoSecrets();

    const down = await startFlow();
    down.mailcow.behavior.fault = 'hang';
    await down.mailcow.close();
    await down.appPasswords?.selfCheck();
    assert.match(down.logs[0] ?? '', /check failed/);
  });
});

const STORE_LIMITS = { maxPendingPerUser: 20, maxPendingTotal: 500, maxMessageBytes: 1_000_000, maxTotalBytes: 10_000_000 };
const SETUP_LOG = 'automatic background access setup finished';

/** The log lines the automatic setup wrote: its own status line only, one per run. */
const setupLines = (flow: Flow): string[] => flow.logs.filter((line) => line.startsWith(SETUP_LOG));

describe('automatic setup at sign-in', () => {
  it('answers the sign-in first, then creates the app password in the background and tells the browser once', async () => {
    const flow = await startFlow({ auto: {} });
    assert.deepEqual(await flow.automatic(), { enabled: true, state: 'waiting' });

    const answer = await flow.signInAgain();
    assert.equal(answer.status, 200);
    assert.ok(!answer.body.includes('autoSetup'), 'the sign-in answer says nothing about the background task');
    assert.deepEqual(await flow.settled(), { enabled: true, state: 'ready', justCreated: true });
    assert.deepEqual(await flow.automatic(), { enabled: true, state: 'ready' }, 'the notice is handed out once');

    const [row, ...rest] = flow.mailcow.passwords();
    assert.equal(rest.length, 0);
    assert.equal(row?.mailbox, GOOD_USER);
    assert.deepEqual([...(row?.protocols ?? [])].sort(), ['imap_access', 'smtp_access']);
    assert.equal(flow.store.readPassword(GOOD_USER), row?.plain);
    assert.equal(flow.store.credential(GOOD_USER)?.managed?.name, row?.name);
    assert.deepEqual(flow.smtp.authAttempts, [`${GOOD_USER}:accepted`]);
    assert.deepEqual(flow.imap.authAttempts, [`${GOOD_USER}:accepted`]);
    assert.equal(flow.test.audit.actions(GOOD_USER)[0]?.kind, 'app_password_created');
    assert.equal((await flow.call(flow.alice, 'GET', '/api/scheduled')).body.credential.source, 'app');

    // The log has one status line with a status word and the request id, and nothing about the person.
    const [line, ...more] = setupLines(flow);
    assert.equal(more.length, 0);
    assert.match(line ?? '', /^automatic background access setup finished \{"requestId":"req-[^"]+","status":"created"\}$/);
    assert.ok(!flow.logs.some((entry) => entry.includes(GOOD_USER) && entry.includes('automatic')), 'no mailbox address in the setup log');
    flow.assertNoSecrets();
  });

  it('does not wait for the task and does not fail because of it, however slow or broken mailcow is', async () => {
    const flow = await startFlow({ auto: {}, apiTimeoutMs: 300 });
    flow.mailcow.behavior.fault = 'hang';
    const answer = await flow.signInAgain();
    assert.equal(answer.status, 200);
    assert.equal((await flow.automatic())?.state, 'setting_up', 'the task is still running when the sign-in has been answered');
    assert.equal((await flow.call(flow.alice, 'GET', '/api/auth/session')).status, 200);
    assert.deepEqual(await flow.settled(), { enabled: true, state: 'failed', reason: 'mailcow_unavailable', retryAfterSeconds: AUTO_SETUP_BACKOFF_MS / 1000 });
    assert.match(setupLines(flow)[0] ?? '', /"status":"mailcow_unavailable"/);
    flow.assertNoSecrets();
  });

  it('reports why it failed in words the browser can show, and stores nothing', async () => {
    const cases: [string, (flow: Flow) => void][] = [
      ['key_refused', (flow) => void (flow.mailcow.behavior.denyAddress = true)],
      ['key_read_only', (flow) => void (flow.mailcow.behavior.readOnly = true)],
      ['mailcow_refused', (flow) => void (flow.mailcow.behavior.refuseAdd = 'access_denied')],
      ['mailcow_unavailable', (flow) => void (flow.mailcow.behavior.fault = 'server-error')],
      ['verification_failed', (flow) => void (flow.mailcow.behavior.mailServersIgnoreNew = true)],
    ];
    for (const [reason, arrange] of cases) {
      const flow = await startFlow({ auto: {} });
      arrange(flow);
      assert.equal((await flow.signInAgain()).status, 200, reason);
      const state = await flow.settled();
      assert.equal(state?.state, 'failed', reason);
      assert.equal(state.reason, reason);
      assert.equal(flow.store.credential(GOOD_USER), undefined, reason);
      assert.equal(flow.mailcow.passwords().length, 0, `${reason}: nothing is left in mailcow`);
      assert.equal(flow.test.audit.actions(GOOD_USER).some((action) => action.kind === 'app_password_created'), false, reason);
    }
  });

  it('starts nothing when a usable app password exists', async () => {
    const flow = await startFlow({ auto: {} });
    assert.equal((await flow.setup()).status, 200);
    const before = flow.mailcow.requests.length;
    assert.equal((await flow.signInAgain()).status, 200);
    assert.deepEqual(await flow.automatic(), { enabled: true, state: 'ready' }, 'not running, straight after the sign-in');
    await flow.settled();
    assert.equal(flow.mailcow.requests.length, before);
    assert.equal(setupLines(flow).length, 0);
  });

  it('replaces a stored app password that stopped working, and says so while it does not', async () => {
    const flow = await startFlow({ auto: {} });
    assert.equal((await flow.setup()).status, 200);
    await flow.store.updateCredential(GOOD_USER, { rejected: true });
    assert.deepEqual(await flow.automatic(), { enabled: true, state: 'needs_attention' });
    assert.equal((await flow.signInAgain()).status, 200);
    assert.deepEqual(await flow.settled(), { enabled: true, state: 'ready', justCreated: true });
    assert.equal(flow.store.credential(GOOD_USER)?.rejected, false);
    assert.equal(flow.mailcow.passwords().length, 1, 'the old one was deleted in mailcow');
  });

  it('makes one app password when two sign-ins arrive together', async () => {
    const flow = await startFlow({ auto: {} });
    const [one, two] = await Promise.all([flow.signInAgain(), flow.signInAgain()]);
    assert.deepEqual([one.status, two.status], [200, 200]);
    assert.equal((await flow.settled())?.state, 'ready');
    assert.equal(flow.createdPasswords().length, 1);
    assert.equal(flow.mailcow.passwords().length, 1);
    assert.equal(setupLines(flow).length, 1);
  });

  it('does not run for a person who turned it off, remembers that across a restart, and runs again when it is turned back on', async () => {
    const flow = await startFlow({ auto: {} });
    const off = await flow.call(flow.alice, 'PUT', '/api/scheduled/auto-setup', { enabled: false });
    assert.deepEqual([off.status, off.body.enabled], [200, false]);
    assert.equal((await flow.signInAgain()).status, 200);
    assert.deepEqual(await flow.automatic(), { enabled: false, state: 'off' });
    await flow.settled();
    assert.equal(flow.mailcow.requests.length, 0, 'mailcow was not asked anything');

    const reopened = await ScheduleStore.open({ directory: flow.directory, crypto: ScheduleCrypto.fromEnvironment({ encryptionKey: undefined, sessionSecret: SECRET }), limits: STORE_LIMITS });
    assert.equal(reopened.autoSetupOptedOut(GOOD_USER), true);
    assert.equal(reopened.autoSetupOptedOut(TOTP_USER), false);
    assert.ok((await readFile(path.join(flow.directory, 'queue.json'), 'utf8')).includes('autoSetupOff'));

    assert.equal((await flow.call(flow.alice, 'PUT', '/api/scheduled/auto-setup', { enabled: true })).status, 200);
    assert.deepEqual(await flow.automatic(), { enabled: true, state: 'waiting' });
    assert.equal((await flow.signInAgain()).status, 200);
    assert.deepEqual(await flow.settled(), { enabled: true, state: 'ready', justCreated: true });
    const again = await ScheduleStore.open({ directory: flow.directory, crypto: ScheduleCrypto.fromEnvironment({ encryptionKey: undefined, sessionSecret: SECRET }), limits: STORE_LIMITS });
    assert.equal(again.autoSetupOptedOut(GOOD_USER), false);
  });

  it('keeps the choice of one person from reaching another, and checks what it is asked to store', async () => {
    const flow = await startFlow({ auto: {} });
    const bob = flow.user(TOTP_USER);
    await flow.call(flow.alice, 'PUT', '/api/scheduled/auto-setup', { enabled: false });
    assert.equal((await flow.automatic(bob))?.enabled, true);
    assert.equal((await flow.call(flow.alice, 'PUT', '/api/scheduled/auto-setup', { enabled: 'no' })).status, 400);
    assert.equal((await flow.call(flow.alice, 'PUT', '/api/scheduled/auto-setup', { enabled: true, username: TOTP_USER })).status, 400);
    assert.equal((await flow.call(undefined, 'PUT', '/api/scheduled/auto-setup', { enabled: true })).status, 401);
    const noToken = await flow.test.app.inject({ method: 'PUT', url: '/api/scheduled/auto-setup', headers: { cookie: flow.alice.cookie }, payload: { enabled: true } });
    assert.equal(noToken.statusCode, 403);
    assert.equal(flow.store.autoSetupOptedOut(GOOD_USER), true);
    assert.equal(flow.store.autoSetupOptedOut(TOTP_USER), false);
  });

  it('turns itself off when the app password is removed, so removing it is not undone at the next sign-in', async () => {
    const flow = await startFlow({ auto: {} });
    await flow.signInAgain();
    assert.equal((await flow.settled())?.state, 'ready');
    const removed = await flow.call(flow.alice, 'DELETE', '/api/scheduled/credential');
    assert.equal(removed.body.revocation, 'done');
    assert.deepEqual(await flow.automatic(), { enabled: false, state: 'off' });

    await flow.signInAgain();
    assert.deepEqual(await flow.settled(), { enabled: false, state: 'off' });
    assert.equal(flow.createdPasswords().length, 1, 'no second app password');
    assert.equal(flow.store.credential(GOOD_USER), undefined);

    // Turning it on again is the person's decision; the next sign-in then sets it up.
    await flow.call(flow.alice, 'PUT', '/api/scheduled/auto-setup', { enabled: true });
    await flow.signInAgain();
    assert.deepEqual(await flow.settled(), { enabled: true, state: 'ready', justCreated: true });
    assert.equal(flow.createdPasswords().length, 2);
  });

  it('turns itself off when a pasted app password is removed too', async () => {
    const flow = await startFlow({ auto: {} });
    flow.mailcow.seed({ name: 'Webmail scheduled send', mailbox: GOOD_USER, plain: 'pasted-password-123' });
    assert.equal((await flow.call(flow.alice, 'POST', '/api/scheduled/credential', { password: 'pasted-password-123' })).status, 200);
    await flow.call(flow.alice, 'DELETE', '/api/scheduled/credential');
    assert.equal(flow.store.autoSetupOptedOut(GOOD_USER), true);
    await flow.signInAgain();
    await flow.settled();
    assert.equal(flow.createdPasswords().length, 0);
  });

  it('skips silently while the sign-in throttle has no room, and tries at the next sign-in', async () => {
    const flow = await startFlow({ auto: {}, env: { LOGIN_MAX_FAILURES_PER_USER: '3' } });
    const { throttle, auto } = flow;
    assert.ok(throttle && auto);
    const slots = [1, 2, 3].map(() => throttle.reserve('127.0.0.1', GOOD_USER));
    for (const slot of slots) assert.equal(slot.allowed, true);

    auto.onSignIn(requesterOf({ ip: '127.0.0.1', headers: {} }, GOOD_USER), 'req-test');
    assert.deepEqual(await flow.automatic(), { enabled: true, state: 'waiting' }, 'not failed, not running: it just waits');
    await flow.settled();
    assert.equal(flow.mailcow.requests.length, 0, 'mailcow was not asked to create anything that would have to be thrown away');
    assert.equal(setupLines(flow).length, 0);

    for (const slot of slots) if (slot.allowed) slot.release();
    assert.equal((await flow.signInAgain()).status, 200);
    assert.equal((await flow.settled())?.state, 'ready');
  });

  it('tries once per sign-in and then backs off for an hour after a failure, per mailbox', async () => {
    let clock = 1_800_000_000_000;
    const flow = await startFlow({ auto: { now: () => clock } });
    flow.mailcow.behavior.refuseAdd = 'access_denied';

    assert.equal((await flow.signInAgain()).status, 200);
    assert.deepEqual(await flow.settled(), { enabled: true, state: 'failed', reason: 'mailcow_refused', retryAfterSeconds: AUTO_SETUP_BACKOFF_MS / 1000 });
    const asked = flow.mailcow.requests.length;
    assert.equal(flow.createdPasswords().length, 1, 'one attempt');

    // More sign-ins inside the hour make no call to mailcow at all, and still answer normally.
    clock += 10 * 60_000;
    for (let again = 0; again < 3; again += 1) assert.equal((await flow.signInAgain()).status, 200);
    assert.equal((await flow.settled())?.state, 'failed');
    assert.equal(flow.mailcow.requests.length, asked);

    // Another mailbox is not held back by this one: it gets its own attempt.
    assert.equal((await flow.signInAgain(NAMELESS_USER)).status, 200);
    await flow.settled();
    assert.equal(flow.createdPasswords().length, 2);

    // After the hour the next sign-in tries again, once.
    clock += AUTO_SETUP_BACKOFF_MS;
    flow.mailcow.behavior.refuseAdd = undefined;
    await flow.signInAgain();
    assert.deepEqual(await flow.settled(), { enabled: true, state: 'ready', justCreated: true });
    assert.equal(flow.createdPasswords().length, 3);
    assert.equal(setupLines(flow).filter((line) => line.includes('"mailcow_refused"')).length, 2, 'one failure for each mailbox, none for the sign-ins inside the hour');
  });

  it('never runs without the server settings: nothing changes from today', async () => {
    const flow = await startFlow();
    assert.equal('automatic' in (await flow.call(flow.alice, 'GET', '/api/scheduled')).body.autoSetup, false);
    assert.equal((await flow.signInAgain()).status, 200);
    assert.equal(flow.mailcow.requests.length, 0);
    assert.equal((await flow.call(flow.alice, 'PUT', '/api/scheduled/auto-setup', { enabled: false })).status, 404);
    flow.mailcow.seed({ name: 'Webmail scheduled send', mailbox: GOOD_USER, plain: 'pasted-password-123' });
    await flow.call(flow.alice, 'POST', '/api/scheduled/credential', { password: 'pasted-password-123' });
    await flow.call(flow.alice, 'DELETE', '/api/scheduled/credential');
    assert.equal(flow.store.autoSetupOptedOut(GOOD_USER), false, 'removing the app password stores no choice when the feature is off');
  });
});
