import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Session } from '../server/sessions.ts';
import { SogoClient } from '../server/sogo.ts';
import {
  FROM_PAGE,
  GOOD_PASSWORD,
  GOOD_USER,
  KEY_USER,
  MULTI_CODES,
  MULTI_USER,
  NO_WEBMAIL_USER,
  SETUP_USER,
  signIn,
  startApp,
  TOTP_CODE,
  TOTP_USER,
  type TestApp,
} from './helpers.ts';

let host = 0;
const login = (test: TestApp, payload: Record<string, string>, remoteAddress = `203.0.113.${++host % 250}`) =>
  test.app.inject({ method: 'POST', url: '/api/auth/login', payload, remoteAddress });

describe('sign-in answers for what mailcow said', () => {
  let test: TestApp;
  before(async () => {
    test = await startApp({ LOGIN_MAX_FAILURES_PER_IP: '50', LOGIN_MAX_FAILURES_PER_USER: '2', LOGIN_MAX_FAILURES_GLOBAL: '50' });
  });
  after(async () => {
    await test.close();
  });

  it('says a security key cannot be used here and what to do instead, without a session or a counted failure', async () => {
    for (let i = 0; i < 5; i += 1) {
      const response = await login(test, { username: KEY_USER, password: GOOD_PASSWORD });
      assert.equal(response.statusCode, 403);
      const body = response.json<{ error: string; message: string }>();
      assert.equal(body.error, 'tfa_unsupported');
      assert.match(body.message, /security key/);
      assert.match(body.message, /time-based code/);
      assert.equal(response.cookies.length, 0);
    }
  });

  it('says plainly when the mailbox may not use webmail or mailcow wants a setup step first', async () => {
    const closed = await login(test, { username: NO_WEBMAIL_USER, password: GOOD_PASSWORD });
    assert.equal(closed.statusCode, 403);
    assert.equal(closed.json<{ error: string }>().error, 'webmail_not_allowed');
    const setup = await login(test, { username: SETUP_USER, password: GOOD_PASSWORD });
    assert.equal(setup.statusCode, 403);
    assert.equal(setup.json<{ error: string }>().error, 'account_setup_required');
    assert.equal(test.upstream.mailcow.sessionCount, 0, 'neither left a mailcow session behind');
  });

  it('asks to try again later when mailcow is blocking or rate limiting, and gives the attempt back', async () => {
    for (const mode of ['blocked', 'rate_limited'] as const) {
      test.upstream.mailcow.mode = mode;
      for (let i = 0; i < 4; i += 1) {
        const response = await login(test, { username: GOOD_USER, password: GOOD_PASSWORD });
        assert.equal(response.statusCode, 429, mode);
        assert.equal(response.json<{ error: string }>().error, 'try_again_later');
      }
    }
    test.upstream.mailcow.mode = 'maintenance';
    for (let i = 0; i < 4; i += 1) assert.equal((await login(test, { username: GOOD_USER, password: GOOD_PASSWORD })).statusCode, 502);
    test.upstream.mailcow.mode = 'normal';
    assert.equal((await login(test, { username: GOOD_USER, password: GOOD_PASSWORD })).statusCode, 200, 'none of those used up the budget');
  });

  it('asks for the code of a mailbox with several authenticators and accepts any of them', async () => {
    const asked = await login(test, { username: MULTI_USER, password: GOOD_PASSWORD }, '198.51.100.1');
    assert.deepEqual(asked.json(), { status: 'totp_required' });
    for (const [index, code] of MULTI_CODES.entries()) {
      const response = await login(test, { username: MULTI_USER, password: GOOD_PASSWORD, verificationCode: code }, `198.51.100.${10 + index}`);
      assert.equal(response.statusCode, 200, `code ${index + 1}`);
    }
    const wrong = await login(test, { username: MULTI_USER, password: GOOD_PASSWORD, verificationCode: '000000' }, '198.51.100.30');
    assert.equal(wrong.statusCode, 401);
    assert.equal(wrong.json<{ error: string }>().error, 'invalid_totp');
  });

  it('takes the name from SOGo when it has one and sets the usual cookie', async () => {
    const response = await login(test, { username: ` ${TOTP_USER.toUpperCase()} `, password: GOOD_PASSWORD, verificationCode: TOTP_CODE }, '198.51.100.40');
    assert.equal(response.statusCode, 200);
    const body = response.json<{ username: string; displayName: string }>();
    assert.equal(body.username, TOTP_USER);
    assert.equal(body.displayName, 'Tina Totp');
  });
});

