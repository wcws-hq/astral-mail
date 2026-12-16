import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { startFakeFcm, type FakeFcm } from '../dev/fake-push.ts';
import type { FcmConfig } from '../server/mobile-config.ts';
import { FcmProvider } from '../server/mobile-fcm.ts';
import type { PushMessage, PushOutcome } from '../server/mobile-push.ts';

const PROJECT_ID = 'astral-test';
const CLIENT_EMAIL = 'push@astral-test.iam.gserviceaccount.com';
const DEVICE = 'fcm-device-token-1234567890:APA91bSECRETSECRETSECRET';
const START_MS = Date.UTC(2026, 10, 15, 12, 0, 0);
const SECOND_MS = 1_000;

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const KEY_PEM = privateKey.export({ type: 'pkcs8', format: 'pem' });

const silent: PushMessage = { hint: 'mail', mode: 'silent', count: 3, alert: undefined, ttlSeconds: 900 };

interface Context {
  readonly fake: FakeFcm;
  readonly provider: FcmProvider;
  readonly clock: { now: number };
}

async function withFcm(run: (context: Context) => Promise<void>, timeoutMs = 2_000): Promise<void> {
  const clock = { now: START_MS };
  const fake = await startFakeFcm({ projectId: PROJECT_ID, clientEmail: CLIENT_EMAIL, publicKey, now: () => clock.now });
  const config: FcmConfig = { projectId: PROJECT_ID, clientEmail: CLIENT_EMAIL, privateKey: KEY_PEM, privateKeyId: 'key-1', tokenUri: fake.tokenUri };
  const provider = new FcmProvider({ config, endpoint: fake.endpoint, now: () => clock.now, timeoutMs });
  try {
    await run({ fake, provider, clock });
  } finally {
    await provider.close();
    await fake.close();
  }
}

function lastMessage(fake: FakeFcm): { token: string; data: Record<string, unknown>; android: Record<string, unknown> } {
  const request = fake.requests.at(-1);
  assert.ok(request);
  return (request.body as { message: { token: string; data: Record<string, unknown>; android: Record<string, unknown> } }).message;
}

function assertNoLeak(outcome: PushOutcome, fake: FakeFcm): void {
  const text = JSON.stringify(outcome);
  assert.equal(text.includes(DEVICE), false);
  assert.equal(text.includes('ya29'), false);
  assert.equal(text.includes('fake error'), false);
  assert.equal(text.includes('Invalid JWT'), false);
  assert.equal(text.includes(fake.tokenUri), false);
}

test('the OAuth exchange is verified by the fake and the message is accepted', async () => {
  await withFcm(async ({ fake, provider }) => {
    assert.deepEqual(await provider.send(DEVICE, silent), { kind: 'delivered' });
    assert.equal(fake.tokenCalls, 1);
    const request = fake.requests[0];
    assert.ok(request);
    assert.match(request.authorization ?? '', /^Bearer ya29\.[0-9a-f]+$/);
  });
});

test('a service account the fake does not trust gets oauth_http_400 as misconfigured', async () => {
  await withFcm(async ({ fake }) => {
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const config: FcmConfig = { projectId: PROJECT_ID, clientEmail: CLIENT_EMAIL, privateKey: other.privateKey.export({ type: 'pkcs8', format: 'pem' }), privateKeyId: undefined, tokenUri: fake.tokenUri };
    const stranger = new FcmProvider({ config, endpoint: fake.endpoint, timeoutMs: 2_000 });
    assert.deepEqual(await stranger.send(DEVICE, silent), { kind: 'misconfigured', reason: 'oauth_http_400' });
    assert.equal(fake.requests.length, 0);
  });
});

