/**
 * Guards every route has to have, checked against the route table of an app with every optional feature switched on, so a
 * route added later is covered without anyone remembering to write its test: a session for everything under /api/ that is
 * not meant to be public, the CSRF token for every change, and no answer to a browser that says the request came from
 * another site. Also: an unexpected failure never tells the browser what went wrong inside.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { startFakeImap, startFakeSmtp } from '../dev/fake-mail.ts';
import { startFakeMailcow } from '../dev/fake-mailcow.ts';
import { AppPasswords } from '../server/app-password.ts';
import { buildApp } from '../server/app.ts';
import { csrfToken } from '../server/csrf.ts';
import { IdentityVerifier } from '../server/identity-verify.ts';
import { ImapSourceProbe } from '../server/import-imap.ts';
import { ImportStore } from '../server/import-store.ts';
import { MailImport } from '../server/mail-import.ts';
import { MailboxJobs } from '../server/mailbox-jobs.ts';
import { ReminderStore } from '../server/mailbox-jobs-store.ts';
import { MailcowApi } from '../server/mailcow-api.ts';
import { createMobile, type Mobile } from '../server/mobile-setup.ts';
import { PhoneSync } from '../server/phone-sync.ts';
import { ScheduleCrypto } from '../server/schedule-crypto.ts';
import { ImapFlowFiler } from '../server/schedule-imap.ts';
import { NodemailerTransport } from '../server/schedule-smtp.ts';
import { ScheduleStore } from '../server/schedule-store.ts';
import { Scheduler } from '../server/scheduler.ts';
import { SessionStore } from '../server/sessions.ts';
import { SogoClient } from '../server/sogo.ts';
import { LoginThrottle } from '../server/throttle.ts';
import { GOOD_USER, SECRET, startApp, startUpstream, testConfig, type TestApp } from './helpers.ts';

const API_KEY = 'TESTKY-ABCDEF-123456-ZYXWVU-987654';
const ORIGIN = 'https://mail.example.test';
const HOST = 'mail.example.test';
const OTHER_USER = 'mallory@example.test';
/**
 * Routes that answer without a session, on purpose: which deployment is live, signing in, the two passkey sign-in steps and the
 * one-time download of the phone sync profile (Safari opens it and has no session; its unguessable token is the authorisation).
 */
const PROFILE_DOWNLOAD = '/api/mobile/exchange-profile/:id/astral-mail.mobileconfig';
const RESUME = '/api/mobile/session/resume';
const PUBLIC_API = ['/api/app-version', '/api/auth/login', '/api/passkey/options', '/api/passkey/verify', RESUME, PROFILE_DOWNLOAD];
const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];
const REJECTED = 403;

interface Route {
  readonly method: string;
  readonly url: string;
}

interface Signed {
  readonly cookie: string;
  readonly csrf: string;
}

/** Every route of the app, read from Fastify's own route tree: one line per node ("├── name (METHODS)"), four characters of indentation per level. */
function routesOf(test: TestApp): Route[] {
  const routes: Route[] = [];
  const prefixes: string[] = [];
  for (const line of test.app.printRoutes().split('\n')) {
    const branch = line.search(/[├└]── /);
    if (branch < 0) continue;
    const [name = '', methods = ''] = line.slice(branch + 4).split(' (');
    prefixes.length = branch / 4;
    prefixes.push(name);
    for (const method of methods.replace(')', '').split(',')) {
      if (method.trim() !== '') routes.push({ method: method.trim(), url: prefixes.join('') });
    }
  }
  return routes;
}

/** A request address for a route pattern: parameters and the proxy wildcard filled in with something harmless. */
function addressOf(route: Route): string {
  return route.url.replace(':label', 'A'.repeat(22)).replace(':id', 'none').replace(':name', 'none').replace(/\*$/, 'me/Mail/0/view');
}

