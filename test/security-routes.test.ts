import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { sessionLabel } from '../server/audit-routes.ts';
import { GOOD_PASSWORD, GOOD_USER, SECRET, startApp, TOTP_CODE, TOTP_USER, type TestApp } from './helpers.ts';

const CHROME_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const FIREFOX_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0';

interface Client {
  readonly cookie: string;
  readonly csrf: string;
  readonly sessionId: string;
}

let nextHost = 0;

async function signInWith(test: TestApp, username: string, userAgent: string, extra: { code?: string; remoteAddress?: string } = {}): Promise<Client> {
  nextHost += 1;
  const response = await test.app.inject({
    method: 'POST',
    url: '/api/auth/login',
    headers: { 'user-agent': userAgent },
    remoteAddress: extra.remoteAddress ?? `203.0.113.${100 + (nextHost % 100)}`,
    payload: { username, password: GOOD_PASSWORD, ...(extra.code === undefined ? {} : { verificationCode: extra.code }) },
  });
  const set = response.cookies[0];
  if (response.statusCode !== 200 || !set) throw new Error(`sign-in failed: ${response.statusCode} ${response.body}`);
  return { cookie: `${set.name}=${set.value}`, csrf: response.json<{ csrfToken: string }>().csrfToken, sessionId: set.value };
}

const get = (test: TestApp, client: Client, url: string) => test.app.inject({ method: 'GET', url, headers: { cookie: client.cookie } });
const send = (test: TestApp, client: Client, method: 'POST' | 'DELETE', url: string, csrf: string | null = client.csrf) =>
  test.app.inject({ method, url, headers: { cookie: client.cookie, ...(csrf === null ? {} : { 'x-csrf-token': csrf }) } });

interface SessionRow {
  label: string;
  createdAt: number;
  lastSeenAt: number;
  browser: string;
  os: string;
  ip: string;
  current: boolean;
}

