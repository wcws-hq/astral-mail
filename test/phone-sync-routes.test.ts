import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { LightMyRequestResponse } from 'fastify';
import { startFakeMailcow, type FakeMailcow } from '../dev/fake-mailcow.ts';
import { loadConfig } from '../server/config.ts';
import { csrfToken } from '../server/csrf.ts';
import { APP_NAME_PREFIX, MailcowApi, PHONE_SYNC_NAME_PREFIX } from '../server/mailcow-api.ts';
import { easEndpoint, PhoneSync } from '../server/phone-sync.ts';
import { GOOD_USER, SECRET, startApp, type TestApp } from './helpers.ts';

const KEY = 'TESTKY-ABCDEF-123456-ZYXWVU-987654';
const MALLORY = 'mallory@example.test';
const HOST = 'mail.example.test';
const ROUTE = '/api/mobile/exchange-profile';
const START = Date.parse('2026-11-16T10:00:00Z');
const HOUR = 3_600_000;
const DAY_NAME = `${PHONE_SYNC_NAME_PREFIX} 2026-11-16`;

interface Signed {
  readonly cookie: string;
  readonly csrf: string;
}

interface Created {
  path: string;
  expiresInSeconds: number;
  password: { id: number; name: string };
}

interface Rig {
  readonly test: TestApp;
  readonly mailcow: FakeMailcow;
  readonly lines: string[];
  readonly alice: Signed;
  readonly mallory: Signed;
  /** The service itself, to reach its clock. */
  clock: { now: number };
  call(method: 'GET' | 'POST' | 'DELETE', url: string, user?: Signed, payload?: unknown): Promise<LightMyRequestResponse>;
  /** Creates one through the route and returns the answer, its profile address and the plain password mailcow now holds for it. */
  create(user?: Signed): Promise<{ created: Created; plain: string; body: string }>;
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function start(options: { phoneSync?: boolean } = {}): Promise<Rig> {
  const mailcow = await startFakeMailcow({ apiKey: KEY, mailboxes: [GOOD_USER, MALLORY] });
  const lines: string[] = [];
  const clock = { now: START };
  const log = { info: (fields: object, message: string) => lines.push(`${message} ${JSON.stringify(fields)}`), warn: (fields: object, message: string) => lines.push(`${message} ${JSON.stringify(fields)}`) };
  const test = await startApp(
    {},
    {
      logger: { level: 'info', stream: { write: (line) => void lines.push(line) } },
      ...(options.phoneSync === false
        ? {}
        : {
            phoneSync: (audit) =>
              new PhoneSync({
                api: new MailcowApi({ origin: mailcow.url, apiKey: KEY, timeoutMs: 2000 }),
                audit,
                log,
                endpoint: { host: HOST, ssl: true },
                now: () => clock.now,
              }),
          }),
    },
  );
  cleanups.push(async () => {
    await test.close();
    await mailcow.close();
  });
  const session = (user: string): Signed => {
    const created = test.sessions.create({ username: user, displayName: 'Probe', cookies: new Map() });
    return { cookie: `wm_sid=${created.id}`, csrf: csrfToken(SECRET, created.id) };
  };
  let address = 0;
  const rig: Rig = {
    test,
    mailcow,
    lines,
    alice: session(GOOD_USER),
    mallory: session(MALLORY),
    clock,
    call: (method, url, user, payload) => {
      address += 1;
      return test.app.inject({
        method,
        url,
        remoteAddress: `198.51.${100 + (address >> 8)}.${address & 255}`,
        headers: { host: HOST, ...(user ? { cookie: user.cookie, 'x-csrf-token': user.csrf } : {}) },
        ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
      });
    },
    create: async (user = rig.alice) => {
      const response = await rig.call('POST', ROUTE, user, {});
      assert.equal(response.statusCode, 201, response.body);
      const created = response.json<Created>();
      const row = mailcow.passwords().find((candidate) => candidate.id === created.password.id);
      assert.ok(row);
      return { created, plain: row.plain, body: response.body };
    },
  };
  return rig;
}

describe('creating the profile', () => {
  it('answers 201 with the path of a one-time address, creates an EAS-only password and shows no password', async () => {
    const rig = await start();
    const { created, plain, body } = await rig.create();
    assert.deepEqual(Object.keys(created).sort(), ['expiresInSeconds', 'password', 'path']);
    assert.equal(created.expiresInSeconds, 300);
    assert.match(created.path, /^\/api\/mobile\/exchange-profile\/[A-Za-z0-9_-]{43}\/astral-mail\.mobileconfig$/);
    assert.deepEqual(Object.keys(created.password).sort(), ['id', 'name']);
    assert.equal(created.password.name, DAY_NAME);

    assert.equal(rig.mailcow.passwords().length, 1);
    const [row] = rig.mailcow.passwords();
    assert.deepEqual({ mailbox: row?.mailbox, name: row?.name, active: row?.active, protocols: row?.protocols }, { mailbox: GOOD_USER, name: created.password.name, active: true, protocols: ['eas_access'] });
    assert.ok(plain.length >= 40);
    assert.ok(!body.includes(plain), 'the password is not in the JSON');
  });

  it('serves the profile three times, to a request without a session, with the headers iOS needs', async () => {
    const rig = await start();
    const { created, plain } = await rig.create();
    const first = await rig.call('GET', created.path);
    assert.equal(first.statusCode, 200);
    assert.match(String(first.headers['content-type']), /^application\/x-apple-aspen-config(?:;|$)/);
    assert.equal(first.headers['content-disposition'], 'attachment; filename="astral-mail.mobileconfig"');
    assert.equal(first.headers['cache-control'], 'no-store');
    assert.equal(first.headers['x-content-type-options'], 'nosniff');
    assert.equal(first.headers['set-cookie'], undefined);
    assert.ok(first.body.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
    assert.ok(first.body.includes(`<key>Password</key>\n\t\t\t<string>${plain}</string>`), 'the password mailcow holds is the one in the profile');
    assert.ok(first.body.includes('<key>UserName</key>\n\t\t\t<string>alice@example.test</string>'));
    assert.ok(first.body.includes('<key>Host</key>\n\t\t\t<string>mail.example.test</string>'));
    assert.ok(first.body.includes('<key>EnableMail</key>\n\t\t\t<false/>'));
    assert.ok(first.body.includes('<key>EnableMailUserOverridable</key>\n\t\t\t<false/>'));

    // iOS asks twice: once for the Allow question and once to download. A third read is allowed, a fourth is not.
    assert.equal((await rig.call('GET', created.path)).statusCode, 200, 'the second read, which iOS makes after Allow');
    assert.equal((await rig.call('GET', created.path)).statusCode, 200, 'a third read');
    const fourth = await rig.call('GET', created.path);
    assert.equal(fourth.statusCode, 404);
    assert.deepEqual(Object.keys(fourth.json<Record<string, string>>()).sort(), ['error', 'message', 'requestId']);
    assert.ok(!fourth.body.includes(plain));
  });

  it('answers 404 for a token that is unknown, malformed or expired, and does not take a HEAD request for the read', async () => {
    const rig = await start();
    for (const token of ['A'.repeat(43), 'short', `${'A'.repeat(42)}!`, 'A'.repeat(44)]) {
      assert.equal((await rig.call('GET', `${ROUTE}/${token}/astral-mail.mobileconfig`)).statusCode, 404, token);
    }
    const { created } = await rig.create();
    assert.equal((await rig.call('GET', created.path.replace('astral-mail.mobileconfig', 'other.mobileconfig'))).statusCode, 404);
    assert.equal((await rig.test.app.inject({ method: 'HEAD', url: created.path, remoteAddress: '198.51.100.250' })).statusCode, 404);
    assert.equal((await rig.call('GET', created.path)).statusCode, 200, 'the HEAD request did not use it up');

    const late = await rig.create();
    rig.clock.now += 299_000;
    const stillGood = await rig.create();
    assert.equal((await rig.call('GET', stillGood.created.path)).statusCode, 200, 'inside five minutes');
    rig.clock.now += 2_000;
    assert.equal((await rig.call('GET', late.created.path)).statusCode, 404, 'after five minutes');
  });

  it('needs a session and the CSRF token, and takes no input', async () => {
    const rig = await start();
    assert.equal((await rig.call('POST', ROUTE, undefined, {})).statusCode, 401);
    assert.equal((await rig.call('POST', ROUTE, { cookie: rig.alice.cookie, csrf: 'x' }, {})).statusCode, 403);
    const extra = await rig.call('POST', ROUTE, rig.alice, { mailbox: MALLORY });
    assert.equal(extra.statusCode, 400);
    assert.equal(rig.mailcow.passwords().length, 0, 'a body cannot name another mailbox, and nothing was created');
    assert.equal((await rig.test.app.inject({ method: 'POST', url: ROUTE, remoteAddress: '198.51.100.9', headers: { host: HOST, cookie: rig.alice.cookie, 'x-csrf-token': rig.alice.csrf } })).statusCode, 201, 'no body at all is fine');
  });

  it('adds a suffix when the day\'s name is taken, and counts only the person\'s own passwords', async () => {
    const rig = await start();
    const first = await rig.create();
    const second = await rig.create();
    assert.equal(first.created.password.name, DAY_NAME);
    assert.match(second.created.password.name, /^astral-mail phone sync 2026-11-16 [0-9a-f]{4}$/);
    assert.equal(rig.mailcow.passwords().length, 2);
    const listed = await rig.call('GET', ROUTE, rig.mallory);
    assert.deepEqual(listed.json<{ passwords: unknown[] }>().passwords, []);
  });

  it('refuses a sixth password with 409 exchange_limit and sends nothing to mailcow to create it', async () => {
    const rig = await start();
    for (let index = 0; index < 5; index += 1) rig.mailcow.seed({ name: `${PHONE_SYNC_NAME_PREFIX} old ${index}`, mailbox: GOOD_USER, protocols: ['eas_access'] });
    rig.mailcow.seed({ name: `${PHONE_SYNC_NAME_PREFIX} theirs`, mailbox: MALLORY, protocols: ['eas_access'] });
    const response = await rig.call('POST', ROUTE, rig.alice, {});
    assert.equal(response.statusCode, 409);
    assert.equal(response.json<{ error: string }>().error, 'exchange_limit');
    assert.equal(rig.mailcow.requests.filter((request) => request.path.includes('/add/')).length, 0);
    assert.equal((await rig.call('POST', ROUTE, rig.mallory, {})).statusCode, 201, 'another mailbox has its own five');
  });

  it('does not count scheduled send passwords toward the limit', async () => {
    const rig = await start();
    for (let index = 0; index < 6; index += 1) rig.mailcow.seed({ name: `${APP_NAME_PREFIX} ${index}`, mailbox: GOOD_USER });
    const { passwords } = (await rig.call('GET', ROUTE, rig.alice)).json<{ passwords: unknown[] }>();
    assert.deepEqual(passwords, []);
    assert.equal((await rig.call('POST', ROUTE, rig.alice, {})).statusCode, 201);
  });

  it('allows five creations an hour per account and then answers 429 with Retry-After', async () => {
    const rig = await start();
    for (let index = 0; index < 5; index += 1) {
      const { created } = await rig.create();
      assert.equal((await rig.call('DELETE', `${ROUTE}/${created.password.id}`, rig.alice)).statusCode, 204);
    }
    const sixth = await rig.call('POST', ROUTE, rig.alice, {});
    assert.equal(sixth.statusCode, 429);
    assert.equal(sixth.json<{ error: string }>().error, 'too_many_requests');
    assert.equal(sixth.headers['retry-after'], '3600');
    assert.equal(rig.mailcow.passwords().length, 0);
    assert.equal((await rig.call('POST', ROUTE, rig.mallory, {})).statusCode, 201, 'the limit is per account');
    rig.clock.now += HOUR + 1;
    assert.equal((await rig.call('POST', ROUTE, rig.alice, {})).statusCode, 201, 'an hour later');
  });
});

describe('listing and revoking', () => {
  it('lists the person\'s own phone sync passwords with the host the profile uses', async () => {
    const rig = await start();
    const empty = await rig.call('GET', ROUTE, rig.alice);
    assert.equal(empty.statusCode, 200);
    assert.deepEqual(empty.json(), { available: true, host: HOST, ssl: true, passwords: [], max: 5 });
    const { created } = await rig.create();
    rig.mailcow.seed({ name: `${PHONE_SYNC_NAME_PREFIX} theirs`, mailbox: MALLORY, protocols: ['eas_access'] });
    rig.mailcow.seed({ name: `${APP_NAME_PREFIX} abc`, mailbox: GOOD_USER });
    rig.mailcow.seed({ name: 'Thunderbird', mailbox: GOOD_USER });
    const listed = await rig.call('GET', ROUTE, rig.alice);
    assert.deepEqual(listed.json<{ passwords: unknown[] }>().passwords, [created.password]);
    assert.equal((await rig.call('GET', ROUTE)).statusCode, 401);
  });

  it('revokes its own with 204, drops a profile that was not downloaded and records the action', async () => {
    const rig = await start();
    const { created } = await rig.create();
    const removed = await rig.call('DELETE', `${ROUTE}/${created.password.id}`, rig.alice);
    assert.equal(removed.statusCode, 204);
    assert.equal(rig.mailcow.passwords().length, 0);
    assert.equal((await rig.call('GET', created.path)).statusCode, 404, 'the profile of a revoked password is gone');
    assert.deepEqual(rig.test.audit.actions(GOOD_USER).map((action) => action.kind), ['phone_sync_revoked', 'phone_sync_created']);
    assert.equal((await rig.call('DELETE', `${ROUTE}/${created.password.id}`, rig.alice)).statusCode, 404, 'already gone');
  });

  it('answers 404 and deletes nothing for another mailbox\'s password, a scheduled send password or anything else', async () => {
    const rig = await start();
    const theirs = rig.mailcow.seed({ name: `${PHONE_SYNC_NAME_PREFIX} theirs`, mailbox: MALLORY, protocols: ['eas_access'] });
    const scheduled = rig.mailcow.seed({ name: `${APP_NAME_PREFIX} abc`, mailbox: GOOD_USER });
    const other = rig.mailcow.seed({ name: 'Thunderbird', mailbox: GOOD_USER });
    for (const id of [String(theirs.id), String(scheduled.id), String(other.id), '999', 'none', '0', '-1', '1.5', '1e3', '99999999999999999999']) {
      assert.equal((await rig.call('DELETE', `${ROUTE}/${id}`, rig.alice)).statusCode, 404, id);
    }
    assert.equal(rig.mailcow.requests.filter((request) => request.path.includes('/delete/')).length, 0);
    assert.equal(rig.mailcow.passwords().length, 3);
    assert.deepEqual(rig.test.audit.actions(GOOD_USER), []);
    assert.equal((await rig.call('DELETE', `${ROUTE}/${theirs.id}`, rig.mallory)).statusCode, 204, 'the owner can');
  });

  it('shows the new action kinds in the security changes list', async () => {
    const rig = await start();
    const { created } = await rig.create();
    await rig.call('DELETE', `${ROUTE}/${created.password.id}`, rig.alice);
    const signins = await rig.call('GET', '/api/security/signins', rig.alice);
    assert.deepEqual(signins.json<{ actions: { kind: string }[] }>().actions.map((action) => action.kind), ['phone_sync_revoked', 'phone_sync_created']);
  });
});

describe('failures', () => {
  const cases: { name: string; arrange: (mailcow: FakeMailcow) => void; status: number; code: string }[] = [
    { name: 'a read-only key', arrange: (mailcow) => void (mailcow.behavior.readOnly = true), status: 503, code: 'mailcow_key_read_only' },
    { name: 'a refused address', arrange: (mailcow) => void (mailcow.behavior.denyAddress = true), status: 503, code: 'mailcow_key_refused' },
    { name: 'a server error', arrange: (mailcow) => void (mailcow.behavior.fault = 'server-error'), status: 502, code: 'mailcow_unavailable' },
    { name: 'a refused change', arrange: (mailcow) => void (mailcow.behavior.refuseAdd = 'password_complexity'), status: 502, code: 'mailcow_refused' },
  ];

  for (const entry of cases) {
    it(`answers ${entry.status} ${entry.code} for ${entry.name}, in the app's shape, without secrets`, async () => {
      const rig = await start();
      entry.arrange(rig.mailcow);
      const response = await rig.call('POST', ROUTE, rig.alice, {});
      assert.equal(response.statusCode, entry.status);
      const body = response.json<{ error: string; message: string; requestId: string }>();
      assert.equal(body.error, entry.code);
      assert.ok(body.message.length > 20 && body.requestId);
      assert.ok(!response.body.includes(KEY));
      assert.deepEqual(rig.test.audit.actions(GOOD_USER), []);
    });
  }

  it('deletes a password whose creation answer was lost, so nothing is left that nobody knows about', async () => {
    const rig = await start();
    rig.mailcow.behavior.dropAddAnswer = true;
    const response = await rig.call('POST', ROUTE, rig.alice, {});
    assert.equal(response.statusCode, 502);
    assert.equal(rig.mailcow.passwords().length, 0);
    assert.deepEqual(rig.test.audit.actions(GOOD_USER), []);
  });

  it('answers revoke and list failures the same way', async () => {
    const rig = await start();
    const { created } = await rig.create();
    rig.mailcow.behavior.failDelete = true;
    const failed = await rig.call('DELETE', `${ROUTE}/${created.password.id}`, rig.alice);
    assert.equal(failed.statusCode, 502);
    assert.equal(failed.json<{ error: string }>().error, 'mailcow_unavailable');
    assert.equal(rig.mailcow.passwords().length, 1);
    assert.deepEqual(rig.test.audit.actions(GOOD_USER).map((action) => action.kind), ['phone_sync_created']);
    rig.mailcow.behavior.fault = 'server-error';
    assert.equal((await rig.call('GET', ROUTE, rig.alice)).statusCode, 502);
  });
});

describe('secrecy', () => {
  it('keeps the password and the API key out of every answer, log line and audit entry (the token is in the logged address, and is dead after its third read)', async () => {
    const rig = await start();
    const answers: string[] = [];
    const { created, plain, body } = await rig.create();
    answers.push(body);
    answers.push((await rig.call('GET', ROUTE, rig.alice)).body);
    const profile = await rig.call('GET', created.path);
    assert.ok(profile.body.includes(plain), 'the profile does carry it');
    await rig.call('GET', created.path);
    await rig.call('GET', created.path);
    answers.push((await rig.call('GET', created.path)).body);
    answers.push((await rig.call('DELETE', `${ROUTE}/${created.password.id}`, rig.alice)).body);
    rig.mailcow.behavior.readOnly = true;
    answers.push((await rig.call('POST', ROUTE, rig.alice, {})).body);
    const everything = [...answers, ...rig.lines, JSON.stringify(rig.test.audit.actions(GOOD_USER)), (await rig.call('GET', '/api/security/signins', rig.alice)).body].join('\n');
    assert.ok(!everything.includes(plain), 'the app password');
    assert.ok(!everything.includes(KEY), 'the API key');
  });
});

describe('when the feature is off', () => {
  it('has no routes, and the session says so', async () => {
    const rig = await start({ phoneSync: false });
    assert.equal((await rig.call('GET', ROUTE, rig.alice)).statusCode, 404);
    assert.equal((await rig.call('POST', ROUTE, rig.alice, {})).statusCode, 404);
    assert.equal((await rig.call('GET', `${ROUTE}/${'A'.repeat(43)}/astral-mail.mobileconfig`)).statusCode, 404);
    assert.equal((await rig.call('GET', '/api/auth/session', rig.alice)).json<{ phoneSync: boolean }>().phoneSync, false);
  });

  it('is announced to a signed-in session when it is on', async () => {
    const rig = await start();
    assert.equal((await rig.call('GET', '/api/auth/session', rig.alice)).json<{ phoneSync: boolean }>().phoneSync, true);
  });
});

describe('the endpoint of the profile', () => {
  it('is the host of MAILCOW_URL and whether it is https', () => {
    assert.deepEqual(easEndpoint('https://mail.example.test'), { host: 'mail.example.test', ssl: true });
    assert.deepEqual(easEndpoint('https://mail.example.test:443/'), { host: 'mail.example.test', ssl: true });
    assert.deepEqual(easEndpoint('http://127.0.0.1'), { host: '127.0.0.1', ssl: false });
  });

  it('is nothing when the profile could not express it', () => {
    for (const origin of ['https://mail.example.test:8443', 'http://127.0.0.1:8080', 'https://[::1]', 'https://[2001:db8::1]:8443']) {
      assert.equal(easEndpoint(origin), undefined, origin);
    }
  });
});

describe('MOBILE_EAS_HOST and MOBILE_EAS_SSL', () => {
  const scheduled = {
    MAILCOW_URL: 'http://127.0.0.1:4832',
    SESSION_SECRET: SECRET,
    NODE_ENV: 'development',
    COOKIE_SECURE: 'false',
    SCHEDULED_SEND_ENABLED: 'true',
    SCHEDULE_STORE_PATH: '/tmp/queue',
    SMTP_HOST: 'smtp.example.test',
    MAILCOW_API_KEY: KEY,
  };

  it('replace the host and TLS of MAILCOW_URL, and enable the profile for a URL that has a port or an IPv6 host', () => {
    assert.deepEqual(easEndpoint('http://127.0.0.1:4832', { host: '127.0.0.1', ssl: false }), { host: '127.0.0.1', ssl: false });
    assert.deepEqual(easEndpoint('https://[::1]:8443', { host: 'mail.example.test' }), { host: 'mail.example.test', ssl: true });
    assert.deepEqual(easEndpoint('https://mail.example.test', { ssl: false }), { host: 'mail.example.test', ssl: false });
    assert.deepEqual(easEndpoint('http://mail.example.test:8080', { ssl: true }), undefined, 'ssl alone does not give a host to a URL with a port');
    assert.equal(easEndpoint('https://mail.example.test', { host: 'bad host' }), undefined, 'an invalid override is not used');
  });

  it('are read from the environment: the host lower-cased, the TLS flag a boolean, both optional', () => {
    assert.deepEqual(loadConfig(scheduled).easEndpoint, { host: undefined, ssl: undefined });
    assert.deepEqual(loadConfig({ ...scheduled, MOBILE_EAS_HOST: ' Mail.Example.Test ', MOBILE_EAS_SSL: 'true' }).easEndpoint, { host: 'mail.example.test', ssl: true });
    assert.deepEqual(loadConfig({ ...scheduled, MOBILE_EAS_HOST: '127.0.0.1', MOBILE_EAS_SSL: 'false' }).easEndpoint, { host: '127.0.0.1', ssl: false });
  });

  it('refuse a host with a scheme, port, path, brackets or IPv6 address, and a flag that is not true or false', () => {
    for (const host of ['https://mail.example.test', 'mail.example.test:8443', 'mail.example.test/x', '[::1]', '::1', 'bad host', '-x.example']) {
      assert.throws(() => loadConfig({ ...scheduled, MOBILE_EAS_HOST: host }), /MOBILE_EAS_HOST/, host);
    }
    assert.throws(() => loadConfig({ ...scheduled, MOBILE_EAS_SSL: 'yes' }), /MOBILE_EAS_SSL/);
  });

  it('are refused without MAILCOW_API_KEY, which the profile needs', () => {
    const withoutKey = { ...scheduled, MAILCOW_API_KEY: undefined };
    assert.throws(() => loadConfig({ ...withoutKey, MOBILE_EAS_HOST: '127.0.0.1' }), /MOBILE_EAS_HOST: only used by the iPhone/);
    assert.throws(() => loadConfig({ ...withoutKey, MOBILE_EAS_SSL: 'false' }), /MOBILE_EAS_SSL: only used by the iPhone/);
  });
});