test('the access token is cached, shared by parallel sends and renewed near expiry', async () => {
  await withFcm(async ({ fake, provider, clock }) => {
    const outcomes = await Promise.all(Array.from({ length: 6 }, () => provider.send(DEVICE, silent)));
    assert.deepEqual(outcomes.map((outcome) => outcome.kind), Array.from({ length: 6 }, () => 'delivered'));
    assert.equal(fake.tokenCalls, 1);
    clock.now += 3_000 * SECOND_MS;
    await provider.send(DEVICE, silent);
    assert.equal(fake.tokenCalls, 1);
    clock.now += 560 * SECOND_MS;
    assert.deepEqual(await provider.send(DEVICE, silent), { kind: 'delivered' });
    assert.equal(fake.tokenCalls, 2);
    const first = fake.requests[0];
    const last = fake.requests.at(-1);
    assert.ok(first && last);
    assert.notEqual(first.authorization, last.authorization);
  });
});

test('a short lived access token is renewed after it expires', async () => {
  await withFcm(async ({ fake, provider, clock }) => {
    fake.behavior.expiresInS = 300;
    await provider.send(DEVICE, silent);
    clock.now += 100 * SECOND_MS;
    await provider.send(DEVICE, silent);
    assert.equal(fake.tokenCalls, 1);
    clock.now += 150 * SECOND_MS;
    assert.deepEqual(await provider.send(DEVICE, silent), { kind: 'delivered' });
    assert.equal(fake.tokenCalls, 2);
  });
});

test('a silent message is data only with normal priority, a collapse key and a ttl', async () => {
  await withFcm(async ({ fake, provider }) => {
    await provider.send(DEVICE, silent);
    const message = lastMessage(fake);
    assert.equal(message.token, DEVICE);
    assert.deepEqual(message.data, { v: '1', sync: 'mail', count: '3' });
    assert.deepEqual(message.android, { priority: 'NORMAL', collapse_key: 'mail', ttl: '900s' });
  });
});

test('an alert message has a notification, high priority and only string data', async () => {
  await withFcm(async ({ fake, provider }) => {
    const alert: PushMessage = { hint: 'calendar', mode: 'alert', count: undefined, alert: { title: 'Meeting', body: 'At noon' }, ttlSeconds: 60 };
    assert.deepEqual(await provider.send(DEVICE, alert), { kind: 'delivered' });
    const message = lastMessage(fake);
    assert.deepEqual(message.android, {
      priority: 'HIGH',
      collapse_key: 'calendar',
      ttl: '60s',
      notification: { title: 'Meeting', body: 'At noon', channel_id: 'calendar', tag: 'calendar' },
    });
    assert.deepEqual(message.data, { v: '1', sync: 'calendar' });
    assert.ok(Object.values(message.data).every((value) => typeof value === 'string'));
  });
});

test('a generic alert carries a title and no message text', async () => {
  await withFcm(async ({ fake, provider }) => {
    const alert: PushMessage = { hint: 'mail', mode: 'alert', count: 1, alert: { title: 'New mail', body: undefined }, ttlSeconds: 60 };
    await provider.send(DEVICE, alert);
    const { notification } = lastMessage(fake).android as { notification: Record<string, unknown> };
    assert.deepEqual(Object.keys(notification).sort(), ['channel_id', 'tag', 'title']);
  });
});

test('answers that name a dead token are invalid_token', async () => {
  await withFcm(async ({ fake, provider }) => {
    for (const reply of [
      { status: 404, errorCode: 'UNREGISTERED' },
      { status: 403, errorCode: 'SENDER_ID_MISMATCH' },
      { status: 400, tokenViolation: true },
    ]) {
      fake.behavior.tokens.set(DEVICE, reply);
      assert.deepEqual(await provider.send(DEVICE, silent), { kind: 'invalid_token' }, JSON.stringify(reply));
    }
  });
});

test('another 400 is rejected with a short code', async () => {
  await withFcm(async ({ fake, provider }) => {
    fake.behavior.next.push({ status: 400 });
    const outcome = await provider.send(DEVICE, silent);
    assert.deepEqual(outcome, { kind: 'rejected', reason: 'INVALID_ARGUMENT' });
    assertNoLeak(outcome, fake);
  });
});