describe('security centre routes', () => {
  let test: TestApp;
  before(async () => {
    test = await startApp({ LOGIN_MAX_FAILURES_PER_IP: '50', LOGIN_MAX_FAILURES_PER_USER: '50', LOGIN_MAX_FAILURES_GLOBAL: '50' });
  });
  after(async () => {
    await test.close();
  });

  it('needs a session for every route', async () => {
    for (const [method, url] of [
      ['GET', '/api/security/signins'],
      ['GET', '/api/security/sessions'],
      ['DELETE', '/api/security/sessions/aaaaaaaaaaaaaaaaaaaaaa'],
      ['POST', '/api/security/sessions/revoke-others'],
      ['POST', '/api/security/alert/dismiss'],
    ] as const) {
      const response = await test.app.inject({ method, url });
      assert.equal(response.statusCode, 401, `${method} ${url}`);
    }
  });

  it('lists recent sign-ins with browser, system and a truncated address, and shows failed attempts to the account owner', async () => {
    const alice = await signInWith(test, GOOD_USER, CHROME_MAC);
    // Someone else guessing at alice's account from another network and browser.
    for (let index = 0; index < 2; index += 1) {
      const wrong = await test.app.inject({
        method: 'POST',
        url: '/api/auth/login',
        headers: { 'user-agent': FIREFOX_WIN },
        remoteAddress: '198.51.100.99',
        payload: { username: GOOD_USER, password: 'wrong' },
      });
      assert.equal(wrong.statusCode, 401);
    }
    const response = await get(test, alice, '/api/security/signins');
    assert.equal(response.statusCode, 200);
    const body = response.json<{ persistent: boolean; events: Record<string, unknown>[]; alert: unknown }>();
    assert.equal(body.persistent, false, 'no store path is configured in this test');
    const failure = body.events.find((event) => event['result'] === 'failure');
    assert.deepEqual(failure && { ...failure, at: undefined }, {
      at: undefined,
      method: 'password',
      result: 'failure',
      ip: '198.51.100.0/24',
      browser: 'Firefox 128',
      os: 'Windows',
      count: 2,
      newBrowser: false,
      thisSession: false,
    });
    const success = body.events.find((event) => event['thisSession'] === true);
    assert.equal(success?.['result'], 'success');
    assert.equal(success?.['ip'], '203.0.113.0/24');
    assert.equal(success?.['browser'], 'Chrome 126');
    assert.ok(!response.body.includes('198.51.100.99'));
    assert.ok(!response.body.includes('203.0.113.50'));
    assert.ok(!response.body.includes('Mozilla'));
    assert.ok(!response.body.includes(GOOD_PASSWORD));
  });

  it('does not record guesses at an address that never signed in', async () => {
    const before = test.sessions.size;
    const wrong = await test.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'nobody@example.test', password: 'wrong' } });
    assert.equal(wrong.statusCode, 401);
    assert.equal(test.sessions.size, before);
    const bob = await signInWith(test, TOTP_USER, CHROME_MAC, { code: TOTP_CODE });
    const events = (await get(test, bob, '/api/security/signins')).json<{ events: { result: string }[] }>().events;
    assert.deepEqual(events.map((event) => event.result), ['success']);
  });

  it('records a wrong two-step code for the account', async () => {
    const bob = await signInWith(test, TOTP_USER, CHROME_MAC, { code: TOTP_CODE, remoteAddress: '203.0.113.51' });
    const wrong = await test.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: TOTP_USER, password: GOOD_PASSWORD, verificationCode: '000000' } });
    assert.equal(wrong.statusCode, 401);
    const events = (await get(test, bob, '/api/security/signins')).json<{ events: { result: string }[] }>().events;
    assert.ok(events.some((event) => event.result === 'failure'));
  });

  describe('sessions', () => {
    it('lists only the signed-in user\'s own sessions and marks this one, with opaque labels', async () => {
      const first = await signInWith(test, GOOD_USER, CHROME_MAC);
      const second = await signInWith(test, GOOD_USER, FIREFOX_WIN, { remoteAddress: '198.51.100.7' });
      const bob = await signInWith(test, TOTP_USER, CHROME_MAC, { code: TOTP_CODE });

      const response = await get(test, first, '/api/security/sessions');
      assert.equal(response.statusCode, 200);
      const rows = response.json<{ sessions: SessionRow[] }>().sessions;
      assert.ok(rows.length >= 2);
      assert.equal(rows.filter((row) => row.current).length, 1);
      assert.equal(rows.find((row) => row.current)?.label, sessionLabel(SECRET, first.sessionId));
      assert.ok(rows.some((row) => row.label === sessionLabel(SECRET, second.sessionId) && row.browser === 'Firefox 128' && row.ip === '198.51.100.0/24'));
      assert.ok(!rows.some((row) => row.label === sessionLabel(SECRET, bob.sessionId)), 'another user\'s session is never listed');

      for (const client of [first, second, bob]) {
        assert.ok(!response.body.includes(client.sessionId), 'no session id is sent');
        assert.ok(!response.body.includes(client.csrf), 'no CSRF token is sent');
        assert.notEqual(sessionLabel(SECRET, client.sessionId), client.csrf);
      }
      assert.ok(Object.keys(rows[0] ?? {}).sort().join() === 'browser,createdAt,current,ip,label,lastSeenAt,os');
    });

    it('signs out one other session, ends its mailcow session, and leaves the rest alone', async () => {
      const mine = await signInWith(test, GOOD_USER, CHROME_MAC);
      const other = await signInWith(test, GOOD_USER, FIREFOX_WIN);
      const label = sessionLabel(SECRET, other.sessionId);
      const logouts = () => test.upstream.seen.filter((entry) => entry.method === 'POST' && entry.path === '/' && entry.body === 'logout=').length;
      const before = logouts();

      const ended = await send(test, mine, 'DELETE', `/api/security/sessions/${label}`);
      assert.equal(ended.statusCode, 200);
      assert.deepEqual(ended.json(), { ended: 1, current: false });
      assert.equal(logouts(), before + 1, 'the mailcow session was logged out too');
      assert.equal((await get(test, other, '/api/auth/session')).statusCode, 401);
      assert.equal((await get(test, mine, '/api/auth/session')).statusCode, 200);
      assert.equal((await send(test, mine, 'DELETE', `/api/security/sessions/${label}`)).statusCode, 404, 'it is gone now');
    });

    it('refuses without the CSRF token or with someone else\'s, and for cross-site requests', async () => {
      const mine = await signInWith(test, GOOD_USER, CHROME_MAC);
      const other = await signInWith(test, GOOD_USER, FIREFOX_WIN);
      const url = `/api/security/sessions/${sessionLabel(SECRET, other.sessionId)}`;
      assert.equal((await send(test, mine, 'DELETE', url, null)).statusCode, 403);
      assert.equal((await send(test, mine, 'DELETE', url, other.csrf)).statusCode, 403, 'the other session\'s token does not belong to this one');
      assert.equal((await send(test, mine, 'POST', '/api/security/sessions/revoke-others', null)).statusCode, 403);
      assert.equal((await send(test, mine, 'POST', '/api/security/alert/dismiss', null)).statusCode, 403);
      const crossSite = await test.app.inject({ method: 'DELETE', url, headers: { cookie: mine.cookie, 'x-csrf-token': mine.csrf, 'sec-fetch-site': 'cross-site' } });
      assert.equal(crossSite.statusCode, 403);
      assert.equal((await get(test, other, '/api/auth/session')).statusCode, 200, 'nothing was ended');
    });

    it('cannot end another user\'s session, even with its label', async () => {
      const alice = await signInWith(test, GOOD_USER, CHROME_MAC);
      const bob = await signInWith(test, TOTP_USER, FIREFOX_WIN, { code: TOTP_CODE });
      const bobLabel = sessionLabel(SECRET, bob.sessionId);
      const attempt = await send(test, alice, 'DELETE', `/api/security/sessions/${bobLabel}`);
      assert.equal(attempt.statusCode, 404);
      assert.equal((await get(test, bob, '/api/auth/session')).statusCode, 200);
      assert.equal((await send(test, alice, 'POST', '/api/security/sessions/revoke-others')).statusCode, 200);
      assert.equal((await get(test, bob, '/api/auth/session')).statusCode, 200, 'revoking others never reaches another account');
    });

    it('rejects labels that are not labels, and a session id used as a label', async () => {
      const mine = await signInWith(test, GOOD_USER, CHROME_MAC);
      for (const label of ['short', 'x'.repeat(40), mine.sessionId, 'aaaaaaaaaaaaaaaaaaaaaa']) {
        const response = await send(test, mine, 'DELETE', `/api/security/sessions/${encodeURIComponent(label)}`);
        assert.equal(response.statusCode, 404, label);
      }
      assert.equal((await get(test, mine, '/api/auth/session')).statusCode, 200);
    });

    it('signs out everywhere else and keeps this session', async () => {
      const mine = await signInWith(test, GOOD_USER, CHROME_MAC);
      const others = [await signInWith(test, GOOD_USER, FIREFOX_WIN), await signInWith(test, GOOD_USER, FIREFOX_WIN)];
      const bob = await signInWith(test, TOTP_USER, CHROME_MAC, { code: TOTP_CODE });
      const response = await send(test, mine, 'POST', '/api/security/sessions/revoke-others');
      assert.equal(response.statusCode, 200);
      assert.ok(response.json<{ ended: number }>().ended >= 2);
      for (const other of others) assert.equal((await get(test, other, '/api/auth/session')).statusCode, 401);
      assert.equal((await get(test, mine, '/api/auth/session')).statusCode, 200);
      assert.equal((await get(test, bob, '/api/auth/session')).statusCode, 200);
      const rows = (await get(test, mine, '/api/security/sessions')).json<{ sessions: SessionRow[] }>().sessions;
      assert.deepEqual(rows.map((row) => row.current), [true]);
    });

    it('ends this very session when asked, and clears the cookie', async () => {
      const mine = await signInWith(test, GOOD_USER, CHROME_MAC);
      const response = await send(test, mine, 'DELETE', `/api/security/sessions/${sessionLabel(SECRET, mine.sessionId)}`);
      assert.equal(response.statusCode, 200);
      assert.deepEqual(response.json(), { ended: 1, current: true });
      assert.equal(response.cookies[0]?.value, '', 'the cookie is cleared');
      assert.equal((await get(test, mine, '/api/auth/session')).statusCode, 401);
    });
  });
});

