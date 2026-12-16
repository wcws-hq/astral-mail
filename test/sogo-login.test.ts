import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { MockMailcow } from '../dev/mock-mailcow-login.ts';
import type { Session } from '../server/sessions.ts';
import { SogoClient, type LoginResult } from '../server/sogo.ts';
import {
  GOOD_PASSWORD,
  GOOD_USER,
  KEY_USER,
  MULTI_CODES,
  MULTI_USER,
  NAMELESS_USER,
  NO_WEBMAIL_USER,
  RENEWED_COOKIE,
  SETUP_USER,
  startUpstream,
  TOTP_CODE,
  TOTP_USER,
  type Upstream,
} from './helpers.ts';

const session = (cookies: Map<string, string>): Session => ({ id: 's', username: GOOD_USER, displayName: 'x', cookies }) as unknown as Session;
const logins = (upstream: Upstream): string[] => upstream.seen.map((entry) => `${entry.method} ${entry.path}`);
const urlOf = (input: string | URL | Request): string => (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
const logouts = (upstream: Upstream): number => upstream.seen.filter((entry) => entry.method === 'POST' && entry.path === '/' && entry.body === 'logout=').length;

describe('mailcow login', () => {
  let upstream: Upstream;
  let client: SogoClient;
  before(async () => {
    upstream = await startUpstream();
    client = new SogoClient(upstream.url, 5_000);
  });
  after(async () => {
    await upstream.close();
  });
  beforeEach(() => {
    upstream.mailcow.mode = 'normal';
    upstream.mailcow.reset();
    upstream.seen.length = 0;
  });

  it('signs in through the login page, the SSO hop and a first SOGo call, and keeps only the mailcow cookies', async () => {
    const result = await client.login(GOOD_USER, GOOD_PASSWORD);
    assert.equal(result.kind, 'ok');
    if (result.kind !== 'ok') return;
    assert.equal(result.username, GOOD_USER);
    assert.equal(result.displayName, 'Alice Example');
    assert.deepEqual([...result.cookies.keys()], ['MCSESSID']);
    assert.deepEqual(logins(upstream), [
      'GET /',
      'POST /',
      'GET /sogo-auth.php?login=alice%40example.test',
      'POST /SOGo/so/alice%40example.test/Preferences/jsonDefaults',
    ]);
    // The post carries the typed credentials and the page's token; the later calls carry the session cookie.
    const form = new URLSearchParams(upstream.seen[1]?.body);
    assert.equal(form.get('login_user'), GOOD_USER);
    assert.match(form.get('csrf_token') ?? '', /^[0-9a-f]{64}$/);
    assert.equal(upstream.seen[1]?.cookie?.startsWith('MCSESSID='), true, 'the cookie from the page load is carried into the post');
    assert.equal(upstream.seen[3]?.cookie, `MCSESSID=${result.cookies.get('MCSESSID')}`);
    assert.equal(upstream.mailcow.signedIn, 1);
  });

  it('uses the email as typed, lowercased and trimmed, as mailcow does', async () => {
    const result = await client.login('  Alice@Example.TEST ', GOOD_PASSWORD);
    assert.equal(result.kind === 'ok' ? result.username : result.kind, GOOD_USER);
  });

  it('falls back to the email when SOGo has no name for the person', async () => {
    const result = await client.login(NAMELESS_USER, GOOD_PASSWORD);
    assert.equal(result.kind === 'ok' ? result.displayName : result.kind, NAMELESS_USER);
  });

  it('answers a wrong password with invalid_credentials and never reaches SOGo', async () => {
    for (const password of ['nope', '']) {
      const result = await client.login(GOOD_USER, password);
      assert.equal(result.kind, 'invalid_credentials');
    }
    assert.equal((await client.login('nobody@example.test', GOOD_PASSWORD)).kind, 'invalid_credentials');
    assert.equal(logins(upstream).some((line) => line.includes('sogo-auth') || line.includes('/SOGo/')), false);
    assert.equal(upstream.mailcow.signedIn, 0);
  });

  it('asks for the code of an account with two-step verification, then signs in with it', async () => {
    assert.equal((await client.login(TOTP_USER, GOOD_PASSWORD)).kind, 'totp_required');
    assert.equal(logouts(upstream), 1, 'the pending mailcow login is cancelled');
    assert.equal(upstream.mailcow.sessionCount, 0, 'nothing is left behind on mailcow');
    assert.equal((await client.login(TOTP_USER, GOOD_PASSWORD, '000000')).kind, 'invalid_totp');
    const ok = await client.login(TOTP_USER, GOOD_PASSWORD, TOTP_CODE);
    assert.equal(ok.kind, 'ok');
    assert.equal(ok.kind === 'ok' ? ok.displayName : '', 'Tina Totp');
    assert.equal(upstream.mailcow.signedIn, 1);
    const form = new URLSearchParams(upstream.seen.find((entry) => entry.body.includes('verify_tfa_login'))?.body);
    assert.equal(form.get('tfa_method'), 'totp');
    assert.equal(form.get('id'), '7');
    assert.equal(form.get('token'), '000000');
  });

  it('tries each time-based authenticator in turn, each from a fresh login', async () => {
    const second = await client.login(MULTI_USER, GOOD_PASSWORD, MULTI_CODES[1]);
    assert.equal(second.kind, 'ok');
    assert.equal(upstream.seen.filter((entry) => entry.method === 'POST' && entry.path === '/' && entry.body !== 'logout=').length, 4, 'login, wrong code, login again, right code');
    assert.equal((await client.login(MULTI_USER, GOOD_PASSWORD, '999999')).kind, 'invalid_totp');
    assert.equal(upstream.mailcow.signedIn, 1, 'only the successful login is open');
  });

  it('says plainly that a security key is not supported, and leaves nothing open', async () => {
    assert.equal((await client.login(KEY_USER, GOOD_PASSWORD)).kind, 'tfa_unsupported');
    assert.equal((await client.login(KEY_USER, GOOD_PASSWORD, '123456')).kind, 'tfa_unsupported');
    assert.equal(upstream.mailcow.sessionCount, 0);
  });

  it('does not sign in a mailbox mailcow will not let into webmail, and logs that session out', async () => {
    assert.deepEqual(await client.login(NO_WEBMAIL_USER, GOOD_PASSWORD), { kind: 'not_allowed', reason: 'no_webmail_access' });
    assert.deepEqual(await client.login(SETUP_USER, GOOD_PASSWORD), { kind: 'not_allowed', reason: 'setup_required' });
    assert.equal(upstream.mailcow.sessionCount, 0);
    assert.equal(logouts(upstream), 2);
  });

  it('tells a pause (blocked or rate limited) from an outage', async () => {
    upstream.mailcow.mode = 'blocked';
    assert.equal((await client.login(GOOD_USER, GOOD_PASSWORD)).kind, 'rate_limited');
    upstream.mailcow.mode = 'rate_limited';
    assert.equal((await client.login(GOOD_USER, GOOD_PASSWORD)).kind, 'rate_limited');
    upstream.mailcow.mode = 'maintenance';
    assert.equal((await client.login(GOOD_USER, GOOD_PASSWORD)).kind, 'unavailable');
    assert.equal((await new SogoClient('http://127.0.0.1:1', 1_000).login(GOOD_USER, GOOD_PASSWORD)).kind, 'unavailable');
  });

  it('reads a locked second step as a request to wait', async () => {
    for (let i = 0; i < 10; i += 1) assert.equal((await client.login(TOTP_USER, GOOD_PASSWORD, '000000')).kind, 'invalid_totp');
    assert.equal((await client.login(TOTP_USER, GOOD_PASSWORD, TOTP_CODE)).kind, 'rate_limited');
  });

  it('refuses a login page of an unexpected shape without posting anything', async () => {
    const shapes: Record<string, string> = {
      'no token': '<form><input name="login_user"><input name="pass_user"></form>',
      'no form': `<script>$('<input type="hidden" value="${'a'.repeat(64)}">').attr('name', 'csrf_token').appendTo('form');</script>`,
      'a challenge page': '<h1>Checking your browser</h1>',
    };
    for (const [name, html] of Object.entries(shapes)) {
      const posted: string[] = [];
      const fetchImpl: typeof fetch = (input, init) => {
        posted.push(`${init?.method ?? 'GET'} ${urlOf(input)}`);
        return Promise.resolve(new Response(html, { status: 200, headers: { 'Content-Type': 'text/html' } }));
      };
      const result = await new SogoClient('http://mailcow.invalid', 1_000, fetchImpl).login(GOOD_USER, GOOD_PASSWORD);
      assert.equal(result.kind, 'unavailable', name);
      assert.equal(posted.length, 1, `${name}: only the page was fetched`);
    }
  });

  it('stops reading a login page that does not end, and takes no more of it than a page can be', async () => {
    const megabyte = new Uint8Array(1_048_576).fill(0x61);
    let pulled = 0;
    let cancelled = false;
    const endless = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        pulled += 1;
        controller.enqueue(megabyte);
      },
      cancel: () => {
        cancelled = true;
      },
    });
    const posted: string[] = [];
    const fetchImpl: typeof fetch = (input, init) => {
      posted.push(`${init?.method ?? 'GET'} ${urlOf(input)}`);
      return Promise.resolve(new Response(endless, { status: 200, headers: { 'Content-Type': 'text/html' } }));
    };
    const result = await new SogoClient('http://mailcow.invalid', 5_000, fetchImpl).login(GOOD_USER, GOOD_PASSWORD);
    assert.equal(result.kind, 'unavailable');
    assert.ok(pulled <= 4, `read ${pulled} MB of a page that may be 1 MB`);
    assert.equal(cancelled, true, 'the rest of the answer was given up');
    assert.deepEqual(posted, ['GET http://mailcow.invalid/'], 'and no password was posted');
  });

  it('discards the session when the SSO hop does not let it into SOGo', async () => {
    const refuseHop: typeof fetch = (input, init) =>
      urlOf(input).includes('/sogo-auth.php') ? Promise.resolve(new Response(null, { status: 302, headers: { Location: '/' } })) : fetch(input, init);
    const result = await new SogoClient(upstream.url, 5_000, refuseHop).login(GOOD_USER, GOOD_PASSWORD);
    assert.equal(result.kind, 'unavailable');
    assert.equal(upstream.mailcow.sessionCount, 0, 'the mailcow session was logged out');
  });

  it('discards the session when SOGo does not accept it after the hop', async () => {
    const refuseSogo: typeof fetch = (input, init) =>
      urlOf(input).includes('/Preferences/jsonDefaults') ? Promise.resolve(new Response(null, { status: 401 })) : fetch(input, init);
    const result = await new SogoClient(upstream.url, 5_000, refuseSogo).login(GOOD_USER, GOOD_PASSWORD);
    assert.equal(result.kind, 'unavailable');
    assert.equal(upstream.mailcow.sessionCount, 0);
  });

  it('replays the cookies on requests, follows renewed cookies and sees an expired session as a redirect', async () => {
    const result = await client.login(GOOD_USER, GOOD_PASSWORD);
    assert.equal(result.kind, 'ok');
    if (result.kind !== 'ok') return;
    const open = session(result.cookies);
    const first = await client.request(open, { method: 'GET', path: '/SOGo/so/alice%40example.test/Mail/0' });
    assert.equal(first.status, 200);
    await first.arrayBuffer();
    assert.match(open.cookies.get(RENEWED_COOKIE) ?? '', /^\d+$/);
    const second = await client.request(open, { method: 'GET', path: '/SOGo/so/alice%40example.test/Mail/0' });
    await second.arrayBuffer();
    assert.match(upstream.seen.at(-1)?.cookie ?? '', /MCSESSID=[0-9a-f]+; Renewed=\d+/);

    upstream.mailcow.revokeAll();
    const gone = await client.request(open, { method: 'GET', path: '/SOGo/so/alice%40example.test/Mail/0' });
    assert.equal(gone.status, 302);
    assert.equal(gone.headers.get('location'), '/');
  });

  it('keeps the cookie jar small, sends it to the mailcow origin only, and takes cookie names as plain text', async () => {
    const jar = new Map<string, string>([['MCSESSID', 'abc']]);
    const sent: { url: string; cookie: string | null }[] = [];
    let answer: string[] = [];
    const fetchImpl: typeof fetch = (input, init) => {
      sent.push({ url: urlOf(input), cookie: new Headers(init?.headers).get('cookie') });
      const headers = new Headers({ 'content-type': 'application/json' });
      for (const cookie of answer) headers.append('set-cookie', cookie);
      return Promise.resolve(new Response('{}', { status: 200, headers }));
    };
    const hostile = new SogoClient('https://mailcow.invalid', 1_000, fetchImpl);
    const ask = async (cookies: string[]): Promise<void> => {
      answer = cookies;
      await (await hostile.request(session(jar), { method: 'GET', path: '/SOGo/so/alice%40example.test/Mail/0' })).arrayBuffer();
    };

    await ask(['Other=1; Domain=evil.example; Path=/elsewhere', '__proto__=x', 'constructor=y']);
    assert.deepEqual([...jar.keys()], ['MCSESSID', 'Other', '__proto__', 'constructor']);
    assert.equal(({} as Record<string, unknown>)['x'], undefined);
    await ask([`Big=${'v'.repeat(5000)}`, ...Array.from({ length: 500 }, (_unused, index) => `C${index}=1`)]);
    assert.equal(jar.has('Big'), false, 'a cookie longer than a cookie can be is not kept');
    assert.equal(jar.size, 32, 'and no more cookies than a mail server ever sets');
    await ask(['MCSESSID=renewed', 'Other=; Max-Age=0']);
    assert.equal(jar.get('MCSESSID'), 'renewed', 'a cookie already in the jar is still renewed when it is full');
    assert.equal(jar.has('Other'), false);
    assert.ok(sent.every((request) => request.url.startsWith('https://mailcow.invalid/')), 'whatever domain a cookie names');
    assert.ok((sent.at(-1)?.cookie ?? '').length < 32 * 4200);
  });

  it('logs out of mailcow and does not throw when mailcow is gone', async () => {
    const result = await client.login(GOOD_USER, GOOD_PASSWORD);
    if (result.kind !== 'ok') throw new Error(result.kind);
    const open = session(result.cookies);
    await client.logout(open);
    assert.equal(upstream.mailcow.signedIn, 0);
    assert.equal(result.cookies.size, 0);
    const lost = session(new Map([['MCSESSID', 'abc']]));
    await new SogoClient('http://127.0.0.1:1', 500).logout(lost);
  });

  it('verifies a password and ends the mailcow session it opened straight away', async () => {
    assert.equal((await client.verifyPassword(GOOD_USER, GOOD_PASSWORD)).kind, 'ok');
    assert.equal(upstream.mailcow.signedIn, 0);
    assert.equal(upstream.seen.at(-1)?.body, 'logout=');
    assert.equal((await client.verifyPassword(GOOD_USER, 'wrong')).kind, 'invalid_credentials');
    assert.equal((await client.verifyPassword(TOTP_USER, GOOD_PASSWORD)).kind, 'totp_required');
    assert.equal((await client.verifyPassword(TOTP_USER, GOOD_PASSWORD, TOTP_CODE)).kind, 'ok');
    assert.equal(upstream.mailcow.signedIn, 0);
  });
});