describe('guards on every route', () => {
  let test: TestApp;
  let routes: Route[];
  let closeFakes: () => Promise<void>;

  before(async () => {
    const mailcow = await startFakeMailcow({ apiKey: API_KEY, mailboxes: [GOOD_USER] });
    const smtp = await startFakeSmtp({ users: {} });
    const imap = await startFakeImap({ users: {}, folders: ['INBOX', 'Sent'] });
    const root = await mkdtemp(path.join(os.tmpdir(), 'route-guards-'));
    const directory = path.join(root, 'queue');
    const importStore = await ImportStore.open({ directory: path.join(root, 'import') });
    let built: { store: ScheduleStore; scheduler: Scheduler; jobs: MailboxJobs } | undefined;
    let mobile: Mobile | undefined;
    test = await startApp(
      {
        SCHEDULED_SEND_ENABLED: 'true',
        SCHEDULE_STORE_PATH: directory,
        SMTP_HOST: '127.0.0.1',
        IMAP_HOST: '127.0.0.1',
        PASSKEYS_ENABLED: 'true',
        PASSKEY_STORE_PATH: path.join(root, 'passkeys.json'),
        PUBLIC_URL: ORIGIN,
        MOBILE_DEVICE_STORE_PATH: path.join(root, 'devices.json'),
        MOBILE_RESUME_STORE_PATH: path.join(root, 'resume.json'),
        MOBILE_RESUME_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString('base64'),
        SIGNATURE_IMAGE_PATH: path.join(root, 'signature-images'),
        MOBILE_IOS_APP_ID: 'ABCDE12345.com.example.mail',
      },
      {
        scheduler: async (sogo, config, throttle) => {
          assert.ok(config.scheduledSend.enabled);
          const crypto = ScheduleCrypto.fromEnvironment({ encryptionKey: undefined, sessionSecret: SECRET });
          const store = await ScheduleStore.open({ directory, crypto, limits: { ...config.scheduledSend.limits, maxPendingTotal: 500 } });
          const filer = new ImapFlowFiler({ host: '127.0.0.1', port: imap.port, security: 'none', rejectUnauthorized: true, connectTimeoutMs: 2000, idleTimeoutMs: 2000 });
          const scheduler = new Scheduler({
            store,
            mail: new NodemailerTransport({ host: '127.0.0.1', port: smtp.port, security: 'none', rejectUnauthorized: true, connectTimeoutMs: 2000, idleTimeoutMs: 2000 }),
            filer,
            sogo,
            throttle,
            limits: { maxHorizonMs: config.scheduledSend.maxMs, maxMessageBytes: config.scheduledSend.limits.maxMessageBytes },
          });
          built = { store, scheduler, jobs: new MailboxJobs({ store: await ReminderStore.open({ directory, crypto }), credentials: store, access: filer, throttle }) };
          return scheduler;
        },
        reminders: () => built?.jobs,
        mobile: async (config, audit, throttle, sogo) => {
          mobile = await createMobile(config, undefined, throttle, audit, sogo, { info: () => undefined, warn: () => undefined });
          return mobile;
        },
        appPasswords: (audit, throttle) =>
          built &&
          new AppPasswords({
            api: new MailcowApi({ origin: mailcow.url, apiKey: API_KEY, timeoutMs: 2000 }),
            store: built.store,
            scheduler: built.scheduler,
            throttle,
            audit,
            log: { info: () => undefined, warn: () => undefined },
          }),
        phoneSync: (audit) =>
          new PhoneSync({
            api: new MailcowApi({ origin: mailcow.url, apiKey: API_KEY, timeoutMs: 2000 }),
            audit,
            log: { info: () => undefined, warn: () => undefined },
            endpoint: { host: HOST, ssl: true },
          }),
        mailImport: (audit) =>
          new MailImport({
            api: new MailcowApi({ origin: mailcow.url, apiKey: API_KEY, timeoutMs: 2000 }),
            store: importStore,
            probe: new ImapSourceProbe(),
            audit,
            log: { info: () => undefined, warn: () => undefined },
          }),
        identityVerifier: (sogo, throttle) =>
          built &&
          new IdentityVerifier({
            secret: SECRET,
            access: built.store,
            mail: new NodemailerTransport({ host: '127.0.0.1', port: smtp.port, security: 'none', rejectUnauthorized: true, connectTimeoutMs: 2000, idleTimeoutMs: 2000 }),
            sogo,
            throttle,
          }),
      },
    );
    routes = routesOf(test);
    closeFakes = async () => {
      await mobile?.stop();
      await smtp.close();
      await imap.close();
      await mailcow.close();
      await rm(root, { recursive: true, force: true });
    };
  });
  after(async () => {
    await test.close();
    await closeFakes();
  });

  /** A session of its own for each probe, so one probe ending a session (sign out, a refused mailcow session) cannot change the next. */
  const session = (username = GOOD_USER): Signed => {
    const created = test.sessions.create({ username, displayName: 'Probe', cookies: new Map() });
    return { cookie: `wm_sid=${created.id}`, csrf: csrfToken(SECRET, created.id) };
  };

  /** One request per probe from an address of its own, so the per-client rate limits never answer instead of the guard. */
  let client = 0;
  const send = (route: Route, headers: Record<string, string>) => {
    client += 1;
    return test.app.inject({
      method: route.method as 'GET',
      url: addressOf(route),
      remoteAddress: `198.51.${100 + (client >> 8)}.${client & 255}`,
      headers: { host: HOST, ...headers },
      ...(SAFE_METHODS.includes(route.method) ? {} : { payload: {} }),
    });
  };

  it('reads the whole route table, with every optional feature on', () => {
    const listed = routes.map((route) => `${route.method} ${route.url}`);
    for (const expected of [
      'POST /api/auth/login',
      'POST /api/sogo/*',
      'DELETE /api/sogo/*',
      'POST /api/cards',
      'POST /api/signature-images',
      'GET /api/signature-images',
      'DELETE /api/signature-images/:name',
      'GET /sig/icons/:name',
      'GET /sig/i/:name',
      'POST /api/identity-verification/start',
      'POST /api/identity-verification/confirm',
      'POST /api/identity-verification/check',
      'GET /api/cards/image',
      'POST /api/scheduled',
      'POST /api/scheduled/app-password',
      'PATCH /api/reminders/:id',
      'DELETE /api/passkeys/:id',
      'DELETE /api/security/sessions/:label',
      'POST /api/unsubscribe/perform',
      'GET /api/mobile/status',
      'GET /api/mobile/devices',
      'POST /api/mobile/devices',
      'PATCH /api/mobile/devices/:id',
      'DELETE /api/mobile/devices/:id',
      'POST /api/mobile/devices/:id/seen',
      'POST /api/mobile/devices/:id/stay-signed-in',
      'POST /api/mobile/session/resume',
      'GET /api/mobile/exchange-profile',
      'POST /api/mobile/exchange-profile',
      'DELETE /api/mobile/exchange-profile/:id',
      'GET /api/mobile/exchange-profile/:id/astral-mail.mobileconfig',
      'GET /api/import/mail/presets',
      'POST /api/import/mail/check',
      'POST /api/import/mail/start',
      'GET /api/import/mail/jobs',
      'POST /api/import/mail/jobs/:id/cancel',
      'DELETE /api/import/mail/jobs/:id',
      'GET /.well-known/apple-app-site-association',
    ]) {
      assert.ok(listed.includes(expected), `${expected} is in the route table`);
    }
    assert.ok(routes.length >= 50, `${routes.length} routes`);
  });

  it('answers the one public phone sync route by its token alone: 404 for any other, never 401, with a session or without', async () => {
    const route = { method: 'GET', url: PROFILE_DOWNLOAD };
    assert.ok(routes.some((candidate) => candidate.method === 'GET' && candidate.url === PROFILE_DOWNLOAD), 'the public route is in the table');
    assert.ok(!routes.some((candidate) => candidate.url === PROFILE_DOWNLOAD && candidate.method !== 'GET'), 'and answers GET only');
    assert.equal((await send(route, {})).statusCode, 404);
    assert.equal((await send(route, { cookie: session().cookie })).statusCode, 404);
    // Every other phone sync route stays behind the session.
    for (const other of routes.filter((candidate) => candidate.url.startsWith('/api/mobile/exchange-profile') && candidate.url !== route.url)) {
      assert.equal((await send(other, {})).statusCode, 401, `${other.method} ${other.url}`);
    }
  });

  it('answers 401 to everything under /api/ without a session, apart from the routes meant to be public', async () => {
    const guarded = routes.filter((route) => route.url.startsWith('/api/') && !PUBLIC_API.includes(route.url));
    assert.ok(guarded.length >= 40);
    for (const route of guarded) {
      const response = await send(route, {});
      assert.equal(response.statusCode, 401, `${route.method} ${route.url}`);
      assert.equal(response.headers['cache-control'], 'no-store', `${route.method} ${route.url}`);
    }
  });

  it('refuses every change that lacks the CSRF token, carries a wrong one or another session\'s, or comes from another site or origin', async () => {
    const changes = routes.filter((route) => route.url.startsWith('/api/') && !SAFE_METHODS.includes(route.method) && !PUBLIC_API.includes(route.url));
    assert.ok(changes.length >= 25);
    for (const route of changes) {
      const name = `${route.method} ${route.url}`;
      const own = session();
      const good = { cookie: own.cookie, origin: ORIGIN, 'x-csrf-token': own.csrf };
      const probes: Record<string, Record<string, string>> = {
        'no token': { cookie: own.cookie, origin: ORIGIN },
        'a wrong token': { ...good, 'x-csrf-token': 'A'.repeat(own.csrf.length) },
        'the token of another session': { ...good, 'x-csrf-token': session(OTHER_USER).csrf },
        'a cross-site request': { ...good, 'sec-fetch-site': 'cross-site' },
        'a same-site request': { ...good, 'sec-fetch-site': 'same-site' },
        'another origin': { ...good, origin: 'https://evil.example' },
        'an opaque origin': { ...good, origin: 'null' },
      };
      for (const [probe, headers] of Object.entries(probes)) {
        assert.equal((await send(route, headers)).statusCode, REJECTED, `${name} with ${probe}`);
      }
      // The same request with nothing wrong gets past the guard (whatever the route then makes of an empty body).
      assert.notEqual((await send(route, { ...good, 'sec-fetch-site': 'same-origin' })).statusCode, REJECTED, `${name} with a valid token`);
    }
  });

  it('refuses reads that a browser labels as coming from another site, and does not take a GET for a change', async () => {
    const reads = routes.filter((route) => route.url.startsWith('/api/') && route.method === 'GET' && !PUBLIC_API.includes(route.url));
    assert.ok(reads.length >= 8);
    for (const route of reads) {
      for (const site of ['cross-site', 'same-site']) {
        assert.equal((await send(route, { cookie: session().cookie, 'sec-fetch-site': site })).statusCode, REJECTED, `GET ${route.url} labelled ${site}`);
      }
    }
    const changeOnly = routes.filter((route) => !SAFE_METHODS.includes(route.method) && !routes.some((other) => other.url === route.url && other.method === 'GET'));
    for (const route of changeOnly) {
      const own = session();
      const asGet = await test.app.inject({
        method: 'GET',
        url: `${addressOf(route)}?_method=${route.method}`,
        headers: { host: HOST, cookie: own.cookie, 'x-csrf-token': own.csrf, 'x-http-method-override': route.method },
      });
      assert.equal(asGet.statusCode, 404, `${route.method} ${route.url} asked for with GET`);
    }
  });

  it('gives the public sign-in routes nothing to a cross-site caller, and no session without a JSON body', async () => {
    for (const url of ['/api/passkey/options', '/api/passkey/verify', RESUME]) {
      const crossSite = await send({ method: 'POST', url }, { origin: ORIGIN, 'sec-fetch-site': 'cross-site' });
      assert.equal(crossSite.statusCode, REJECTED, url);
      assert.equal((await send({ method: 'POST', url }, { origin: 'https://evil.example' })).statusCode, REJECTED, url);
    }
    // What a form or a no-cors request from another site can send without a preflight never reaches the sign-in itself.
    const credentials = JSON.stringify({ username: GOOD_USER, password: 'correct horse' });
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) {
      const response = await test.app.inject({ method: 'POST', url: '/api/auth/login', remoteAddress: '198.51.99.1', headers: { 'content-type': type }, payload: credentials });
      assert.ok([400, 415].includes(response.statusCode), type);
      assert.equal(response.headers['set-cookie'], undefined, type);
    }
    assert.equal(test.upstream.seen.filter((entry) => entry.body.includes('login_user=')).length, 0, 'mailcow saw no sign-in');
  });
});

