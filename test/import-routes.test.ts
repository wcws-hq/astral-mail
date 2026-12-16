/* eslint-disable security/detect-non-literal-regexp -- the patterns under test are built from fixed strings of this file */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { LightMyRequestResponse } from 'fastify';
import { ImapSourceProbe } from '../server/import-imap.ts';
import { csrfToken } from '../server/csrf.ts';
import { ALICE, DEFAULT_TOTAL, MALLORY, PASSWORD, startRig, type Rig, type RigOptions } from './import-fakes.ts';
import { SECRET, startApp, type TestApp } from './helpers.ts';

const BASE = '/api/import/mail';
const HOST = 'mail.example.test';
const ORIGIN = 'http://mail.example.test';
const SKIP = ['[Gmail]/All Mail', '[Gmail]/Spam', '[Gmail]/Trash'];

interface Signed {
  readonly cookie: string;
  readonly csrf: string;
}

interface Harness {
  readonly rig: Rig;
  readonly test: TestApp;
  readonly lines: string[];
  readonly alice: Signed;
  readonly mallory: Signed;
  call(method: 'GET' | 'POST' | 'DELETE', url: string, user?: Signed, payload?: unknown, extra?: { headers?: Record<string, string>; address?: string }): Promise<LightMyRequestResponse>;
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function start(options: RigOptions & { withImport?: boolean } = {}): Promise<Harness> {
  const rig = await startRig(cleanups, options);
  const lines: string[] = [];
  const test = await startApp({}, { logger: { level: 'info', stream: { write: (line) => void lines.push(line) } }, ...(options.withImport === false ? {} : { mailImport: () => rig.service }) });
  cleanups.push(() => test.close());
  const session = (user: string): Signed => {
    const created = test.sessions.create({ username: user, displayName: 'Probe', cookies: new Map() });
    return { cookie: `wm_sid=${created.id}`, csrf: csrfToken(SECRET, created.id) };
  };
  let address = 0;
  return {
    rig,
    test,
    lines,
    alice: session(ALICE),
    mallory: session(MALLORY),
    call: (method, url, user, payload, extra = {}) => {
      address += 1;
      return test.app.inject({
        method,
        url,
        remoteAddress: extra.address ?? `198.51.${100 + (address >> 8)}.${address & 255}`,
        headers: { host: HOST, ...(user ? { cookie: user.cookie, 'x-csrf-token': user.csrf, origin: ORIGIN } : {}), ...extra.headers },
        ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
      });
    },
  };
}

const check = (overrides: Record<string, unknown> = {}) => ({ preset: 'yahoo', username: 'casey@yahoo.test', password: PASSWORD, ...overrides });
const startBody = (overrides: Record<string, unknown> = {}) => ({ ...check(), skipFolders: SKIP, maxAgeMonths: null, removeWhenDone: true, ...overrides });

describe('who may use it', () => {
  it('answers 401 without a session on every import route, and 403 without the CSRF token on every change', async () => {
    const h = await start();
    for (const [method, url] of [['GET', `${BASE}/presets`], ['POST', `${BASE}/check`], ['POST', `${BASE}/start`], ['GET', `${BASE}/jobs`], ['POST', `${BASE}/jobs/${'a'.repeat(22)}/cancel`], ['DELETE', `${BASE}/jobs/${'a'.repeat(22)}`]] as const) {
      assert.equal((await h.call(method, url)).statusCode, 401, `${method} ${url}`);
    }
    const noToken = { cookie: h.alice.cookie };
    for (const [method, url] of [['POST', `${BASE}/check`], ['POST', `${BASE}/start`], ['POST', `${BASE}/jobs/${'a'.repeat(22)}/cancel`], ['DELETE', `${BASE}/jobs/${'a'.repeat(22)}`]] as const) {
      const response = await h.test.app.inject({ method, url, headers: { host: HOST, ...noToken }, ...(method === 'DELETE' ? {} : { payload: check() }) });
      assert.equal(response.statusCode, 403, `${method} ${url}`);
    }
    assert.equal(h.rig.probe.calls.length, 0, 'nothing reached the provider');
  });

  it('tells the page whether mail import exists: the session says so, and the routes do not exist without it', async () => {
    const on = await start();
    assert.equal((await on.call('GET', '/api/auth/session', on.alice)).json<{ mailImport: boolean }>().mailImport, true);
    const off = await start({ withImport: false });
    assert.equal((await off.call('GET', '/api/auth/session', off.alice)).json<{ mailImport: boolean }>().mailImport, false);
    assert.equal((await off.call('GET', `${BASE}/presets`, off.alice)).statusCode, 404);
  });

  it('offers the presets without any setting the server alone uses', async () => {
    const h = await start();
    const { presets } = (await h.call('GET', `${BASE}/presets`, h.alice)).json<{ presets: Record<string, unknown>[] }>();
    assert.deepEqual(presets.map((preset) => preset['id']), ['gmail', 'yahoo', 'icloud', 'fastmail', 'outlook', 'custom']);
    for (const preset of presets) assert.equal('skipByDefault' in preset || 'throttle' in preset || 'userNames' in preset, false);
    assert.equal(presets.find((preset) => preset['id'] === 'outlook')?.['available'], false);
  });
});

describe('the person is the signed-in one, and nothing else', () => {
  it('refuses a body that names a mailbox, an owner or any other field the route does not take', async () => {
    const h = await start();
    for (const extra of [{ mailbox: MALLORY }, { owner: MALLORY }, { user2: MALLORY }, { username2: MALLORY }, { id: 'x' }]) {
      const checkResponse = await h.call('POST', `${BASE}/check`, h.alice, check(extra));
      assert.equal(checkResponse.statusCode, 400, JSON.stringify(extra));
      const startResponse = await h.call('POST', `${BASE}/start`, h.alice, startBody(extra));
      assert.equal(startResponse.statusCode, 400, JSON.stringify(extra));
    }
    assert.equal(h.rig.sync.jobs().length, 0);
  });

  it('creates the sync job for the mailbox of the session and shows it to that person alone', async () => {
    const h = await start();
    const created = await h.call('POST', `${BASE}/start`, h.alice, startBody());
    assert.equal(created.statusCode, 201, created.body);
    const { job } = created.json<{ job: { id: string; state: string } }>();
    assert.equal(h.rig.sync.jobs()[0]?.['mailbox'], ALICE);
    assert.deepEqual((await h.call('GET', `${BASE}/jobs`, h.alice)).json<{ jobs: { id: string }[] }>().jobs.map((entry) => entry.id), [job.id]);
    assert.deepEqual((await h.call('GET', `${BASE}/jobs`, h.mallory)).json<{ jobs: unknown[] }>().jobs, []);
  });

  it('refuses to continue an import that is not finished or not yours with 409 and creates nothing', async () => {
    const h = await start();
    const { job } = (await h.call('POST', `${BASE}/start`, h.alice, startBody())).json<{ job: { id: string } }>();
    const unfinished = await h.call('POST', `${BASE}/start`, h.alice, startBody({ sinceImportId: job.id }));
    assert.equal(unfinished.statusCode, 409);
    assert.equal(unfinished.json<{ error: string }>().error, 'since_unavailable');
    const theirs = await h.call('POST', `${BASE}/start`, h.mallory, startBody({ sinceImportId: job.id }));
    assert.equal(theirs.statusCode, 409);
    assert.equal(h.rig.sync.jobs().length, 1);
  });

  it('answers 404 for another person\'s import on cancel and remove, and for an id that is not one', async () => {
    const h = await start();
    const { job } = (await h.call('POST', `${BASE}/start`, h.alice, startBody())).json<{ job: { id: string } }>();
    for (const [method, url] of [['POST', `${BASE}/jobs/${job.id}/cancel`], ['DELETE', `${BASE}/jobs/${job.id}`]] as const) {
      assert.equal((await h.call(method, url, h.mallory)).statusCode, 404, `${method} as another person`);
    }
    assert.equal((await h.call('POST', `${BASE}/jobs/not-an-id/cancel`, h.alice)).statusCode, 404);
    assert.equal(h.rig.sync.jobs().length, 1, 'the job is still there');
    assert.equal((await h.call('DELETE', `${BASE}/jobs/${job.id}`, h.alice)).statusCode, 409, 'a running import is cancelled first');
    assert.equal((await h.call('POST', `${BASE}/jobs/${job.id}/cancel`, h.alice)).statusCode, 200);
    assert.equal((await h.call('DELETE', `${BASE}/jobs/${job.id}`, h.alice)).statusCode, 204);
  });

  it('never has the password in an answer or a log line, whether the sign-in works or not', async () => {
    const h = await start();
    const ok = await h.call('POST', `${BASE}/check`, h.alice, check());
    h.rig.probe.outcome = { ok: false, reason: 'wrong_password' };
    const bad = await h.call('POST', `${BASE}/check`, h.alice, check());
    h.rig.probe.outcome = undefined;
    const started = await h.call('POST', `${BASE}/start`, h.alice, startBody());
    const jobs = await h.call('GET', `${BASE}/jobs`, h.alice);
    for (const response of [ok, bad, started, jobs]) assert.doesNotMatch(response.body, new RegExp(PASSWORD));
    assert.doesNotMatch(h.lines.join('\n') + h.rig.lines.join('\n'), new RegExp(`${PASSWORD}|TESTKY`));
  });
});

describe('what the person is told', () => {
  it('words a refused sign-in with the provider\'s own advice, and a closed provider with Microsoft\'s reason', async () => {
    const h = await start();
    h.rig.probe.outcome = { ok: false, reason: 'wrong_password' };
    const refused = await h.call('POST', `${BASE}/check`, h.alice, check({ preset: 'gmail' }));
    assert.equal(refused.statusCode, 422);
    assert.equal(refused.json<{ error: string }>().error, 'login_failed');
    assert.match(refused.json<{ message: string }>().message, /app password/);
    const closed = await h.call('POST', `${BASE}/check`, h.alice, check({ preset: 'outlook' }));
    assert.equal(closed.statusCode, 409);
    assert.match(closed.json<{ message: string }>().message, /no longer lets programs sign in/);
  });

  it('maps the other failures to their own codes', async () => {
    const h = await start();
    const cases: [Parameters<typeof JSON.stringify>[0], number, string][] = [
      [{ ok: false, reason: 'imap_disabled' }, 422, 'imap_disabled'],
      [{ ok: false, reason: 'too_many_connections' }, 422, 'too_many_connections'],
      [{ ok: false, reason: 'tls_failed' }, 422, 'tls_failed'],
      [{ ok: false, reason: 'dns' }, 422, 'cannot_connect'],
      [{ ok: false, reason: 'timeout' }, 422, 'cannot_connect'],
      [{ ok: false, reason: 'too_many_folders' }, 422, 'too_many_folders'],
      [{ ok: false, reason: 'host_not_allowed' }, 422, 'host_not_allowed'],
    ];
    for (const [outcome, status, code] of cases) {
      h.rig.probe.outcome = outcome as never;
      const response = await h.call('POST', `${BASE}/check`, h.alice, check());
      assert.equal(response.statusCode, status, JSON.stringify(outcome));
      assert.equal(response.json<{ error: string }>().error, code);
    }
  });

  it('refuses a start with nothing to copy, too many skipped folders, a third import, and a mailcow that says no', async () => {
    const h = await start();
    const all = ['INBOX', 'Work', '[Gmail]/All Mail', '[Gmail]/Sent Mail', '[Gmail]/Spam', '[Gmail]/Trash'];
    assert.equal((await h.call('POST', `${BASE}/start`, h.alice, startBody({ skipFolders: all }))).json<{ error: string }>().error, 'no_folders');
    h.rig.mailcow.behavior.readOnly = true;
    const readOnly = await h.call('POST', `${BASE}/start`, h.alice, startBody());
    assert.equal(readOnly.statusCode, 503);
    assert.equal(readOnly.json<{ error: string }>().error, 'mailcow_key_read_only');
    h.rig.mailcow.behavior.readOnly = false;
    assert.equal((await h.call('POST', `${BASE}/start`, h.alice, startBody({ username: 'one@y.test' }))).statusCode, 201);
    assert.equal((await h.call('POST', `${BASE}/start`, h.alice, startBody({ username: 'two@y.test' }))).statusCode, 201);
    const third = await h.call('POST', `${BASE}/start`, h.alice, startBody({ username: 'three@y.test' }));
    assert.equal(third.statusCode, 409);
    assert.equal(third.json<{ error: string }>().error, 'too_many_imports');
  });

  it('shows an ended import with its figures', async () => {
    const h = await start();
    await h.call('POST', `${BASE}/start`, h.alice, startBody());
    h.rig.clock.now += 200_000;
    const { jobs } = (await h.call('GET', `${BASE}/jobs`, h.alice)).json<{ jobs: { state: string; messagesDone: number; connectionSaved: boolean }[] }>();
    assert.equal(jobs[0]?.state, 'finished');
    assert.equal(jobs[0]?.messagesDone, DEFAULT_TOTAL);
    assert.equal(jobs[0]?.connectionSaved, false);
  });
});

describe('limits', () => {
  it('limits the checks of one account to ten in ten minutes whatever address they come from, and of one address to twenty', async () => {
    const h = await start();
    for (let index = 0; index < 10; index += 1) assert.equal((await h.call('POST', `${BASE}/check`, h.alice, check())).statusCode, 200);
    const eleventh = await h.call('POST', `${BASE}/check`, h.alice, check());
    assert.equal(eleventh.statusCode, 429);
    assert.equal(eleventh.headers['retry-after'], '600');
    const g = await start();
    const fixed = { address: '203.0.113.9' };
    let last = 0;
    for (let index = 0; index < 21; index += 1) {
      const user = index % 2 === 0 ? g.alice : g.mallory;
      last = (await g.call('POST', `${BASE}/check`, user, check(), fixed)).statusCode;
    }
    assert.equal(last, 429, 'the route limit of one address answers before the account limits are spent');
  });
});

describe('the provider\'s server (SSRF)', () => {
  const real = (resolve?: (host: string) => Promise<readonly string[]>) => new ImapSourceProbe(resolve === undefined ? {} : { resolve });

  it('refuses addresses, internal names and other ports before any connection, and never looks them up', async () => {
    let lookups = 0;
    const h = await start({
      probe: real(() => {
        lookups += 1;
        return Promise.resolve(['10.0.0.1']);
      }),
    });
    const bad: Record<string, unknown>[] = [
      { host: '127.0.0.1', security: 'ssl' },
      { host: '169.254.169.254', security: 'ssl' },
      { host: 'localhost', security: 'ssl' },
      { host: 'imap.internal', security: 'ssl' },
      { host: 'imap.example.org', port: 25, security: 'ssl' },
      { host: 'imap.example.org', port: 143, security: 'ssl' },
      { host: 'imap.example.org', port: 993, security: 'starttls' },
    ];
    for (const extra of bad) {
      const response = await h.call('POST', `${BASE}/check`, h.alice, check({ preset: 'custom', ...extra }));
      assert.equal(response.statusCode, 422, JSON.stringify(extra));
      assert.equal(response.json<{ error: string }>().error, 'host_not_allowed', JSON.stringify(extra));
    }
    assert.equal(lookups, 0);
  });

  it('refuses a public-looking name that resolves to a private address, and a name that does not resolve', async () => {
    const h = await start({ probe: real((host) => (host === 'sneaky.example.org' ? Promise.resolve(['93.184.216.34', '10.9.9.9']) : Promise.reject(new Error('no answer')))) });
    const sneaky = await h.call('POST', `${BASE}/check`, h.alice, check({ preset: 'custom', host: 'sneaky.example.org', security: 'ssl' }));
    assert.equal(sneaky.json<{ error: string }>().error, 'host_not_allowed');
    const missing = await h.call('POST', `${BASE}/check`, h.alice, check({ preset: 'custom', host: 'missing.example.org', security: 'ssl' }));
    assert.equal(missing.json<{ error: string }>().error, 'cannot_connect');
    assert.match(missing.json<{ message: string }>().message, /could not be found/);
  });

  it('cannot be pointed elsewhere by a named provider: the host in the body is ignored', async () => {
    const h = await start({ probe: real(() => Promise.resolve(['10.0.0.1'])) });
    const response = await h.call('POST', `${BASE}/check`, h.alice, check({ preset: 'gmail', host: '127.0.0.1', port: 143, security: 'starttls' }));
    assert.equal(response.json<{ error: string }>().error, 'host_not_allowed', 'imap.gmail.com resolved to a private address in this test, and that is what was refused');
  });
});
