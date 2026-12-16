import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import { SignInLog, UNKNOWN_CLIENT } from '../server/audit.ts';
import { sessionLabel } from '../server/audit-routes.ts';
import { csrfToken } from '../server/csrf.ts';
import { ResumeService, type JarState, type KeepaliveTiming } from '../server/mobile-resume.ts';
import { ABSOLUTE_RESUME_DAYS, ResumeStore } from '../server/mobile-resume-store.ts';
import { createMobile, type Mobile } from '../server/mobile-setup.ts';
import { ScheduleCrypto } from '../server/schedule-crypto.ts';
import { SessionStore, type Session } from '../server/sessions.ts';
import { FROM_PAGE, GOOD_PASSWORD, GOOD_USER, SECRET, startApp, type TestApp } from './helpers.ts';
import { IOS_TOKEN, ManualClock, phone, settle, tempStore } from './mobile-helpers.ts';

const DAY = 86_400_000;
const MINUTE = 60_000;
const KEY = Buffer.alloc(32, 5).toString('base64');
const OTHER_KEY = Buffer.alloc(32, 6).toString('base64');
const ALICE = 'alice@example.test';
const BOB = 'bob@example.test';
const COOKIE_VALUE = 'jar-cookie-value-0123456789';
const HOST = 'mail.example.test';
const noop = { info: () => undefined, warn: () => undefined };
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;

const crypto = (key = KEY): ScheduleCrypto => ScheduleCrypto.fromEnvironment({ encryptionKey: key, sessionSecret: SECRET });