test('401 refreshes the access token once, and a second 401 on a fresh token is misconfigured', async () => {
  await withFcm(async ({ fake, provider, clock }) => {
    await provider.send(DEVICE, silent);
    clock.now += 60 * SECOND_MS;
    fake.revokeTokens();
    assert.deepEqual(await provider.send(DEVICE, silent), { kind: 'retry', afterMs: 0, reason: 'access_token_refused' });
    assert.deepEqual(await provider.send(DEVICE, silent), { kind: 'delivered' });
    assert.equal(fake.tokenCalls, 2);
    fake.behavior.next.push({ status: 401 });
    const outcome = await provider.send(DEVICE, silent);
    assert.deepEqual(outcome, { kind: 'misconfigured', reason: 'UNAUTHENTICATED' });
    assertNoLeak(outcome, fake);
  });
});

test('403 PERMISSION_DENIED is misconfigured', async () => {
  await withFcm(async ({ fake, provider }) => {
    fake.behavior.next.push({ status: 403 });
    const outcome = await provider.send(DEVICE, silent);
    assert.deepEqual(outcome, { kind: 'misconfigured', reason: 'PERMISSION_DENIED' });
    assertNoLeak(outcome, fake);
  });
});

test('429 honours Retry-After and otherwise waits a minute', async () => {
  await withFcm(async ({ fake, provider }) => {
    fake.behavior.next.push({ status: 429, errorCode: 'QUOTA_EXCEEDED', retryAfter: '7' }, { status: 429, errorCode: 'QUOTA_EXCEEDED' });
    assert.deepEqual(await provider.send(DEVICE, silent), { kind: 'retry', afterMs: 7_000, reason: 'QUOTA_EXCEEDED' });
    assert.deepEqual(await provider.send(DEVICE, silent), { kind: 'retry', afterMs: 60_000, reason: 'QUOTA_EXCEEDED' });
  });
});

test('503 and 500 are retries', async () => {
  await withFcm(async ({ fake, provider }) => {
    fake.behavior.next.push({ status: 503, retryAfter: '3' }, { status: 500 });
    const unavailable = await provider.send(DEVICE, silent);
    assert.deepEqual(unavailable, { kind: 'retry', afterMs: 3_000, reason: 'UNAVAILABLE' });
    const internal = await provider.send(DEVICE, silent);
    assert.deepEqual(internal, { kind: 'retry', afterMs: undefined, reason: 'INTERNAL' });
    assertNoLeak(unavailable, fake);
    assertNoLeak(internal, fake);
  });
});

test('OAuth 400 is misconfigured and OAuth 500 is a retry, without the response text', async () => {
  await withFcm(async ({ fake, provider }) => {
    fake.behavior.oauth = 'invalid_grant';
    const refused = await provider.send(DEVICE, silent);
    assert.deepEqual(refused, { kind: 'misconfigured', reason: 'oauth_http_400' });
    fake.behavior.oauth = 'server_error';
    const down = await provider.send(DEVICE, silent);
    assert.deepEqual(down, { kind: 'retry', afterMs: undefined, reason: 'oauth_http_500' });
    assertNoLeak(refused, fake);
    assertNoLeak(down, fake);
    fake.behavior.oauth = undefined;
    assert.deepEqual(await provider.send(DEVICE, silent), { kind: 'delivered' });
    assert.equal(fake.requests.length, 1);
  });
});

test('an unreachable server is a retry', async () => {
  await withFcm(async ({ fake, provider }) => {
    await provider.send(DEVICE, silent);
    await fake.close();
    assert.deepEqual(await provider.send(DEVICE, silent), { kind: 'retry', afterMs: undefined, reason: 'unreachable' });
  });
});

test('an answer that never comes is a retry after the timeout', async () => {
  await withFcm(async ({ fake, provider }) => {
    fake.behavior.next.push({ status: 200, delayMs: 10_000 });
    assert.deepEqual(await provider.send(DEVICE, silent), { kind: 'retry', afterMs: undefined, reason: 'unreachable' });
  }, 100);
});

test('close resolves', async () => {
  await withFcm(async ({ provider }) => {
    await provider.close();
  });
});
