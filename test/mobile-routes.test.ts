import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { sessionLabel } from '../server/audit-routes.ts';
import { csrfToken } from '../server/csrf.ts';
import { DeviceStore } from '../server/mobile-devices.ts';
import { PushDispatcher, type PushProvider } from '../server/mobile-push.ts';
import { createMobile, type Mobile } from '../server/mobile-setup.ts';
import { ChangeWorker } from '../server/mobile-watch.ts';
import { ScheduleCrypto } from '../server/schedule-crypto.ts';
import { GOOD_PASSWORD, GOOD_USER, SECRET, signIn, startApp, type TestApp } from './helpers.ts';
import { ANDROID_TOKEN, IOS_TOKEN, ManualClock } from './mobile-helpers.ts';

const OTHER = 'mallory@example.test';
const HOST = 'mail.example.test';
const BODY = { platform: 'ios', pushToken: IOS_TOKEN, appVersion: '1.2.3', deviceName: 'Sam\'s iPhone', locale: 'en-GB', timeZone: 'Europe/London', capabilities: ['silent-push', 'passkeys'] } as const;

interface Signed {
  readonly cookie: string;
  readonly csrf: string;
}

interface DeviceBody {
  readonly id: string;
  readonly name: string;
  readonly push: string;
  readonly notifications: { mail: string; calendar: boolean; contacts: boolean; showSenderAndSubject: boolean; quietHours: { enabled: boolean; start: string; end: string } };
  readonly capabilities: string[];
  readonly lastSeenAt: number;
}

const noop = { info: () => undefined, warn: () => undefined };