describe('stored phone sessions: the service', () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
  });

  const rig = async (options: { days?: number; timing?: KeepaliveTiming } = {}) => {
    const clock = new ManualClock();
    const files = await tempStore();
    const directory = await mkdtemp(path.join(os.tmpdir(), 'mobile-resume-'));
    const file = path.join(directory, 'resume.json');
    const devices = await files.open(() => clock.now());
    const store = await ResumeStore.open({ path: file, crypto: crypto(), now: () => clock.now() });
    const audit = await SignInLog.open({ secret: SECRET });
    const sessions = new SessionStore({ idleMs: 1e12, maxMs: 1e12 });
    const probe = { state: 'alive' as JarState, calls: [] as { user: string; at: number }[], inFlight: 0, maxInFlight: 0, hold: undefined as Promise<void> | undefined };
    const service = new ResumeService({
      store,
      probe: async (user) => {
        probe.calls.push({ user, at: clock.now() });
        probe.inFlight += 1;
        probe.maxInFlight = Math.max(probe.maxInFlight, probe.inFlight);
        await probe.hold;
        probe.inFlight -= 1;
        return probe.state;
      },
      devices,
      audit,
      clock,
      days: options.days ?? 30,
      random: () => 0.5,
      ...(options.timing ? { timing: options.timing } : {}),
    });
    cleanups.push(async () => {
      await service.stop();
      await devices.close();
      await files.cleanup();
      await rm(directory, { recursive: true, force: true });
    });
    const enroll = async (owner = ALICE, token = IOS_TOKEN): Promise<{ deviceId: string; session: Session; deviceToken: string; expiresAt: number }> => {
      const made = await devices.register(owner, phone({ pushToken: token }));
      assert.ok(made.ok);
      const session = sessions.create({ username: owner, displayName: 'Alice', cookies: new Map([['MCSESSID', COOKIE_VALUE]]) });
      const result = await service.enable(session, made.device.id, UNKNOWN_CLIENT);
      assert.equal(result.kind, 'ok');
      assert.ok(result.kind === 'ok');
      return { deviceId: made.device.id, session, deviceToken: result.deviceToken, expiresAt: result.expiresAt };
    };
    return { clock, devices, store, audit, service, probe, file, enroll };
  };

  it('gives one-time tokens, stores only their hash, and keeps the jar sealed', async () => {
    const { clock, store, file, enroll } = await rig();
    const { deviceToken, expiresAt, deviceId } = await enroll();
    assert.match(deviceToken, TOKEN_FORMAT);
    assert.equal(expiresAt, clock.now() + 30 * DAY);
    assert.equal(store.untilFor(ALICE, deviceId), expiresAt);
    assert.equal(store.untilFor(BOB, deviceId), null, 'not for another account');
    const text = await readFile(file, 'utf8');
    for (const secret of [deviceToken, COOKIE_VALUE, 'MCSESSID']) assert.equal(text.includes(secret), false, 'nothing readable in the file');
    assert.equal((await stat(file)).mode & 0o777, 0o600);
  });

  it('resumes with the token, rotates it, and slides the expiry', async () => {
    const { clock, service, enroll, probe } = await rig();
    const { deviceId, deviceToken } = await enroll();
    await clock.advance(10 * DAY);
    const result = await service.resume(deviceId, deviceToken);
    assert.equal(result.kind, 'ok');
    assert.ok(result.kind === 'ok');
    assert.notEqual(result.deviceToken, deviceToken);
    assert.match(result.deviceToken, TOKEN_FORMAT);
    assert.equal(result.expiresAt, clock.now() + 30 * DAY);
    assert.equal(result.owner, ALICE);
    assert.equal(result.jar.get('MCSESSID'), COOKIE_VALUE);
    assert.equal(probe.calls.filter((call) => call.user === ALICE).length >= 1, true, 'one cheap request showed the session is alive');
    const again = await service.resume(deviceId, result.deviceToken);
    assert.equal(again.kind, 'ok');
  });

  it('treats an earlier token used again as theft: the phone is removed, the record deleted, the owner told', async () => {
    const { service, enroll, store, devices, audit } = await rig();
    const { deviceId, deviceToken } = await enroll();
    const first = await service.resume(deviceId, deviceToken);
    assert.ok(first.kind === 'ok');
    assert.deepEqual(await service.resume(deviceId, deviceToken), { kind: 'invalid' });
    assert.equal(devices.get(ALICE, deviceId), undefined, 'the phone is gone');
    assert.equal(store.size, 0);
    assert.deepEqual(await service.resume(deviceId, first.deviceToken), { kind: 'invalid' }, 'the newer token does not work either');
    assert.ok(audit.actions(ALICE).some((action) => action.kind === 'device_resume_reuse'));
  });

  it('refuses wrong, unknown and unrelated tokens without changing anything', async () => {
    const { service, enroll, store } = await rig();
    const { deviceId, deviceToken } = await enroll();
    const other = await enroll(BOB, 'b'.repeat(64));
    for (const [id, token] of [
      [deviceId, 'A'.repeat(43)],
      [deviceId, other.deviceToken],
      ['Z'.repeat(22), deviceToken],
      [other.deviceId, deviceToken],
    ] as const) assert.deepEqual(await service.resume(id, token), { kind: 'invalid' });
    assert.equal(store.size, 2);
    assert.equal((await service.resume(deviceId, deviceToken)).kind, 'ok', 'the right token still works');
  });

  it('ends at the expiry, and never lasts longer than 180 days however often it is used', async () => {
    const { clock, service, enroll, store } = await rig();
    const first = await enroll();
    await clock.advance(31 * DAY);
    assert.deepEqual(await service.resume(first.deviceId, first.deviceToken), { kind: 'expired' });
    assert.equal(store.size, 0, 'the record is deleted');

    const second = await enroll(ALICE, 'c'.repeat(64));
    let token = second.deviceToken;
    let last = 0;
    for (let step = 0; step < 6; step += 1) {
      await clock.advance(29 * DAY);
      const result = await service.resume(second.deviceId, token);
      assert.ok(result.kind === 'ok', `use ${step}`);
      token = result.deviceToken;
      last = result.expiresAt;
    }
    assert.ok(last <= second.expiresAt - 30 * DAY + ABSOLUTE_RESUME_DAYS * DAY, 'the sliding period never passes the 180 day cap');
    await clock.advance(29 * DAY);
    assert.deepEqual(await service.resume(second.deviceId, token), { kind: 'expired' });
  });

  it('says the session ended when mailcow no longer knows it, and says nothing is changed when mailcow cannot be asked', async () => {
    const { service, enroll, probe, store } = await rig();
    const { deviceId, deviceToken } = await enroll();
    probe.state = 'unavailable';
    assert.deepEqual(await service.resume(deviceId, deviceToken), { kind: 'unavailable' });
    assert.equal(store.size, 1);
    probe.state = 'dead';
    assert.deepEqual(await service.resume(deviceId, deviceToken), { kind: 'expired' });
    assert.equal(store.size, 0, 'the stored jar is deleted');
    probe.state = 'alive';
    assert.deepEqual(await service.resume(deviceId, deviceToken), { kind: 'invalid' });
  });

  it('turning it on again replaces the token without calling the old one theft', async () => {
    const { service, enroll, devices } = await rig();
    const first = await enroll();
    const again = await service.enable(first.session, first.deviceId, UNKNOWN_CLIENT);
    assert.ok(again.kind === 'ok');
    assert.deepEqual(await service.resume(first.deviceId, first.deviceToken), { kind: 'invalid' });
    assert.ok(devices.get(ALICE, first.deviceId), 'the phone is still registered');
    assert.equal((await service.resume(first.deviceId, again.deviceToken)).kind, 'ok');
    assert.deepEqual(await service.enable(first.session, 'Q'.repeat(22), UNKNOWN_CLIENT), { kind: 'no_device' });
    assert.deepEqual(await service.enable({ ...first.session, username: BOB }, first.deviceId, UNKNOWN_CLIENT), { kind: 'no_device' }, 'not another account\'s phone');
  });

  it('deletes the record when its phone is removed from the registry, and when revoked', async () => {
    const { service, enroll, devices, store } = await rig();
    const one = await enroll();
    const two = await enroll(ALICE, 'd'.repeat(64));
    await devices.remove(ALICE, one.deviceId);
    await service.sync();
    assert.equal(store.untilFor(ALICE, one.deviceId), null);
    assert.equal(store.untilFor(ALICE, two.deviceId) === null, false);
    assert.equal(await service.revoke(two.deviceId), true);
    assert.equal(store.size, 0);
    assert.equal(await service.revoke(two.deviceId), false);
  });

  describe('keepalive', () => {
    const timing: KeepaliveTiming = { everyMs: 20 * MINUTE, jitter: 0.25, backoffBaseMs: MINUTE, backoffMaxMs: 8 * MINUTE };

    it('has no timer while nobody stays signed in, and one request about every 20 minutes for each phone that does', async () => {
      const { clock, service, enroll, probe } = await rig({ timing });
      service.start();
      assert.equal(clock.pending, 0);
      await enroll();
      assert.ok(clock.pending > 0);
      await clock.advance(61 * MINUTE);
      assert.equal(probe.calls.length, 3);
      assert.deepEqual(probe.calls.map((call) => call.at - (probe.calls[0]?.at ?? 0)), [0, 20 * MINUTE, 40 * MINUTE]);
      await service.stop();
      assert.equal(clock.pending, 0, 'stopping leaves no timer');
      await clock.advance(120 * MINUTE);
      assert.equal(probe.calls.length, 3);
    });

    it('writes down a cookie mailcow renewed, and nothing when nothing changed', async () => {
      const { clock, service, enroll, store, file, probe } = await rig({ timing });
      service.start();
      const { session, deviceId } = await enroll();
      await clock.advance(21 * MINUTE);
      const before = await readFile(file, 'utf8');
      session.cookies.set('MCSESSID', 'renewed-cookie-value-9876543210');
      await clock.advance(20 * MINUTE);
      await store.idle();
      assert.notEqual(await readFile(file, 'utf8'), before);
      assert.equal(probe.calls.length >= 2, true);
      const reopened = await ResumeStore.open({ path: file, crypto: crypto(), now: () => clock.now() });
      assert.equal(reopened.list().find((entry) => entry.deviceId === deviceId)?.jar.get('MCSESSID'), 'renewed-cookie-value-9876543210');
      assert.equal(await store.saveIfChanged(deviceId), false);
    });

    it('drops the record when mailcow ended the session, and when the period ran out', async () => {
      const { clock, service, enroll, store, probe } = await rig({ timing, days: 1 });
      service.start();
      await enroll();
      probe.state = 'dead';
      await clock.advance(21 * MINUTE);
      assert.equal(store.size, 0);

      probe.state = 'alive';
      await enroll(ALICE, 'e'.repeat(64));
      await clock.advance(2 * DAY);
      assert.equal(store.size, 0, 'expired');
      assert.equal(clock.pending, 0);
    });

    it('backs off when mailcow cannot be reached, without dropping the record', async () => {
      const { clock, service, enroll, store, probe } = await rig({ timing });
      service.start();
      await enroll();
      probe.state = 'unavailable';
      await clock.advance(60 * MINUTE);
      const gaps = probe.calls.slice(1).map((call, index) => call.at - (probe.calls[index]?.at ?? 0));
      assert.deepEqual(gaps.slice(0, 5), [MINUTE, 2 * MINUTE, 4 * MINUTE, 8 * MINUTE, 8 * MINUTE], 'the wait doubles up to its limit');
      assert.equal(store.size, 1);
      probe.state = 'alive';
      await clock.advance(30 * MINUTE);
      assert.equal(store.size, 1);
    });

    it('runs only a few requests at once', async () => {
      const { clock, service, enroll, probe } = await rig({ timing });
      for (let index = 0; index < 5; index += 1) await enroll(ALICE, `${index}f`.repeat(32).slice(0, 64));
      service.start();
      let release: () => void = () => undefined;
      probe.hold = new Promise((resolve) => {
        release = resolve;
      });
      await clock.advance(25 * MINUTE);
      assert.ok(probe.maxInFlight <= 2, `${probe.maxInFlight} at once`);
      release();
      await clock.advance(25 * MINUTE);
      assert.ok(probe.calls.length >= 5);
      await settle();
    });
  });
});

