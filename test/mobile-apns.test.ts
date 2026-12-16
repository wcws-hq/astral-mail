import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { startFakeApns, type FakeApns } from '../dev/fake-push.ts';
import { ApnsProvider } from '../server/mobile-apns.ts';
import type { ApnsConfig } from '../server/mobile-config.ts';
import type { PushMessage } from '../server/mobile-push.ts';

const KEY_ID = 'ABC1234567';
const TEAM_ID = 'TEAM123456';
const BUNDLE_ID = 'org.example.astral';
const DEVICE = 'ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12';
const START_MS = Date.UTC(2026, 10, 15, 12, 0, 0);
const MINUTE_MS = 60_000;

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const KEY_PEM = privateKey.export({ type: 'pkcs8', format: 'pem' });

const silent: PushMessage = { hint: 'mail', mode: 'silent', count: 3, alert: undefined, ttlSeconds: 900 };

async function withApns(run: (context: { fake: FakeApns; provider: ApnsProvider; clock: { now: number } }) => Promise<void>, timeoutMs = 2_000): Promise<void> {
  const clock = { now: START_MS };
  const fake = await startFakeApns({ keyId: KEY_ID, teamId: TEAM_ID, bundleId: BUNDLE_ID, publicKey, now: () => clock.now });
  const config: ApnsConfig = { keyId: KEY_ID, teamId: TEAM_ID, bundleId: BUNDLE_ID, key: KEY_PEM, environment: 'sandbox' };
  const provider = new ApnsProvider({ config, origin: fake.origin, now: () => clock.now, timeoutMs });
  try {
    await run({ fake, provider, clock });
  } finally {
    await provider.close();
    await fake.close();
  }
}

function lastRequest(fake: FakeApns) {
  const request = fake.requests.at(-1);
  assert.ok(request);
  return request;
}

test('a silent push is a background notification with only content-available', async () => {
  await withApns(async ({ fake, provider }) => {
    assert.deepEqual(await provider.send(DEVICE, silent), { kind: 'delivered' });
    const request = lastRequest(fake);
    assert.equal(request.token, DEVICE);
    assert.equal(request.jwtVerified, true);
    assert.equal(request.headers[':method'], 'POST');
    assert.equal(request.headers['apns-push-type'], 'background');
    assert.equal(request.headers['apns-priority'], '5');
    assert.equal(request.headers['apns-topic'], BUNDLE_ID);
    assert.equal(request.headers['apns-collapse-id'], 'mail');
    assert.equal(request.headers['apns-expiration'], String(START_MS / 1000 + 900));
    assert.deepEqual(request.body, { aps: { 'content-available': 1 }, v: 1, sync: 'mail', count: 3 });
  });
});

test('an alert push has the alert, priority 10 and a thread id', async () => {
  await withApns(async ({ fake, provider }) => {
    const message: PushMessage = { hint: 'calendar', mode: 'alert', count: undefined, alert: { title: 'Meeting', body: 'At noon' }, ttlSeconds: 60 };
    assert.deepEqual(await provider.send(DEVICE, message), { kind: 'delivered' });
    const request = lastRequest(fake);
    assert.equal(request.headers['apns-push-type'], 'alert');
    assert.equal(request.headers['apns-priority'], '10');
    assert.equal(request.headers['apns-collapse-id'], 'calendar');
    const body = request.body as { aps: Record<string, unknown>; sync: string; count?: number };
    assert.deepEqual(body.aps.alert, { title: 'Meeting', body: 'At noon' });
    assert.equal(body.aps['thread-id'], 'calendar');
    assert.equal(body.sync, 'calendar');
    assert.equal('count' in body, false);
  });
});

test('a generic alert carries a title and no message text', async () => {
  await withApns(async ({ fake, provider }) => {
    const message: PushMessage = { hint: 'mail', mode: 'alert', count: 1, alert: { title: 'New mail', body: undefined }, ttlSeconds: 60 };
    assert.deepEqual(await provider.send(DEVICE, message), { kind: 'delivered' });
    const body = lastRequest(fake).body as { aps: { alert: Record<string, unknown> } };
    assert.deepEqual(Object.keys(body.aps.alert), ['title']);
  });
});

test('the provider token is verified, reused, and created again after 50 minutes', async () => {
  await withApns(async ({ fake, provider, clock }) => {
    await provider.send(DEVICE, silent);
    clock.now += 49 * MINUTE_MS;
    await provider.send(DEVICE, silent);
    clock.now += 2 * MINUTE_MS;
    await provider.send(DEVICE, silent);
    const [first, second, third] = fake.requests;
    assert.ok(first && second && third);
    assert.deepEqual(fake.requests.map((request) => request.jwtVerified), [true, true, true]);
    assert.equal(first.headers.authorization, second.headers.authorization);
    assert.notEqual(second.headers.authorization, third.headers.authorization);
  });
});

test('one HTTP/2 session serves several sends and is opened again after the server drops it', async () => {
  await withApns(async ({ fake, provider }) => {
    for (let i = 0; i < 3; i += 1) assert.deepEqual(await provider.send(DEVICE, silent), { kind: 'delivered' });
    assert.equal(fake.sessions, 1);
    fake.dropSessions();
    let outcome = await provider.send(DEVICE, silent);
    for (let attempt = 0; outcome.kind !== 'delivered' && attempt < 50; attempt += 1) {
      await sleep(10);
      outcome = await provider.send(DEVICE, silent);
    }
    assert.deepEqual(outcome, { kind: 'delivered' });
    assert.equal(fake.sessions, 2);
  });
});