describe('the phone routes', () => {
  let root: string;
  let test: TestApp;
  let mobile: Mobile | undefined;
  let storePath: string;
  const lines: string[] = [];
  let sourceAddress = 0;

  before(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'mobile-routes-'));
    storePath = path.join(root, 'devices.json');
    test = await startApp(
      { MOBILE_DEVICE_STORE_PATH: storePath, LOGIN_MAX_FAILURES_PER_USER: '50', LOGIN_MAX_FAILURES_PER_IP: '50', LOGIN_MAX_FAILURES_GLOBAL: '50' },
      {
        mobile: async (config, audit, throttle, sogo) => {
          mobile = await createMobile(config, undefined, throttle, audit, sogo, noop);
          return mobile;
        },
        logger: { level: 'info', stream: { write: (line) => void lines.push(line) } },
      },
    );
  });
  after(async () => {
    await test.close();
    await mobile?.stop();
    await rm(root, { recursive: true, force: true });
  });

  /** Each call comes from its own address, so the per-client rate limits do not answer instead of the route. */
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, session?: Signed, payload?: unknown) => {
    sourceAddress += 1;
    return test.app.inject({
      method,
      url,
      remoteAddress: `198.51.${100 + (sourceAddress >> 8)}.${sourceAddress & 255}`,
      headers: { host: HOST, ...(session ? { cookie: session.cookie, 'x-csrf-token': session.csrf } : {}) },
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });
  };

  const second = (user: string): Signed => {
    const created = test.sessions.create({ username: user, displayName: 'Probe', cookies: new Map() });
    return { cookie: `wm_sid=${created.id}`, csrf: csrfToken(SECRET, created.id) };
  };

  let alice: Signed;
  let mallory: Signed;
  let deviceId = '';

  it('tells the page that phones can be registered', async () => {
    alice = await signIn(test);
    mallory = second(OTHER);
    const session = await call('GET', '/api/auth/session', alice);
    assert.equal(session.json<{ mobileDevices: boolean }>().mobileDevices, true);
  });

  it('registers a phone, hands back its id and never its token', async () => {
    const response = await call('POST', '/api/mobile/devices', alice, BODY);
    assert.equal(response.statusCode, 201, response.body);
    const { device, created } = response.json<{ device: DeviceBody; created: boolean }>();
    assert.equal(created, true);
    assert.equal(device.name, "Sam's iPhone");
    assert.equal(device.push, 'registered');
    assert.deepEqual(device.notifications, { mail: 'alert', calendar: true, contacts: true, showSenderAndSubject: false, quietHours: { enabled: false, start: '22:00', end: '07:00' } });
    assert.equal(response.body.includes(IOS_TOKEN), false);
    deviceId = device.id;
    const again = await call('POST', '/api/mobile/devices', alice, { ...BODY, deviceName: 'Renamed by the app' });
    assert.equal(again.statusCode, 200);
    assert.equal(again.json<{ created: boolean }>().created, false);
    assert.equal(again.json<{ device: DeviceBody }>().device.id, deviceId, 'the same token is the same phone');
    const list = await call('GET', '/api/mobile/devices', alice);
    assert.equal(list.statusCode, 200);
    assert.equal(list.json<{ devices: DeviceBody[]; max: number }>().devices.length, 1);
    assert.equal(list.json<{ max: number }>().max, 10);
    assert.equal(list.body.includes(IOS_TOKEN), false);
  });

  it('keeps the token out of the file in clear, and out of the log', async () => {
    assert.equal((await readFile(storePath, 'utf8')).includes(IOS_TOKEN), false);
    assert.ok(lines.length > 0);
    assert.equal(lines.join('\n').includes(IOS_TOKEN), false);
  });

  it('records the phone in the security log, once', async () => {
    const log = await call('GET', '/api/security/signins', alice);
    const kinds = log.json<{ actions: { kind: string }[] }>().actions.map((action) => action.kind);
    assert.deepEqual(kinds.filter((kind) => kind.startsWith('device_')), ['device_added']);
  });

  it('answers 400 to details that cannot be right, without changing anything', async () => {
    const bad: Record<string, unknown>[] = [
      {},
      { ...BODY, platform: 'windows' },
      { ...BODY, pushToken: 'zz' },
      { ...BODY, pushToken: ANDROID_TOKEN },
      { ...BODY, timeZone: 'Mars/Olympus' },
      { ...BODY, deviceName: '   ' },
      { ...BODY, deviceName: 'x'.repeat(61) },
      { ...BODY, deviceName: 'bad\u0007name' },
      { ...BODY, appVersion: '1 2' },
      { ...BODY, locale: 'english please' },
      { ...BODY, capabilities: Array.from({ length: 17 }, (_, index) => `c${index}`) },
      { ...BODY, capabilities: ['Not Valid'] },
      { ...BODY, extra: true },
      { ...BODY, notifications: { mail: 'loud' } },
      { ...BODY, notifications: { quietHours: { enabled: true, start: '25:00' } } },
      { ...BODY, notifications: { quietHours: { enabled: true, start: '07:00', end: '07:00' } } },
      { ...BODY, notifications: { sound: 'on' } },
    ];
    for (const body of bad) {
      const response = await call('POST', '/api/mobile/devices', alice, body);
      assert.equal(response.statusCode, 400, JSON.stringify(body));
      assert.deepEqual(Object.keys(response.json<Record<string, string>>()).sort(), ['error', 'message', 'requestId']);
    }
    assert.equal((await call('GET', '/api/mobile/devices', alice)).json<{ devices: unknown[] }>().devices.length, 1);
  });

  it('changes a phone: name, token and notification settings (with quiet hours), and says what is not valid', async () => {
    const response = await call('PATCH', `/api/mobile/devices/${deviceId}`, alice, {
      deviceName: 'Work phone',
      pushToken: 'b'.repeat(64),
      notifications: { mail: 'silent', showSenderAndSubject: true, quietHours: { enabled: true, start: '23:00', end: '06:00' } },
    });
    assert.equal(response.statusCode, 200, response.body);
    const { device } = response.json<{ device: DeviceBody }>();
    assert.equal(device.name, 'Work phone');
    assert.equal(device.notifications.mail, 'silent');
    assert.equal(device.notifications.showSenderAndSubject, true);
    assert.deepEqual(device.notifications.quietHours, { enabled: true, start: '23:00', end: '06:00' });
    assert.equal(response.body.includes('b'.repeat(64)), false);
    assert.equal((await call('PATCH', `/api/mobile/devices/${deviceId}`, alice, { notifications: { quietHours: { start: '06:00' } } })).statusCode, 400);
    assert.equal((await call('PATCH', `/api/mobile/devices/${deviceId}`, alice, { pushToken: ANDROID_TOKEN })).statusCode, 400, 'a token of the other kind of phone');
    assert.equal((await call('PATCH', `/api/mobile/devices/${deviceId}`, alice, { platform: 'android' })).statusCode, 400, 'the kind of phone cannot change');
    const cleared = await call('PATCH', `/api/mobile/devices/${deviceId}`, alice, { pushToken: null });
    assert.equal(cleared.json<{ device: DeviceBody }>().device.push, 'none');
    const empty = await call('PATCH', `/api/mobile/devices/${deviceId}`, alice, {});
    assert.equal(empty.statusCode, 200, 'an empty change just says the phone is in use');
  });

  it('is private to its owner: another account sees, changes and removes nothing', async () => {
    assert.deepEqual((await call('GET', '/api/mobile/devices', mallory)).json<{ devices: unknown[] }>().devices, []);
    for (const [method, url, payload] of [
      ['PATCH', `/api/mobile/devices/${deviceId}`, { deviceName: 'Mine' }],
      ['DELETE', `/api/mobile/devices/${deviceId}`, undefined],
      ['POST', `/api/mobile/devices/${deviceId}/seen`, undefined],
    ] as const) {
      const response = await call(method, url, mallory, payload);
      assert.equal(response.statusCode, 404, `${method} ${url}`);
    }
    assert.equal((await call('GET', '/api/mobile/devices', alice)).json<{ devices: DeviceBody[] }>().devices[0]?.name, 'Work phone');
    const theirs = await call('POST', '/api/mobile/devices', mallory, { ...BODY, pushToken: 'c'.repeat(64), deviceName: 'Mallory phone' });
    assert.equal(theirs.statusCode, 201);
    assert.equal((await call('GET', '/api/mobile/devices', alice)).json<{ devices: unknown[] }>().devices.length, 1);
  });

  it('refuses ids that are not ids with 404, and everything without a session with 401', async () => {
    for (const id of ['none', 'x'.repeat(22), '../etc/passwd', 'a'.repeat(23)]) {
      assert.equal((await call('DELETE', `/api/mobile/devices/${encodeURIComponent(id)}`, alice)).statusCode, 404, id);
    }
    for (const [method, url] of [['GET', '/api/mobile/status'], ['GET', '/api/mobile/devices'], ['POST', '/api/mobile/devices'], ['PATCH', `/api/mobile/devices/${deviceId}`], ['DELETE', `/api/mobile/devices/${deviceId}`], ['POST', `/api/mobile/devices/${deviceId}/seen`]] as const) {
      assert.equal((await call(method, url)).statusCode, 401, `${method} ${url}`);
    }
  });

  it('notes that a phone is in use, without a token it cannot', async () => {
    const seen = await call('POST', `/api/mobile/devices/${deviceId}/seen`, alice);
    assert.equal(seen.statusCode, 204);
    const lastSeen = (await call('GET', '/api/mobile/devices', alice)).json<{ devices: DeviceBody[] }>().devices[0]?.lastSeenAt ?? 0;
    assert.ok(Date.now() - lastSeen < 5_000, 'the phone is marked as in use now');
    const noToken = test.app.inject({ method: 'POST', url: `/api/mobile/devices/${deviceId}/seen`, headers: { host: HOST, cookie: alice.cookie } });
    assert.equal((await noToken).statusCode, 403);
  });

  it('removes a phone and records that', async () => {
    const removed = await call('DELETE', `/api/mobile/devices/${deviceId}`, alice);
    assert.equal(removed.statusCode, 204);
    assert.equal((await call('GET', '/api/mobile/devices', alice)).json<{ devices: unknown[] }>().devices.length, 0);
    assert.equal((await call('DELETE', `/api/mobile/devices/${deviceId}`, alice)).statusCode, 404);
    const log = await call('GET', '/api/security/signins', alice);
    assert.deepEqual(log.json<{ actions: { kind: string }[] }>().actions.map((action) => action.kind).filter((kind) => kind.startsWith('device_')), ['device_removed', 'device_added']);
    assert.equal(mobile?.devices.pushTargets(GOOD_USER).length, 0, 'its token went with it');
  });

  it('removes the phones of a session that signs out, and only of that session', async () => {
    const phoneSession = await signIn(test, GOOD_USER, GOOD_PASSWORD);
    const webSession = await signIn(test, GOOD_USER, GOOD_PASSWORD);
    const first = await call('POST', '/api/mobile/devices', phoneSession, { ...BODY, pushToken: 'd'.repeat(64), deviceName: 'Phone A' });
    const other = await call('POST', '/api/mobile/devices', webSession, { ...BODY, pushToken: 'e'.repeat(64), deviceName: 'Phone B' });
    assert.equal(first.statusCode, 201);
    assert.equal(other.statusCode, 201);
    assert.equal((await call('POST', '/api/auth/logout', phoneSession)).statusCode, 204);
    const left = (await call('GET', '/api/mobile/devices', webSession)).json<{ devices: DeviceBody[] }>().devices;
    assert.deepEqual(left.map((device) => device.name), ['Phone B']);
    assert.equal(mobile?.devices.pushTargets(GOOD_USER).length, 1);
    const log = await call('GET', '/api/security/signins', webSession);
    assert.equal(log.json<{ actions: { kind: string }[] }>().actions.filter((action) => action.kind === 'device_removed').length >= 2, true);
  });

  it('removes the phone of a session that is signed out from the Security centre', async () => {
    const phoneSession = await signIn(test, GOOD_USER, GOOD_PASSWORD);
    const webSession = await signIn(test, GOOD_USER, GOOD_PASSWORD);
    const made = await call('POST', '/api/mobile/devices', phoneSession, { ...BODY, pushToken: 'f'.repeat(64), deviceName: 'Phone C' });
    assert.equal(made.statusCode, 201);
    const sessions = (await call('GET', '/api/security/sessions', webSession)).json<{ sessions: { label: string; current: boolean }[] }>().sessions;
    const phoneId = phoneSession.cookie.slice('wm_sid='.length);
    const label = sessionLabel(SECRET, phoneId);
    assert.ok(sessions.some((entry) => entry.label === label));
    assert.equal((await call('DELETE', `/api/security/sessions/${label}`, webSession)).statusCode, 200);
    const names = (await call('GET', '/api/mobile/devices', webSession)).json<{ devices: DeviceBody[] }>().devices.map((device) => device.name);
    assert.equal(names.includes('Phone C'), false);

    const again = await signIn(test, GOOD_USER, GOOD_PASSWORD);
    assert.equal((await call('POST', '/api/mobile/devices', again, { ...BODY, pushToken: '0'.repeat(64), deviceName: 'Phone D' })).statusCode, 201);
    assert.equal((await call('POST', '/api/security/sessions/revoke-others', webSession)).statusCode, 200);
    assert.equal((await call('GET', '/api/mobile/devices', webSession)).json<{ devices: DeviceBody[] }>().devices.some((device) => device.name === 'Phone D'), false);
  });

  it('keeps a limit of ten phones per account, and a limit of registrations per hour', async () => {
    const user = 'limit@example.test';
    const session = second(user);
    for (let index = 0; index < 10; index += 1) {
      const made = await call('POST', '/api/mobile/devices', session, { ...BODY, pushToken: `${index.toString(16).padStart(2, '0')}${'1'.repeat(62)}`, deviceName: `Phone ${index}` });
      assert.equal(made.statusCode, 201, made.body);
    }
    const over = await call('POST', '/api/mobile/devices', session, { ...BODY, pushToken: '2'.repeat(64) });
    assert.equal(over.statusCode, 409);
    assert.equal(over.json<{ error: string }>().error, 'device_limit');
    for (let attempt = 0; attempt < 9; attempt += 1) assert.equal((await call('POST', '/api/mobile/devices', session, { ...BODY, pushToken: '2'.repeat(64) })).statusCode, 409);
    const tooMany = await call('POST', '/api/mobile/devices', session, { ...BODY, pushToken: '2'.repeat(64) });
    assert.equal(tooMany.statusCode, 429);
    assert.equal(tooMany.json<{ error: string }>().error, 'too_many_requests');
    assert.ok(tooMany.headers['retry-after']);
  });

  it('answers a client that hammers a route with the app\'s own rate limit', async () => {
    const session = second('rate@example.test');
    let limited = 0;
    for (let attempt = 0; attempt < 125; attempt += 1) {
      const response = await test.app.inject({ method: 'GET', url: '/api/mobile/devices', remoteAddress: '203.0.113.99', headers: { host: HOST, cookie: session.cookie } });
      if (response.statusCode === 429) {
        limited += 1;
        assert.equal(response.json<{ error: string }>().error, 'rate_limited');
      }
    }
    assert.ok(limited >= 1);
  });

  it('shows the status with push switched off', async () => {
    const status = (await call('GET', '/api/mobile/status', mallory)).json<{ registry: boolean; push: { state: string; ios: string; android: string }; watch: unknown; devices: number; maxDevices: number }>();
    assert.equal(status.registry, true);
    assert.equal(status.push.state, 'off');
    assert.equal(status.push.ios, 'unconfigured');
    assert.equal(status.watch, null);
    assert.equal(status.maxDevices, 10);
    assert.equal(status.devices, 1, "only this account's phones are counted");
  });
});