describe('stored phone sessions: the file', () => {
  let directory: string;
  before(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'mobile-resume-file-'));
  });
  after(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('survives a restart, and is useless with another key, on another account or tampered with', async () => {
    const file = path.join(directory, 'one.json');
    const clock = new ManualClock();
    const store = await ResumeStore.open({ path: file, crypto: crypto(), now: () => clock.now() });
    const jar = new Map([['MCSESSID', COOKIE_VALUE], ['Other', 'x']]);
    const made = await store.enable(ALICE, 'D'.repeat(22), jar, 'Alice', 30);
    assert.ok(made);
    const reopened = await ResumeStore.open({ path: file, crypto: crypto(), now: () => clock.now() });
    const checked = reopened.check('D'.repeat(22), made.token);
    assert.ok(checked.kind === 'ok');
    assert.deepEqual([...checked.jar], [...jar]);
    assert.equal(checked.displayName, 'Alice');

    assert.equal((await ResumeStore.open({ path: file, crypto: crypto(OTHER_KEY), now: () => clock.now() })).size, 0, 'another key opens nothing');
    const text = await readFile(file, 'utf8');
    const moved = path.join(directory, 'moved.json');
    await writeFile(moved, text.replace(`"${ALICE}"`, `"${BOB}"`));
    assert.equal((await ResumeStore.open({ path: moved, crypto: crypto(), now: () => clock.now() })).size, 0, 'a record moved to another account cannot be opened');
    const broken = path.join(directory, 'broken.json');
    await writeFile(broken, '{"version":1,"records":{"x":1}}');
    await assert.rejects(ResumeStore.open({ path: broken, crypto: crypto() }), /MOBILE_RESUME_STORE_PATH/);
    assert.equal(await readFile(broken, 'utf8'), '{"version":1,"records":{"x":1}}', 'a damaged file is not overwritten');
  });

  it('drops a record that has run out when it is read', async () => {
    const file = path.join(directory, 'two.json');
    const clock = new ManualClock();
    const store = await ResumeStore.open({ path: file, crypto: crypto(), now: () => clock.now() });
    await store.enable(ALICE, 'E'.repeat(22), new Map([['a', 'b']]), 'Alice', 1);
    await clock.advance(2 * DAY);
    assert.equal((await ResumeStore.open({ path: file, crypto: crypto(), now: () => clock.now() })).size, 0);
  });
});