describe('new browser notice', () => {
  let test: TestApp;
  beforeEach(async () => {
    test = await startApp({ LOGIN_MAX_FAILURES_PER_IP: '50', LOGIN_MAX_FAILURES_PER_USER: '50', LOGIN_MAX_FAILURES_GLOBAL: '50' });
  });
  afterEach(async () => {
    await test.close();
  });

  const alertOf = async (client: Client): Promise<{ browser: string; os: string; ip: string } | null> =>
    (await get(test, client, '/api/auth/session')).json<{ signInAlert: { browser: string; os: string; ip: string } | null }>().signInAlert;

  it('does not alert on the first sign-in or on the same browser again', async () => {
    const first = await signInWith(test, GOOD_USER, CHROME_MAC);
    assert.equal(await alertOf(first), null);
    const again = await signInWith(test, GOOD_USER, CHROME_MAC);
    assert.equal(await alertOf(first), null);
    assert.equal(await alertOf(again), null);
  });

  it('alerts the other sessions, not the new one, and each session dismisses it for itself', async () => {
    const early = await signInWith(test, GOOD_USER, CHROME_MAC);
    const early2 = await signInWith(test, GOOD_USER, CHROME_MAC);
    const intruder = await signInWith(test, GOOD_USER, FIREFOX_WIN, { remoteAddress: '198.51.100.20' });
    const alert = await alertOf(early);
    assert.deepEqual([alert?.browser, alert?.os, alert?.ip], ['Firefox 128', 'Windows', '198.51.100.0/24']);
    assert.deepEqual((await get(test, early, '/api/security/signins')).json<{ alert: unknown }>().alert, (await get(test, early, '/api/auth/session')).json<{ signInAlert: unknown }>().signInAlert);
    assert.equal(await alertOf(intruder), null, 'the new sign-in is not told about itself');

    assert.equal((await send(test, early, 'POST', '/api/security/alert/dismiss')).statusCode, 204);
    assert.equal(await alertOf(early), null);
    assert.notEqual(await alertOf(early2), null, 'a dismissal belongs to one session');

    // A later sign-in from the same new browser is no longer new, so the dismissed notice stays dismissed.
    await signInWith(test, GOOD_USER, FIREFOX_WIN, { remoteAddress: '198.51.100.20' });
    assert.equal(await alertOf(early), null);
  });

  it('shows the notice on a fresh session from a familiar browser after the unfamiliar sign-in', async () => {
    const familiar = await signInWith(test, TOTP_USER, CHROME_MAC, { code: TOTP_CODE });
    await signInWith(test, TOTP_USER, FIREFOX_WIN, { code: TOTP_CODE });
    const next = await signInWith(test, TOTP_USER, CHROME_MAC, { code: TOTP_CODE });
    assert.equal((await alertOf(next))?.browser, 'Firefox 128');
    assert.equal((await alertOf(familiar))?.browser, 'Firefox 128');
  });

  it('never shows one account\'s notice to another', async () => {
    const alice = await signInWith(test, GOOD_USER, CHROME_MAC);
    const bob = await signInWith(test, TOTP_USER, CHROME_MAC, { code: TOTP_CODE });
    await signInWith(test, TOTP_USER, FIREFOX_WIN, { code: TOTP_CODE });
    assert.equal((await alertOf(bob))?.browser, 'Firefox 128');
    assert.equal(await alertOf(alice), null);
  });
});