describe('a mailcow session that ends', () => {
  let test: TestApp;
  before(async () => {
    test = await startApp();
  });
  after(async () => {
    await test.close();
  });

  it('ends the app session with session_expired when mailcow no longer knows the cookie', async () => {
    const { cookie } = await signIn(test);
    assert.equal((await test.app.inject({ method: 'GET', url: '/api/sogo/me/Mail/0', headers: { cookie, ...FROM_PAGE } })).statusCode, 200);
    test.upstream.mailcow.revokeAll();
    const response = await test.app.inject({ method: 'GET', url: '/api/sogo/me/Mail/0', headers: { cookie, ...FROM_PAGE } });
    assert.equal(response.statusCode, 401);
    assert.equal(response.json<{ error: string }>().error, 'session_expired');
    assert.equal(response.cookies[0]?.name, 'wm_sid');
    assert.equal(response.cookies[0]?.value, '', 'the browser cookie is cleared');
    assert.equal((await test.app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie } })).statusCode, 401);
  });

  it('does not leave a mailcow session behind after sign-out, and each browser has its own', async () => {
    const before = test.upstream.mailcow.signedIn;
    const first = await signIn(test);
    const second = await signIn(test);
    assert.equal(test.upstream.mailcow.signedIn, before + 2, 'one mailcow session per app session');
    for (const user of [first, second]) {
      assert.equal((await test.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie: user.cookie, 'x-csrf-token': user.csrf } })).statusCode, 204);
    }
    assert.equal(test.upstream.mailcow.signedIn, before);
  });

  it('signs out even when mailcow cannot be reached', async () => {
    const { cookie, csrf } = await signIn(test);
    test.upstream.mailcow.mode = 'maintenance';
    try {
      const response = await test.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie, 'x-csrf-token': csrf } });
      assert.equal(response.statusCode, 204);
    } finally {
      test.upstream.mailcow.mode = 'normal';
    }
    assert.equal((await test.app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie } })).statusCode, 401);
  });
});

describe('the password is used for one login post and never kept', () => {
  const lines: string[] = [];
  const PASSWORD = GOOD_PASSWORD;
  const WRONG = 'Wr0ng-Passw0rd-UNIQUE-77';
  let test: TestApp;
  before(async () => {
    test = await startApp({}, { logger: { level: 'trace', stream: { write: (line) => void lines.push(line) } } });
  });
  after(async () => {
    await test.close();
  });

  const forms = (secret: string): string[] => [secret, encodeURIComponent(secret), new URLSearchParams({ p: secret }).toString().slice(2), Buffer.from(secret).toString('base64')];
  const leaks = (text: string, secret: string): boolean => forms(secret).some((form) => text.includes(form));

  it('appears in no session, response, header, log line, audit entry or result', async () => {
    const seenText: string[] = [];
    const attempts = [
      { username: GOOD_USER, password: PASSWORD },
      { username: GOOD_USER, password: WRONG },
      { username: TOTP_USER, password: PASSWORD },
      { username: TOTP_USER, password: PASSWORD, verificationCode: '000000' },
      { username: KEY_USER, password: PASSWORD },
      { username: NO_WEBMAIL_USER, password: PASSWORD },
    ];
    for (const [index, payload] of attempts.entries()) {
      const response = await login(test, payload, `203.0.113.${50 + index}`);
      seenText.push(response.body, JSON.stringify(response.headers), JSON.stringify(response.cookies));
    }
    test.upstream.mailcow.mode = 'maintenance';
    const down = await login(test, { username: GOOD_USER, password: WRONG }, '203.0.113.99');
    test.upstream.mailcow.mode = 'normal';
    assert.equal(down.statusCode, 502);
    seenText.push(down.body, JSON.stringify(down.headers));

    const stored = test.sessions
      .forUser(GOOD_USER)
      .map((session: Session) => JSON.stringify(session, (_key, value: unknown) => (value instanceof Map ? [...value] : value)));
    assert.ok(stored.length > 0);
    const audit = JSON.stringify([test.audit.list(GOOD_USER), test.audit.list(TOTP_USER)]);

    for (const secret of [PASSWORD, WRONG]) {
      for (const [name, text] of [['responses', seenText.join('\n')], ['sessions', stored.join('\n')], ['logs', lines.join('\n')], ['audit', audit]] as const) {
        assert.equal(leaks(text, secret), false, `${name} must not contain "${secret}"`);
      }
    }
    assert.ok(lines.length > 0, 'the app did log');
  });

  it('keeps only cookies in what a successful login returns, and leaves nothing of a failed one in an error', async () => {
    const throwing: typeof fetch = () => Promise.reject(new Error(`connect ECONNREFUSED while sending ${PASSWORD}`));
    const results = [
      await new SogoClient('http://mailcow.invalid', 500, throwing).login(GOOD_USER, PASSWORD),
      await new SogoClient(test.upstream.url, 2_000).login(GOOD_USER, PASSWORD),
      await new SogoClient(test.upstream.url, 2_000).login(GOOD_USER, WRONG),
      await new SogoClient(test.upstream.url, 2_000).login(TOTP_USER, PASSWORD),
    ];
    assert.deepEqual(results.map((result) => result.kind), ['unavailable', 'ok', 'invalid_credentials', 'totp_required']);
    const text = JSON.stringify(results, (_key, value: unknown) => (value instanceof Map ? [...value] : value));
    assert.equal(leaks(text, PASSWORD) || leaks(text, WRONG), false);
    const ok = results[1];
    assert.deepEqual(ok?.kind === 'ok' ? [...ok.cookies.keys()] : [], ['MCSESSID']);
  });
});