describe('the status route', () => {
  it('works without a registry, and says there is none', async () => {
    const test = await startApp();
    try {
      const session = await signIn(test);
      const status = await test.app.inject({ method: 'GET', url: '/api/mobile/status', headers: { cookie: session.cookie } });
      assert.equal(status.statusCode, 200);
      assert.equal(status.json<{ registry: boolean }>().registry, false);
      assert.equal(status.json<{ push: { state: string } }>().push.state, 'off');
      const list = await test.app.inject({ method: 'GET', url: '/api/mobile/devices', headers: { cookie: session.cookie } });
      assert.equal(list.statusCode, 404);
      const info = await test.app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie: session.cookie } });
      assert.equal(info.json<{ mobileDevices: boolean }>().mobileDevices, false);
    } finally {
      await test.close();
    }
  });

  it('says push was asked for but no provider is set up, and that nothing is sent', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'mobile-status-'));
    const test = await startApp({
      MOBILE_DEVICE_STORE_PATH: path.join(root, 'devices.json'),
      MOBILE_PUSH_ENABLED: 'true',
      SCHEDULED_SEND_ENABLED: 'true',
      SCHEDULE_STORE_PATH: path.join(root, 'queue'),
      SMTP_HOST: '127.0.0.1',
      IMAP_HOST: '127.0.0.1',
    });
    try {
      const session = await signIn(test);
      const status = (await test.app.inject({ method: 'GET', url: '/api/mobile/status', headers: { cookie: session.cookie } })).json<{ push: { state: string }; watch: unknown }>();
      assert.equal(status.push.state, 'no_provider');
      assert.equal(status.watch, null);
    } finally {
      await test.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('shows what is configured and what is watched when push is on', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'mobile-status-'));
    const crypto = ScheduleCrypto.fromEnvironment({ encryptionKey: undefined, sessionSecret: SECRET });
    const devices = await DeviceStore.open({ path: path.join(root, 'devices.json'), crypto });
    const provider: PushProvider = { send: () => Promise.resolve({ kind: 'delivered' }), close: () => Promise.resolve() };
    const clock = new ManualClock();
    let built: Mobile | undefined;
    const test = await startApp(
      {},
      {
        mobile: (_config, audit, throttle) => {
          const dispatcher = new PushDispatcher({ store: devices, providers: { ios: provider }, audit, clock });
          const worker = new ChangeWorker({
            store: devices,
            credentials: { info: () => undefined, password: () => undefined, markImapRejected: () => Promise.resolve() },
            mail: { status: () => Promise.reject(new Error('unused')), preview: () => Promise.resolve(undefined), watch: () => Promise.reject(new Error('unused')) },
            dav: { collections: () => Promise.resolve([]), changes: () => Promise.reject(new Error('unused')) },
            notifier: dispatcher,
            throttle,
            clock,
            limits: { maxImapConnections: 4, maxConcurrentPolls: 1 },
          });
          built = { devices, dispatcher, worker, resume: undefined, sessionEnded: () => Promise.resolve(), start: () => undefined, stop: () => Promise.resolve() };
          return built;
        },
      },
    );
    try {
      const session = await signIn(test);
      const status = (await test.app.inject({ method: 'GET', url: '/api/mobile/status', headers: { cookie: session.cookie } })).json<{
        push: { state: string; ios: string; android: string };
        watch: { backgroundAccess: string; mail: { watching: string }; calendar: { watching: boolean }; contacts: { lastChangeAt: number | null } };
      }>();
      assert.equal(status.push.ios, 'ready');
      assert.equal(status.push.android, 'unconfigured');
      assert.equal(status.watch.backgroundAccess, 'missing');
      assert.equal(status.watch.mail.watching, 'off');
      assert.equal(status.watch.contacts.lastChangeAt, null);
      assert.ok(built);
    } finally {
      await test.close();
      await devices.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