describe('errors', () => {
  it('answers an unexpected failure with a generic message and keeps the cause for the log', async () => {
    const upstream = await startUpstream();
    const config = testConfig(upstream.url);
    const lines: string[] = [];
    const sogo = new SogoClient(config.mailcowOrigin, config.upstreamTimeoutMs);
    sogo.reachable = () => Promise.reject(new Error("ENOENT: no such file or directory, open '/data/private/queue.json'"));
    const app = await buildApp({
      config,
      sessions: new SessionStore({ idleMs: config.sessionIdleMs, maxMs: config.sessionMaxMs }),
      throttle: new LoginThrottle(config.login),
      sogo,
      scheduler: undefined,
      passkeys: undefined,
      webRoot: await mkdtemp(path.join(os.tmpdir(), 'route-guards-web-')),
      vendorRoots: {},
      logger: { level: 'error', stream: { write: (line: string) => void lines.push(line) } },
    });
    try {
      const response = await app.inject({ method: 'GET', url: '/readyz' });
      assert.equal(response.statusCode, 500);
      const body = response.json<{ error: string; message: string; requestId: string }>();
      assert.deepEqual({ error: body.error, message: body.message }, { error: 'request_failed', message: 'Something went wrong.' });
      assert.ok(body.requestId);
      assert.doesNotMatch(response.body, /ENOENT|\/data\/private|stack/);
      assert.ok(lines.some((line) => line.includes('/data/private/queue.json')), 'the cause is in the log');
    } finally {
      await app.close();
      await upstream.close();
    }
  });

  it('answers malformed input and a spent rate limit in the app\'s own shape, with the request id', async () => {
    const test = await startApp();
    try {
      const broken = await test.app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'content-type': 'application/json' }, payload: '{"username":' });
      assert.equal(broken.statusCode, 400);
      assert.deepEqual(Object.keys(broken.json<Record<string, string>>()).sort(), ['error', 'message', 'requestId']);
      assert.equal(broken.json<{ error: string }>().error, 'request_failed');
      let limited = broken;
      for (let attempt = 0; attempt < 11 && limited.statusCode !== 429; attempt += 1) limited = await test.app.inject({ method: 'POST', url: '/api/auth/login', payload: {} });
      assert.equal(limited.statusCode, 429);
      assert.equal(limited.json<{ error: string }>().error, 'rate_limited');
      assert.ok(limited.json<{ requestId: string }>().requestId);
      assert.ok(limited.headers['retry-after']);
    } finally {
      await test.close();
    }
  });
});
