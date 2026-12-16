/**
 * The whole path, with the real adapters against fake servers: a phone registers through the API, the watcher holds the inbox open
 * over IMAP and reads calendars over DAV, and what changes reaches the fake Apple and Google push servers as a small, private push.
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { startFakeDav, type FakeDav } from '../dev/fake-dav.ts';
import { startFakeImap, type FakeImap } from '../dev/fake-mail.ts';
import { startFakeApns, startFakeFcm, type FakeApns, type FakeFcm } from '../dev/fake-push.ts';
import { csrfToken } from '../server/csrf.ts';
import { createMobile, type Mobile } from '../server/mobile-setup.ts';
import { DEFAULT_WATCH_TIMING, type WatchTiming } from '../server/mobile-watch.ts';
import { DEFAULT_DISPATCH_LIMITS } from '../server/mobile-push.ts';
import { ScheduleCrypto } from '../server/schedule-crypto.ts';
import { ScheduleStore } from '../server/schedule-store.ts';
import { GOOD_USER, SECRET, signIn, startApp, type TestApp } from './helpers.ts';

const APP_PASSWORD = 'app-password-for-the-watcher';
const OTHER_USER = 'bob@example.test';
const SUBJECT = 'Salary review, strictly confidential';
const SENDER_NAME = 'Dana Boss';
const IOS_TOKEN = '1a'.repeat(32);
const ANDROID_TOKEN = 'fcm-device-token-0123456789:APA91b_integration';
const BUNDLE = 'com.example.mail';
const PROJECT = 'astral-test-project';

const FAST: WatchTiming = {
  ...DEFAULT_WATCH_TIMING,
  mailPollMs: 300,
  davActiveMs: 250,
  davIdleMs: 500,
  reconcileMs: 400,
  backoffBaseMs: 100,
  backoffMaxMs: 300,
  jitter: 0.1,
  burstMs: 80,
  authRetryMs: 150,
  startSpreadMs: 200,
};
const QUICK = { ...DEFAULT_DISPATCH_LIMITS, alertGapMs: 150, silentGapMs: 150, maxAttempts: 3, providerPauseMs: 500 };

const message = (from: string, subject: string): string =>
  `From: ${from}\r\nTo: ${GOOD_USER}\r\nSubject: ${subject}\r\nMessage-ID: <${Math.random().toString(16).slice(2)}@example.test>\r\nDate: Mon, 14 Nov 2026 10:00:00 +0000\r\n\r\nThe body of the message.\r\n`;

/** Waits for a condition, polling quickly, and fails with `what` when the deadline passes. */
async function until(what: string, condition: () => boolean, deadlineMs = 6_000): Promise<void> {
  const end = Date.now() + deadlineMs;
  while (!condition()) {
    if (Date.now() > end) assert.fail(`timed out waiting for: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

/** A short pause to show that something does NOT happen. The condition waits above are what make the tests fast. */
const quiet = (ms = 450): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface Signed {
  readonly cookie: string;
  readonly csrf: string;
}

describe('push, end to end', () => {
  let root: string;
  let test: TestApp;
  let mobile: Mobile | undefined;
  let imap: FakeImap;
  let dav: FakeDav;
  let apns: FakeApns;
  let fcm: FakeFcm;
  let store: ScheduleStore;
  let session: Signed;
  let sourceAddress = 0;
  let acceptedPassword = APP_PASSWORD;
  const logs: string[] = [];

  before(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'mobile-integration-'));
    const apnsKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const fcmKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
    apns = await startFakeApns({ keyId: 'ABC123DEFG', teamId: 'TEAM123456', bundleId: BUNDLE, publicKey: apnsKeys.publicKey });
    fcm = await startFakeFcm({ projectId: PROJECT, clientEmail: 'push@astral-test-project.iam.gserviceaccount.com', publicKey: fcmKeys.publicKey });
    imap = await startFakeImap({ authenticate: (user, password) => [GOOD_USER, OTHER_USER].includes(user) && password === acceptedPassword, folders: ['INBOX'] });
    dav = await startFakeDav({ authenticate: (user, password) => ([GOOD_USER, OTHER_USER].includes(user) && password === acceptedPassword ? 'ok' : 'denied') });
    dav.addCollection(GOOD_USER, 'Calendar', 'personal');
    dav.addCollection(GOOD_USER, 'Contacts', 'personal');
    dav.addCollection(OTHER_USER, 'Calendar', 'personal');

    const serviceAccount = JSON.stringify({
      type: 'service_account',
      project_id: PROJECT,
      private_key: fcmKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }),
      client_email: 'push@astral-test-project.iam.gserviceaccount.com',
      token_uri: fcm.tokenUri,
    });
    test = await startApp(
      {
        MOBILE_DEVICE_STORE_PATH: path.join(root, 'devices.json'),
        MOBILE_PUSH_ENABLED: 'true',
        SCHEDULED_SEND_ENABLED: 'true',
        SCHEDULE_STORE_PATH: path.join(root, 'queue'),
        SMTP_HOST: '127.0.0.1',
        IMAP_HOST: '127.0.0.1',
        APNS_KEY_ID: 'ABC123DEFG',
        APNS_TEAM_ID: 'TEAM123456',
        APNS_BUNDLE_ID: BUNDLE,
        APNS_KEY: apnsKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }),
        FCM_SERVICE_ACCOUNT_JSON: serviceAccount,
        LOGIN_MAX_FAILURES_PER_USER: '50',
        LOGIN_MAX_FAILURES_PER_IP: '50',
        LOGIN_MAX_FAILURES_GLOBAL: '60',
      },
      {
        mobile: async (config, audit, throttle, sogo) => {
          store = await ScheduleStore.open({
            directory: path.join(root, 'queue'),
            crypto: ScheduleCrypto.fromEnvironment({ encryptionKey: undefined, sessionSecret: SECRET }),
            limits: { maxPendingPerUser: 5, maxPendingTotal: 50, maxMessageBytes: 1_000_000, maxTotalBytes: 10_000_000 },
          });
          await store.putCredential(GOOD_USER, APP_PASSWORD, 'ok');
          await store.putCredential(OTHER_USER, APP_PASSWORD, 'ok');
          mobile = await createMobile(
            { ...config, mailcowOrigin: dav.url },
            { store },
            throttle,
            audit,
            sogo,
            { info: (fields, text) => void logs.push(`${text} ${JSON.stringify(fields)}`), warn: (fields, text) => void logs.push(`${text} ${JSON.stringify(fields)}`) },
            {
              imap: { host: '127.0.0.1', port: imap.port, security: 'none', rejectUnauthorized: true, connectTimeoutMs: 2000 },
              apnsOrigin: apns.origin,
              fcmEndpoint: fcm.endpoint,
              timing: FAST,
              dispatch: QUICK,
            },
          );
          return mobile;
        },
        logger: { level: 'info', stream: { write: (line) => void logs.push(line) } },
      },
    );
    mobile?.start();
    session = await signIn(test);
  });
  after(async () => {
    await test.close();
    await mobile?.stop();
    await Promise.all([imap.close(), dav.close(), apns.close(), fcm.close()]);
    await rm(root, { recursive: true, force: true });
  });

  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, who: Signed, payload?: unknown) => {
    sourceAddress += 1;
    return test.app.inject({
      method,
      url,
      remoteAddress: `198.51.${100 + (sourceAddress >> 8)}.${sourceAddress & 255}`,
      headers: { cookie: who.cookie, 'x-csrf-token': who.csrf },
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });
  };
  const phone = { platform: 'ios', pushToken: IOS_TOKEN, appVersion: '1.0.0', deviceName: 'Test iPhone', locale: 'en-GB', timeZone: 'UTC', capabilities: ['silent-push'] } as const;
  let deviceId = '';
  const pushes = (): number => apns.requests.length;
  /** Delivers once the inbox is held open: a connection that is between two commands is told about new mail only when it idles again. */
  const deliver = async (from: string, subject: string, times = 1): Promise<void> => {
    await until('the inbox to be held open', () => imap.idling() === 1);
    for (let index = 0; index < times; index += 1) imap.deliver('INBOX', message(from, subject));
  };

  it('holds one IDLE connection for the person as soon as a phone registers', async () => {
    const made = await call('POST', '/api/mobile/devices', session, phone);
    assert.equal(made.statusCode, 201, made.body);
    deviceId = made.json<{ device: { id: string } }>().device.id;
    await until('the inbox to be held open', () => imap.idling() === 1);
    await quiet();
    assert.equal(imap.idling(), 1, 'one connection, not one per device or per check');
  });

  it('sends a generic alert for new mail, with no sender, subject or text in it', async () => {
    await deliver(`${SENDER_NAME} <dana@example.test>`, SUBJECT);
    await until('the alert', () => pushes() === 1);
    const [request] = apns.requests;
    assert.equal(request?.token, IOS_TOKEN);
    assert.equal(request?.jwtVerified, true);
    assert.equal(request?.headers['apns-push-type'], 'alert');
    assert.equal(request?.headers['apns-topic'], BUNDLE);
    assert.equal(request?.headers['apns-collapse-id'], 'mail');
    const body = JSON.stringify(request?.body);
    assert.doesNotMatch(body, /Salary|Dana|dana@|body of the message/);
    assert.deepEqual(request?.body, { aps: { alert: { title: 'New mail' }, sound: 'default', 'thread-id': 'mail', 'content-available': 1 }, v: 1, sync: 'mail', count: 1 });
  });

  it('merges a burst of new mail into one more push, with the count', async () => {
    await deliver('Someone <someone@example.test>', 'Burst', 3);
    await until('the merged push', () => pushes() === 2);
    await quiet();
    assert.equal(pushes(), 2);
    assert.equal((apns.requests[1]?.body as { count: number }).count, 3);
  });

  it('tells the phone about a calendar change with a silent update that carries a count only', async () => {
    dav.change(GOOD_USER, 'Calendar', 'personal', { added: 2, modified: 1 });
    await until('the calendar push', () => apns.requests.some((request) => (request.body as { sync?: string }).sync === 'calendar'));
    const request = apns.requests.find((entry) => (entry.body as { sync?: string }).sync === 'calendar');
    assert.equal(request?.headers['apns-push-type'], 'background');
    assert.equal(request?.headers['apns-priority'], '5');
    assert.deepEqual(request?.body, { aps: { 'content-available': 1 }, v: 1, sync: 'calendar', count: 3 });
    assert.equal(dav.requests.every((entry) => entry.method === 'PROPFIND' || entry.method === 'REPORT'), true, 'no event or contact was ever fetched');
  });

  it('tells the phone about a changed address book, and reads a message marked read elsewhere as a silent update', async () => {
    dav.change(GOOD_USER, 'Contacts', 'personal', { removed: 1 });
    await until('the contacts push', () => apns.requests.some((request) => (request.body as { sync?: string }).sync === 'contacts'));
    const before = pushes();
    imap.mailboxes.setFlags('INBOX', 1, ['\\Seen']);
    await until('the silent mail update', () => pushes() > before);
    const update = apns.requests.at(-1);
    assert.equal(update?.headers['apns-push-type'], 'background');
    assert.deepEqual(update?.body, { aps: { 'content-available': 1 }, v: 1, sync: 'mail' });
  });

  it('shows the sender and subject only after the phone opts in', async () => {
    const changed = await call('PATCH', `/api/mobile/devices/${deviceId}`, session, { notifications: { showSenderAndSubject: true } });
    assert.equal(changed.statusCode, 200);
    await quiet(250);
    const before = pushes();
    await deliver(`${SENDER_NAME} <dana@example.test>`, SUBJECT);
    await until('the push with content', () => pushes() > before);
    const request = apns.requests.at(-1);
    assert.deepEqual((request?.body as { aps: { alert: unknown } }).aps.alert, { title: SENDER_NAME, body: SUBJECT });
    assert.doesNotMatch(JSON.stringify(request?.body), /body of the message/, 'never the text of the message');
  });

  it('keeps the alert quiet during the phone\'s quiet hours', async () => {
    await call('PATCH', `/api/mobile/devices/${deviceId}`, session, { notifications: { quietHours: { enabled: true, start: '00:00', end: '23:59' } } });
    await quiet(250);
    const before = pushes();
    await deliver(`${SENDER_NAME} <dana@example.test>`, SUBJECT);
    await until('the quiet push', () => pushes() > before);
    const request = apns.requests.at(-1);
    assert.equal(request?.headers['apns-push-type'], 'background');
    assert.doesNotMatch(JSON.stringify(request?.body), /Salary|Dana/);
    await call('PATCH', `/api/mobile/devices/${deviceId}`, session, { notifications: { quietHours: { enabled: false }, showSenderAndSubject: false } });
  });

  it('pushes to an Android phone through FCM, with an OAuth token it fetched once', async () => {
    const made = await call('POST', '/api/mobile/devices', session, { ...phone, platform: 'android', pushToken: ANDROID_TOKEN, deviceName: 'Test Pixel' });
    assert.equal(made.statusCode, 201, made.body);
    await quiet(250);
    await deliver('Someone <someone@example.test>', 'Hello');
    await until('the FCM push', () => fcm.requests.length >= 1);
    const sent = (fcm.requests[0]?.body as { message: { token: string; data: Record<string, string>; android: { priority: string; notification?: { title: string; body?: string; channel_id: string } } } }).message;
    assert.equal(sent.token, ANDROID_TOKEN);
    assert.deepEqual(sent.data, { v: '1', sync: 'mail', count: '1' });
    assert.equal(sent.android.priority, 'HIGH');
    assert.deepEqual(sent.android.notification, { title: 'New mail', channel_id: 'mail', tag: 'mail' });
    assert.equal(fcm.tokenCalls, 1);
  });

  it('shows the owner what is watched, without anything secret', async () => {
    const status = (await call('GET', '/api/mobile/status', session)).json<{
      push: { state: string; ios: string; android: string };
      watch: { backgroundAccess: string; mail: { watching: string; state: string; lastChangeAt: number }; calendar: { watching: boolean; state: string }; contacts: { watching: boolean } };
    }>();
    assert.equal(status.push.state, 'ready');
    assert.equal(status.push.ios, 'ready');
    assert.equal(status.push.android, 'ready');
    assert.equal(status.watch.backgroundAccess, 'ready');
    assert.equal(status.watch.mail.watching, 'idle');
    assert.equal(status.watch.mail.state, 'ok');
    assert.ok(status.watch.mail.lastChangeAt > 0);
    assert.equal(status.watch.calendar.watching, true);
    assert.equal(status.watch.calendar.state, 'ok');
    const text = JSON.stringify(status);
    for (const secret of [APP_PASSWORD, IOS_TOKEN, ANDROID_TOKEN]) assert.equal(text.includes(secret), false);
  });

  it('tells only the person whose calendar changed', async () => {
    const bob = test.sessions.create({ username: OTHER_USER, displayName: 'Bob', cookies: new Map() });
    const bobs: Signed = { cookie: `wm_sid=${bob.id}`, csrf: csrfToken(SECRET, bob.id) };
    const made = await call('POST', '/api/mobile/devices', bobs, { ...phone, pushToken: '3c'.repeat(32), deviceName: 'Bob iPhone', notifications: { mail: 'off' } });
    assert.equal(made.statusCode, 201, made.body);
    await quiet(500);
    const alices = apns.requests.length;
    dav.change(OTHER_USER, 'Calendar', 'personal', { added: 5 });
    await until('bob\'s push', () => apns.requests.some((request) => request.token === '3c'.repeat(32)));
    await quiet(500);
    const forBob = apns.requests.filter((request) => request.token === '3c'.repeat(32));
    assert.deepEqual(forBob.map((request) => request.body), [{ aps: { 'content-available': 1 }, v: 1, sync: 'calendar', count: 5 }]);
    assert.equal(apns.requests.length, alices + 1, 'nothing went to anyone else');
    assert.equal((await call('DELETE', `/api/mobile/devices/${made.json<{ device: { id: string } }>().device.id}`, bobs)).statusCode, 204);
  });

  it('forgets a token that Apple says is no longer valid, and records it in the security log', async () => {
    apns.behavior.tokens.set(IOS_TOKEN, { status: 410, reason: 'Unregistered', timestamp: 1_700_000_000_000 });
    await deliver('Someone <someone@example.test>', 'Gone phone');
    await until('the token to be dropped', () => mobile?.devices.get(GOOD_USER, deviceId)?.push === 'none');
    await until('the event to be recorded', () => test.audit.actions(GOOD_USER).some((action) => action.kind === 'device_token_dropped'));
    const log = (await call('GET', '/api/security/signins', session)).json<{ actions: { kind: string }[] }>();
    assert.ok(log.actions.some((action) => action.kind === 'device_token_dropped'));
    apns.behavior.tokens.delete(IOS_TOKEN);
  });

  it('stops watching and sending when the phones sign out, and holds nothing open', async () => {
    const phones = mobile?.devices.list(GOOD_USER) ?? [];
    for (const device of phones) assert.equal((await call('DELETE', `/api/mobile/devices/${device.id}`, session)).statusCode, 204);
    await until('the IDLE connection to close', () => imap.idling() === 0);
    const before = pushes() + fcm.requests.length;
    imap.deliver('INBOX', message('Someone <someone@example.test>', 'After sign-out'));
    dav.change(GOOD_USER, 'Calendar', 'personal', { added: 1 });
    await quiet(700);
    assert.equal(pushes() + fcm.requests.length, before);
    assert.equal(imap.connections(), 0);
  });

  it('keeps the push token out of every log line', () => {
    assert.ok(logs.length > 0);
    for (const secret of [IOS_TOKEN, ANDROID_TOKEN, APP_PASSWORD]) assert.equal(logs.join('\n').includes(secret), false);
  });

  it('stops asking when the server refuses the app password, and remembers it', async () => {
    const made = await call('POST', '/api/mobile/devices', session, { ...phone, pushToken: '2b'.repeat(32), deviceName: 'Second iPhone' });
    assert.equal(made.statusCode, 201);
    await until('the inbox to be held open again', () => imap.idling() === 1);
    acceptedPassword = 'something-else';
    imap.dropIdlers();
    await until('the credential to be marked', () => store.credential(GOOD_USER)?.imap === 'rejected', 8_000);
    const attempts = imap.authAttempts.length;
    await quiet(900);
    assert.equal(imap.authAttempts.length, attempts, 'nothing asks again');
    assert.equal(store.credential(GOOD_USER)?.rejected, false, 'scheduled send is not touched: only the IMAP state is');
    await until('calendar access to be marked refused', () => mobile?.devices.davDeniedFor(GOOD_USER) !== undefined);
    const status = (await call('GET', '/api/mobile/status', session)).json<{ watch: { mail: { state: string }; calendar: { state: string } } }>();
    assert.equal(status.watch.mail.state, 'needs_attention');
    assert.equal(status.watch.calendar.state, 'needs_access');
  });
});