describe('mailcow session lifetime', () => {
  it('ends an idle session, and every request that gets through counts as activity', async () => {
    let clock = 1_000_000;
    const mailcow = new MockMailcow({ mailboxes: { [GOOD_USER]: { password: GOOD_PASSWORD } }, sessionLifetimeMs: 10_800_000, now: () => clock });
    const server = http.createServer((req, res) => {
      void (async () => {
        if (await mailcow.handle(req, res)) return;
        if (mailcow.authenticate(req) === undefined) return void res.writeHead(302, { Location: '/' }).end();
        res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
      })();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const client = new SogoClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, 5_000);
      const result: LoginResult = await client.login(GOOD_USER, GOOD_PASSWORD);
      if (result.kind !== 'ok') throw new Error(result.kind);
      const open = session(result.cookies);
      const call = async (): Promise<number> => {
        const response = await client.request(open, { method: 'GET', path: '/SOGo/so/alice%40example.test/Mail/0' });
        await response.arrayBuffer();
        return response.status;
      };
      for (let hour = 0; hour < 5; hour += 1) {
        clock += 2 * 3_600_000;
        assert.equal(await call(), 200, `active after ${hour * 2 + 2} hours`);
      }
      clock += 3 * 3_600_000 + 1;
      assert.equal(await call(), 302, 'three idle hours end it');
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    }
  });
});