test('answers that name a dead token are invalid_token', async () => {
  await withApns(async ({ fake, provider }) => {
    for (const [status, reason] of [[410, 'Unregistered'], [400, 'BadDeviceToken'], [400, 'DeviceTokenNotForTopic']] as const) {
      fake.behavior.tokens.set(DEVICE, { status, reason, timestamp: 1 });
      assert.deepEqual(await provider.send(DEVICE, silent), { kind: 'invalid_token' }, reason);
    }
  });
});

test('429 and 5xx are retries', async () => {
  await withApns(async ({ fake, provider }) => {
    fake.behavior.next.push({ status: 429, reason: 'TooManyRequests' }, { status: 503, reason: 'ServiceUnavailable' }, { status: 500, reason: 'InternalServerError' });
    const tooMany = await provider.send(DEVICE, silent);
    assert.equal(tooMany.kind, 'retry');
    assert.ok(tooMany.kind === 'retry' && tooMany.afterMs !== undefined && tooMany.afterMs > 0);
    assert.equal((await provider.send(DEVICE, silent)).kind, 'retry');
    assert.equal((await provider.send(DEVICE, silent)).kind, 'retry');
    assert.deepEqual(await provider.send(DEVICE, silent), { kind: 'delivered' });
  });
});

test('403 InvalidProviderToken is misconfigured', async () => {
  await withApns(async ({ fake, provider }) => {
    fake.behavior.next.push({ status: 403, reason: 'InvalidProviderToken' });
    assert.deepEqual(await provider.send(DEVICE, silent), { kind: 'misconfigured', reason: 'InvalidProviderToken' });
  });
});

test('a provider token the fake does not accept is refused with 403', async () => {
  const clock = { now: START_MS };
  const other = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const fake = await startFakeApns({ keyId: KEY_ID, teamId: TEAM_ID, bundleId: BUNDLE_ID, publicKey: other.publicKey, now: () => clock.now });
  const config: ApnsConfig = { keyId: KEY_ID, teamId: TEAM_ID, bundleId: BUNDLE_ID, key: KEY_PEM, environment: 'production' };
  const provider = new ApnsProvider({ config, origin: fake.origin, now: () => clock.now, timeoutMs: 2_000 });
  try {
    assert.deepEqual(await provider.send(DEVICE, silent), { kind: 'misconfigured', reason: 'InvalidProviderToken' });
    assert.equal(lastRequest(fake).jwtVerified, false);
  } finally {
    await provider.close();
    await fake.close();
  }
});

test('403 ExpiredProviderToken refreshes an old token and asks for a retry', async () => {
  await withApns(async ({ fake, provider, clock }) => {
    await provider.send(DEVICE, silent);
    clock.now += 25 * MINUTE_MS;
    fake.behavior.next.push({ status: 403, reason: 'ExpiredProviderToken' });
    assert.deepEqual(await provider.send(DEVICE, silent), { kind: 'retry', afterMs: 0, reason: 'ExpiredProviderToken' });
    assert.deepEqual(await provider.send(DEVICE, silent), { kind: 'delivered' });
    const [first, , third] = fake.requests;
    assert.ok(first && third);
    assert.notEqual(first.headers.authorization, third.headers.authorization);
  });
});

test('403 ExpiredProviderToken on a young token is misconfigured', async () => {
  await withApns(async ({ fake, provider, clock }) => {
    await provider.send(DEVICE, silent);
    clock.now += 5 * MINUTE_MS;
    fake.behavior.next.push({ status: 403, reason: 'ExpiredProviderToken' });
    assert.deepEqual(await provider.send(DEVICE, silent), { kind: 'misconfigured', reason: 'ExpiredProviderToken' });
  });
});

test('a topic the fake does not know is misconfigured', async () => {
  await withApns(async ({ fake, provider }) => {
    fake.behavior.next.push({ status: 400, reason: 'BadTopic' });
    assert.deepEqual(await provider.send(DEVICE, silent), { kind: 'misconfigured', reason: 'BadTopic' });
  });
});

test('413 and other 400 answers are rejected', async () => {
  await withApns(async ({ fake, provider }) => {
    fake.behavior.next.push({ status: 413, reason: 'PayloadTooLarge' }, { status: 400, reason: 'BadExpirationDate' });
    assert.deepEqual(await provider.send(DEVICE, silent), { kind: 'rejected', reason: 'PayloadTooLarge' });
    assert.deepEqual(await provider.send(DEVICE, silent), { kind: 'rejected', reason: 'BadExpirationDate' });
  });
});

test('a payload over 4096 bytes is rejected without a request', async () => {
  await withApns(async ({ fake, provider }) => {
    const message: PushMessage = { hint: 'mail', mode: 'alert', count: 1, alert: { title: 'x', body: 'y'.repeat(5_000) }, ttlSeconds: 60 };
    assert.deepEqual(await provider.send(DEVICE, message), { kind: 'rejected', reason: 'payload_too_large' });
    assert.equal(fake.requests.length, 0);
  });
});

test('an answer that never comes is a retry after the timeout', async () => {
  await withApns(async ({ fake, provider }) => {
    fake.behavior.next.push({ status: 200, delayMs: 10_000 });
    assert.deepEqual(await provider.send(DEVICE, silent), { kind: 'retry', afterMs: undefined, reason: 'unreachable' });
    assert.deepEqual(await provider.send(DEVICE, silent), { kind: 'delivered' });
  }, 100);
});

test('close resolves with and without a session', async () => {
  await withApns(async ({ provider }) => {
    await provider.close();
    await provider.send(DEVICE, silent);
    await provider.close();
    await provider.close();
  });
});