describe('staying signed in over HTTP', () => {
  let root: string;
  let test: TestApp;
  let mobile: Mobile | undefined;
  let clock: ManualClock;
  let sourceAddress = 0;
  const lines: string[] = [];

  before(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'mobile-resume-http-'));
    clock = new ManualClock();
    test = await startApp(
      {
        MOBILE_DEVICE_STORE_PATH: path.join(root, 'devices.json'),
        MOBILE_RESUME_STORE_PATH: path.join(root, 'resume.json'),
        MOBILE_RESUME_ENCRYPTION_KEY: KEY,
        LOGIN_MAX_FAILURES_PER_USER: '50',
        LOGIN_MAX_FAILURES_PER_IP: '50',
        LOGIN_MAX_FAILURES_GLOBAL: '60',
      },
      {
        mobile: async (config, audit, throttle, sogo) => {
          mobile = await createMobile(config, undefined, throttle, audit, sogo, noop, { resumeClock: clock });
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

  const from = (): string => {
    sourceAddress += 1;
    return `198.51.${100 + (sourceAddress >> 8)}.${sourceAddress & 255}`;
  };
  interface Signed {
    readonly cookie: string;
    readonly csrf: string;
  }
  const call = (method: 'GET' | 'POST' | 'DELETE', url: string, who?: Signed, payload?: unknown, address = from()) =>
    test.app.inject({
      method,
      url,
      remoteAddress: address,
      headers: { host: HOST, ...(who ? { cookie: who.cookie, 'x-csrf-token': who.csrf } : {}) },
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });
  const resume = (payload: unknown, address = from()) => call('POST', '/api/mobile/session/resume', undefined, payload, address);

  /** Signs in from an address of its own, so the sign-in route's rate limit does not answer. */
  const login = async (): Promise<Signed> => {
    const response = await test.app.inject({ method: 'POST', url: '/api/auth/login', remoteAddress: from(), payload: { username: GOOD_USER, password: GOOD_PASSWORD } });
    const set = response.cookies[0];
    assert.equal(response.statusCode, 200, response.body);
    return { cookie: `${set?.name ?? ''}=${set?.value ?? ''}`, csrf: response.json<{ csrfToken: string }>().csrfToken };
  };
  let counter = 0;
  /** A signed-in session with one registered phone that stays signed in. */
  const enrolled = async (): Promise<{ session: Signed; deviceId: string; deviceToken: string }> => {
    counter += 1;
    const session = await login();
    const made = await call('POST', '/api/mobile/devices', session, { platform: 'ios', pushToken: `${counter.toString(16).padStart(2, '0')}${'9'.repeat(62)}`, appVersion: '1.0.0', deviceName: `Phone ${counter}`, locale: 'en-GB', timeZone: 'UTC', capabilities: [] });
    assert.equal(made.statusCode, 201, made.body);
    const deviceId = made.json<{ device: { id: string } }>().device.id;
    const stay = await call('POST', `/api/mobile/devices/${deviceId}/stay-signed-in`, session);
    assert.equal(stay.statusCode, 200, stay.body);
    return { session, deviceId, deviceToken: stay.json<{ deviceToken: string }>().deviceToken };
  };

  it('answers stay-signed-in with a token and a date, and the list shows the date', async () => {
    const { session, deviceId } = await enrolled();
    const stay = await call('POST', `/api/mobile/devices/${deviceId}/stay-signed-in`, session);
    const body = stay.json<{ deviceToken: string; expiresAt: number }>();
    assert.deepEqual(Object.keys(body).sort(), ['deviceToken', 'expiresAt']);
    assert.match(body.deviceToken, TOKEN_FORMAT);
    assert.equal(body.expiresAt, clock.now() + 30 * DAY);
    const list = await call('GET', '/api/mobile/devices', session);
    assert.equal(list.json<{ devices: { id: string; staysSignedInUntil: number | null }[] }>().devices.find((device) => device.id === deviceId)?.staysSignedInUntil, body.expiresAt);
    assert.equal((await call('GET', '/api/mobile/status', session)).json<{ staySignedIn: boolean }>().staySignedIn, true);
  });

  it('needs a session, the CSRF token and a phone of the account', async () => {
    const { session, deviceId } = await enrolled();
    assert.equal((await call('POST', `/api/mobile/devices/${deviceId}/stay-signed-in`)).statusCode, 401);
    const noToken = await test.app.inject({ method: 'POST', url: `/api/mobile/devices/${deviceId}/stay-signed-in`, headers: { host: HOST, cookie: session.cookie } });
    assert.equal(noToken.statusCode, 403);
    const bob = test.sessions.create({ username: BOB, displayName: 'Bob', cookies: new Map() });
    const bobs = { cookie: `wm_sid=${bob.id}`, csrf: csrfToken(SECRET, bob.id) };
    assert.equal((await call('POST', `/api/mobile/devices/${deviceId}/stay-signed-in`, bobs)).statusCode, 404);
    assert.equal((await call('POST', `/api/mobile/devices/${'Q'.repeat(22)}/stay-signed-in`, session)).statusCode, 404);
    assert.equal((await call('POST', `/api/mobile/devices/${deviceId}/stay-signed-in`, session, { extra: 1 })).statusCode, 400);
  });

  it('resumes without a cookie: a new session with the standard cookie and CSRF token, a new device token and a working mailcow session', async () => {
    const { deviceId, deviceToken } = await enrolled();
    const response = await resume({ deviceId, deviceToken });
    assert.equal(response.statusCode, 200, response.body);
    const body = response.json<{ csrfToken: string; deviceToken: string; expiresAt: number }>();
    assert.deepEqual(Object.keys(body).sort(), ['csrfToken', 'deviceToken', 'expiresAt']);
    assert.notEqual(body.deviceToken, deviceToken);
    assert.equal(body.expiresAt, clock.now() + 30 * DAY);
    const set = response.cookies[0];
    assert.equal(set?.name, 'wm_sid');
    assert.equal(set?.httpOnly, true);
    assert.equal(set?.sameSite, 'Strict');
    assert.ok((set?.maxAge ?? 0) > 0);
    const resumed = { cookie: `wm_sid=${set?.value ?? ''}`, csrf: body.csrfToken };
    const info = await call('GET', '/api/auth/session', resumed);
    assert.equal(info.statusCode, 200);
    assert.equal(info.json<{ username: string; csrfToken: string }>().username, GOOD_USER);
    assert.equal(info.json<{ csrfToken: string }>().csrfToken, body.csrfToken, 'the same token login would have given');
    const seen = await call('POST', `/api/mobile/devices/${deviceId}/seen`, resumed);
    assert.equal(seen.statusCode, 204, 'a change with that token passes the CSRF guard');
    const proxied = await test.app.inject({ method: 'GET', url: '/api/sogo/me/Mail/0/view', headers: { host: HOST, cookie: resumed.cookie, ...FROM_PAGE } });
    assert.equal(proxied.statusCode, 200, 'the stored mailcow session works');
    assert.equal(test.upstream.mailcow.sessionCount >= 1, true);
  });

  it('ties the phone to its new session: signing that session out removes the phone and the stored session', async () => {
    const { deviceId, deviceToken } = await enrolled();
    const body = (await resume({ deviceId, deviceToken })).json<{ csrfToken: string; deviceToken: string }>();
    const response = await resume({ deviceId, deviceToken: body.deviceToken });
    const next = response.json<{ csrfToken: string }>();
    const resumed = { cookie: `wm_sid=${response.cookies[0]?.value ?? ''}`, csrf: next.csrfToken };
    assert.equal((await call('POST', '/api/auth/logout', resumed)).statusCode, 204);
    assert.equal(mobile?.devices.get(GOOD_USER, deviceId), undefined);
    assert.equal(mobile?.resume?.stayUntil(GOOD_USER, deviceId), null);
  });

  it('refuses a token used twice, removes the phone and deletes the stored session', async () => {
    const { session, deviceId, deviceToken } = await enrolled();
    const first = await resume({ deviceId, deviceToken });
    assert.equal(first.statusCode, 200);
    const second = await resume({ deviceId, deviceToken });
    assert.equal(second.statusCode, 401);
    assert.deepEqual(Object.keys(second.json<Record<string, string>>()).sort(), ['code', 'error', 'message', 'requestId']);
    assert.equal(second.json<{ code: string }>().code, 'invalid_token');
    assert.equal(second.cookies.length, 0);
    const list = await call('GET', '/api/mobile/devices', session);
    assert.equal(list.json<{ devices: { id: string }[] }>().devices.some((device) => device.id === deviceId), false);
    const newer = first.json<{ deviceToken: string }>().deviceToken;
    assert.equal((await resume({ deviceId, deviceToken: newer })).statusCode, 401);
    const log = await call('GET', '/api/security/signins', session);
    assert.ok(log.json<{ actions: { kind: string }[] }>().actions.some((action) => action.kind === 'device_resume_reuse'));
    assert.ok(log.json<{ actions: { kind: string }[] }>().actions.some((action) => action.kind === 'device_resume_enabled'));
  });

  it('answers a wrong token, an unknown phone and a malformed body with the same 401', async () => {
    const { deviceId } = await enrolled();
    for (const payload of [
      { deviceId, deviceToken: 'A'.repeat(43) },
      { deviceId: 'Z'.repeat(22), deviceToken: 'A'.repeat(43) },
      { deviceId, deviceToken: 'short' },
      { deviceId },
      {},
      { deviceId, deviceToken: 'A'.repeat(43), extra: true },
    ]) {
      const response = await resume(payload);
      assert.equal(response.statusCode, 401, JSON.stringify(payload));
      assert.equal(response.json<{ code: string }>().code, 'invalid_token');
    }
  });

  it('says session_expired when mailcow ended the session, and again for the same phone no longer', async () => {
    const { deviceId, deviceToken } = await enrolled();
    test.upstream.mailcow.revokeAll();
    const response = await resume({ deviceId, deviceToken });
    assert.equal(response.statusCode, 401);
    assert.equal(response.json<{ code: string }>().code, 'session_expired');
    assert.equal(mobile?.resume?.stayUntil(GOOD_USER, deviceId), null, 'the stored session is deleted');
    assert.equal((await resume({ deviceId, deviceToken })).json<{ code: string }>().code, 'invalid_token');
    assert.ok(mobile?.devices.get(GOOD_USER, deviceId), 'the phone itself stays registered');
  });

  it('says session_expired when the period has run out', async () => {
    const { deviceId, deviceToken } = await enrolled();
    await clock.advance(31 * DAY);
    const response = await resume({ deviceId, deviceToken });
    assert.equal(response.statusCode, 401);
    assert.equal(response.json<{ code: string }>().code, 'session_expired');
  });

  it('limits the tries per phone and client, per client, and per minute', async () => {
    const { deviceId, deviceToken } = await enrolled();
    const address = '203.0.113.50';
    for (let attempt = 0; attempt < 5; attempt += 1) assert.equal((await resume({ deviceId, deviceToken: 'A'.repeat(43) }, address)).statusCode, 401);
    const limited = await resume({ deviceId, deviceToken }, address);
    assert.equal(limited.statusCode, 429, 'even the right token waits once the budget is spent');
    assert.ok(limited.headers['retry-after']);
    assert.equal((await resume({ deviceId, deviceToken }, '203.0.113.51')).statusCode, 200, 'another client is not held back');

    const byClient = '203.0.113.60';
    let blocked = false;
    for (let attempt = 0; attempt < 12 && !blocked; attempt += 1) blocked = (await resume({ deviceId: `${attempt.toString().padStart(2, '0')}${'x'.repeat(20)}`, deviceToken: 'A'.repeat(43) }, byClient)).statusCode === 429;
    assert.equal(blocked, true, 'the route has its own per-minute limit');
  });

  it('refuses a browser: cross-site and other-origin requests', async () => {
    const { deviceId, deviceToken } = await enrolled();
    for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { origin: 'https://evil.example' }]) {
      const response = await test.app.inject({ method: 'POST', url: '/api/mobile/session/resume', remoteAddress: from(), headers: { host: HOST, ...headers }, payload: { deviceId, deviceToken } });
      assert.equal(response.statusCode, 403);
    }
    assert.equal((await resume({ deviceId, deviceToken })).statusCode, 200, 'the token was not spent');
  });

  it('forgets the stored session when the phone is removed, from the app or from the Security centre', async () => {
    const { session, deviceId, deviceToken } = await enrolled();
    assert.equal((await call('DELETE', `/api/mobile/devices/${deviceId}`, session)).statusCode, 204);
    assert.equal(mobile?.resume?.stayUntil(GOOD_USER, deviceId), null);
    assert.equal((await resume({ deviceId, deviceToken })).json<{ code: string }>().code, 'invalid_token');
  });

  it('forgets the stored session when the registering session signs out or is ended from the Security centre', async () => {
    const one = await enrolled();
    assert.equal((await call('POST', '/api/auth/logout', one.session)).statusCode, 204);
    assert.equal(mobile?.resume?.stayUntil(GOOD_USER, one.deviceId), null);
    assert.equal((await resume({ deviceId: one.deviceId, deviceToken: one.deviceToken })).statusCode, 401);

    const two = await enrolled();
    const web = await login();
    const id = two.session.cookie.slice('wm_sid='.length);
    assert.equal((await call('DELETE', `/api/security/sessions/${sessionLabel(SECRET, id)}`, web)).statusCode, 200);
    assert.equal(mobile?.resume?.stayUntil(GOOD_USER, two.deviceId), null);
  });

  it('keeps the mailbox password, the tokens and the cookies out of the file, the answers and the log', async () => {
    const { deviceId, deviceToken } = await enrolled();
    const response = await resume({ deviceId, deviceToken });
    const text = await readFile(path.join(root, 'resume.json'), 'utf8');
    const cookieValues = [...test.sessions.forUser(GOOD_USER).flatMap((entry) => [...entry.cookies.values()])];
    assert.ok(cookieValues.length > 0);
    for (const secret of [GOOD_PASSWORD, deviceToken, response.json<{ deviceToken: string }>().deviceToken, ...cookieValues]) {
      assert.equal(text.includes(secret), false, 'not in the file');
      assert.equal(lines.join('\n').includes(secret), false, 'not in the log');
    }
    assert.equal(response.body.includes(GOOD_PASSWORD), false);
    for (const cookie of cookieValues) assert.equal(response.body.includes(cookie), false);
  });
});
