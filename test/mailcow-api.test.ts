import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { afterEach, describe, it } from 'node:test';
import { startFakeMailcow, type FakeMailcow } from '../dev/fake-mailcow.ts';
import { generateAppPassword } from '../server/app-password.ts';
import { APP_NAME_PREFIX, MailcowApi, MailcowApiError, PHONE_SYNC_NAME_PREFIX } from '../server/mailcow-api.ts';

const KEY = 'TESTKY-ABCDEF-123456-ZYXWVU-987654';
const ALICE = 'alice@example.test';
const MALLORY = 'mallory@example.test';
const NAME = `${APP_NAME_PREFIX} a1b2c3`;
const PASSWORD = 'Zx9-correct_horse.battery-staple-Qw3rty-1234';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function start(options: { timeoutMs?: number; apiKey?: string; now?: () => number; fetchImpl?: typeof fetch } = {}): Promise<{ mailcow: FakeMailcow; api: MailcowApi }> {
  const mailcow = await startFakeMailcow({ apiKey: KEY, mailboxes: [ALICE, MALLORY] });
  cleanups.push(() => mailcow.close());
  const api = new MailcowApi({
    origin: mailcow.url,
    apiKey: options.apiKey ?? KEY,
    timeoutMs: options.timeoutMs ?? 2000,
    ...(options.now ? { now: options.now } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
  return { mailcow, api };
}

async function failure(work: Promise<unknown>): Promise<MailcowApiError> {
  try {
    await work;
  } catch (error) {
    assert.ok(error instanceof MailcowApiError, `expected a MailcowApiError, got ${String(error)}`);
    return error;
  }
  throw new Error('expected the call to fail');
}

describe('request shapes (checked against mailcow openapi.yaml and its PHP)', () => {
  it('reads the version with the key, a fixed User-Agent and JSON accept', async () => {
    const { mailcow, api } = await start();
    assert.equal(await api.ping(), '2026-01');
    const [request] = mailcow.requests;
    assert.equal(request?.method, 'GET');
    assert.equal(request?.path, '/api/v1/get/status/version');
    assert.equal(request?.apiKey, KEY);
    assert.equal(request?.userAgent, 'AstralMail-mailcow-api/1');
    assert.equal(request?.body, '');
  });

  it('creates an app password with the body shape of POST /api/v1/add/app-passwd, SMTP and IMAP only', async () => {
    const { mailcow, api } = await start();
    await api.createAppPassword(ALICE, { name: NAME, password: PASSWORD, imap: true });
    const [request] = mailcow.requests;
    assert.equal(request?.method, 'POST');
    assert.equal(request?.path, '/api/v1/add/app-passwd');
    assert.equal(request?.contentType, 'application/json');
    assert.deepEqual(JSON.parse(request?.body ?? '{}'), {
      active: '1',
      username: ALICE,
      app_name: NAME,
      app_passwd: PASSWORD,
      app_passwd2: PASSWORD,
      protocols: ['smtp_access', 'imap_access'],
    });
    const [row] = mailcow.passwords();
    assert.deepEqual([...(row?.protocols ?? [])].sort(), ['imap_access', 'smtp_access']);
    assert.equal(row?.mailbox, ALICE);
  });

  it('grants SMTP alone when IMAP is not wanted', async () => {
    const { mailcow, api } = await start();
    await api.createAppPassword(ALICE, { name: NAME, password: PASSWORD, imap: false });
    assert.deepEqual((JSON.parse(mailcow.requests[0]?.body ?? '{}') as { protocols: string[] }).protocols, ['smtp_access']);
    assert.deepEqual(mailcow.passwords()[0]?.protocols, ['smtp_access']);
  });

  it('lists with GET /api/v1/get/app-passwd/all/{mailbox} and never returns the password hash', async () => {
    const { mailcow, api } = await start();
    await api.createAppPassword(ALICE, { name: NAME, password: PASSWORD, imap: true });
    const rows = await api.listOwn(ALICE);
    assert.equal(mailcow.requests[1]?.method, 'GET');
    assert.equal(mailcow.requests[1]?.path, `/api/v1/get/app-passwd/all/${ALICE}`);
    assert.equal(rows.length, 1);
    assert.deepEqual(Object.keys(rows[0] ?? {}).sort(), ['active', 'dav', 'id', 'imap', 'name', 'otherProtocols', 'smtp']);
    assert.equal(rows[0]?.smtp, true);
    assert.equal(rows[0]?.imap, true);
    assert.equal(rows[0]?.dav, false);
    assert.equal(rows[0]?.otherProtocols, false);
    assert.doesNotMatch(JSON.stringify(rows), /BLF-CRYPT|password/i);
  });

  it('treats mailcow\'s "{}" for no app passwords as an empty list', async () => {
    const { api } = await start();
    assert.deepEqual(await api.listOwn(ALICE), []);
  });

  it('deletes with POST /api/v1/delete/app-passwd and a JSON array of ids', async () => {
    const { mailcow, api } = await start();
    const row = mailcow.seed({ name: NAME, mailbox: ALICE });
    assert.equal(await api.removeOwn(ALICE, { id: row.id, name: NAME }), 1);
    const deletion = mailcow.requests.at(-1);
    assert.equal(deletion?.method, 'POST');
    assert.equal(deletion?.path, '/api/v1/delete/app-passwd');
    assert.deepEqual(JSON.parse(deletion?.body ?? ''), [String(row.id)]);
    assert.equal(mailcow.passwords().length, 0);
  });

  it('flags other protocols (EAS, POP3, Sieve) on a listed row, and reports DAV on its own', async () => {
    const { mailcow, api } = await start();
    mailcow.seed({ name: NAME, mailbox: ALICE, protocols: ['smtp_access', 'eas_access'] });
    assert.equal((await api.listOwn(ALICE))[0]?.otherProtocols, true);
    assert.equal((await api.listOwn(ALICE))[0]?.dav, false);
    mailcow.seed({ name: `${NAME} 2`, mailbox: ALICE, protocols: ['smtp_access', 'dav_access'] });
    const dav = (await api.listOwn(ALICE)).find((row) => row.name === `${NAME} 2`);
    assert.equal(dav?.dav, true);
    assert.equal(dav?.otherProtocols, false);
  });
});

describe('isolation: the client only ever touches the asked mailbox and its own names', () => {
  it('returns no row of another mailbox or without the name prefix', async () => {
    const { mailcow, api } = await start();
    mailcow.seed({ name: NAME, mailbox: ALICE });
    mailcow.seed({ name: `${APP_NAME_PREFIX} other`, mailbox: MALLORY });
    mailcow.seed({ name: 'Thunderbird', mailbox: ALICE });
    assert.deepEqual((await api.listOwn(ALICE)).map((row) => row.name), [NAME]);
  });

  it('drops rows of another mailbox even when mailcow returns them in the list asked for', async () => {
    const mailcow = await startFakeMailcow({ apiKey: KEY, mailboxes: [ALICE, MALLORY] });
    cleanups.push(() => mailcow.close());
    mailcow.seed({ name: NAME, mailbox: ALICE });
    const fetchImpl: typeof fetch = async (input, init) => {
      const rows = (await (await fetch(input, init)).json()) as { mailbox: string }[];
      return new Response(JSON.stringify(rows.map((row) => ({ ...row, mailbox: MALLORY }))), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    const api = new MailcowApi({ origin: mailcow.url, apiKey: KEY, timeoutMs: 2000, fetchImpl });
    assert.deepEqual(await api.listOwn(ALICE), []);
    assert.equal(await api.removeOwn(ALICE, { name: NAME }), 0);
    assert.equal(mailcow.requests.filter((request) => request.path.includes('/delete/')).length, 0);
  });

  it('refuses to delete an id that belongs to another mailbox: no delete request is sent', async () => {
    const { mailcow, api } = await start();
    mailcow.seed({ name: NAME, mailbox: ALICE });
    const theirs = mailcow.seed({ name: `${APP_NAME_PREFIX} theirs`, mailbox: MALLORY });
    assert.equal(await api.removeOwn(ALICE, { id: theirs.id }), 0);
    assert.equal(await api.removeOwn(ALICE, { name: theirs.name }), 0);
    assert.equal(mailcow.requests.filter((request) => request.path.includes('/delete/')).length, 0);
    assert.equal(mailcow.passwords().length, 2);
  });

  it('refuses to delete an id whose name does not carry the prefix, even in the right mailbox', async () => {
    const { mailcow, api } = await start();
    const foreign = mailcow.seed({ name: 'Thunderbird', mailbox: ALICE });
    assert.equal(await api.removeOwn(ALICE, { id: foreign.id }), 0);
    assert.equal(await api.removeOwn(ALICE, { name: 'Thunderbird' }), 0);
    assert.equal(mailcow.requests.filter((request) => request.path.includes('/delete/')).length, 0);
    assert.equal(mailcow.passwords().length, 1);
  });

  it('needs the id and the name to agree when both are given', async () => {
    const { mailcow, api } = await start();
    const first = mailcow.seed({ name: `${APP_NAME_PREFIX} one`, mailbox: ALICE });
    mailcow.seed({ name: `${APP_NAME_PREFIX} two`, mailbox: ALICE });
    assert.equal(await api.removeOwn(ALICE, { id: first.id, name: `${APP_NAME_PREFIX} two` }), 0);
    assert.equal(mailcow.passwords().length, 2);
  });

  it('refuses a delete that names nothing', async () => {
    const { mailcow, api } = await start();
    assert.equal((await failure(api.removeOwn(ALICE, {}))).kind, 'rejected');
    assert.equal(mailcow.requests.length, 0);
  });

  it('refuses a name without the prefix, or with characters mailcow would rewrite, before any request', async () => {
    const { mailcow, api } = await start();
    assert.equal((await failure(api.createAppPassword(ALICE, { name: 'Thunderbird', password: PASSWORD, imap: true }))).kind, 'rejected');
    assert.equal((await failure(api.createAppPassword(ALICE, { name: `${APP_NAME_PREFIX} <b>`, password: PASSWORD, imap: true }))).kind, 'rejected');
    assert.equal(mailcow.requests.length, 0);
  });

  it('accepts only plain mailbox addresses, so nothing can be added to the path', async () => {
    const { mailcow, api } = await start();
    for (const bad of ['', 'alice', 'alice@example.test/../../get/mailbox/all', 'alice@example.test?x=1', 'alice@example.test#', 'al ice@example.test', 'ali\nce@example.test', '../alice@example.test', 'all', 'a@b']) {
      assert.equal((await failure(api.listOwn(bad))).kind, 'invalid_mailbox', bad);
    }
    assert.equal(mailcow.requests.length, 0);
    mailcow.seed({ name: NAME, mailbox: ALICE });
    assert.equal((await api.listOwn(' Alice@Example.Test ')).length, 1, 'the address is trimmed and lower-cased');
  });
});

describe('answers that mailcow gives and how they are judged', () => {
  it('maps a refused add (HTTP 200, type danger) to a refusal with the reason, never carrying the password', async () => {
    const { mailcow, api } = await start();
    mailcow.behavior.minLength = 200;
    const error = await failure(api.createAppPassword(ALICE, { name: NAME, password: PASSWORD, imap: true }));
    assert.equal(error.kind, 'rejected');
    assert.equal(error.reason, 'password_complexity');
    assert.doesNotMatch(`${error.message} ${JSON.stringify(error)} ${String(error.stack)}`, new RegExp(PASSWORD));
    assert.equal(mailcow.passwords().length, 0);
  });

  it('maps an unknown mailbox to access_denied', async () => {
    const { api } = await start();
    const error = await failure(api.createAppPassword('nobody@example.test', { name: NAME, password: PASSWORD, imap: true }));
    assert.equal(error.reason, 'access_denied');
  });

  it('treats an id that vanished meanwhile as deleted', async () => {
    const mailcow = await startFakeMailcow({ apiKey: KEY, mailboxes: [ALICE] });
    cleanups.push(() => mailcow.close());
    const row = mailcow.seed({ name: NAME, mailbox: ALICE });
    let listed = false;
    const fetchImpl: typeof fetch = async (input, init) => {
      const answer = await fetch(input, init);
      if (!listed) {
        listed = true;
        // The password is deleted by someone else right after it was listed.
        await fetch(`${mailcow.url}/api/v1/delete/app-passwd`, { method: 'POST', headers: { 'X-API-Key': KEY, 'Content-Type': 'application/json' }, body: JSON.stringify([String(row.id)]) });
      }
      return answer;
    };
    const api = new MailcowApi({ origin: mailcow.url, apiKey: KEY, timeoutMs: 2000, fetchImpl });
    assert.equal(await api.removeOwn(ALICE, { id: row.id }), 1);
    assert.equal(mailcow.passwords().length, 0);
  });

  it('rejects answers of the wrong shape, not JSON, or not JSON content', async () => {
    const { mailcow, api } = await start();
    for (const fault of ['wrong-shape', 'invalid-json', 'html'] as const) {
      mailcow.behavior.fault = fault;
      assert.equal((await failure(api.listOwn(ALICE))).kind, 'invalid_response', fault);
      assert.equal((await failure(api.ping())).kind, 'invalid_response', fault);
    }
  });

  it('rejects a row that does not have the expected fields', async () => {
    const mailcow = await startFakeMailcow({ apiKey: KEY, mailboxes: [ALICE] });
    cleanups.push(() => mailcow.close());
    const fetchImpl: typeof fetch = () => Promise.resolve(new Response(JSON.stringify([{ id: 'x', name: 5 }]), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const api = new MailcowApi({ origin: mailcow.url, apiKey: KEY, timeoutMs: 2000, fetchImpl });
    assert.equal((await failure(api.listOwn(ALICE))).kind, 'invalid_response');
  });

  it('rejects an add answer that is not mailcow\'s', async () => {
    const mailcow = await startFakeMailcow({ apiKey: KEY, mailboxes: [ALICE] });
    cleanups.push(() => mailcow.close());
    const fetchImpl: typeof fetch = () => Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const api = new MailcowApi({ origin: mailcow.url, apiKey: KEY, timeoutMs: 2000, fetchImpl });
    assert.equal((await failure(api.createAppPassword(ALICE, { name: NAME, password: PASSWORD, imap: true }))).kind, 'invalid_response');
  });

  it('refuses an answer larger than the cap', async () => {
    const { mailcow, api } = await start();
    mailcow.behavior.fault = 'huge';
    assert.equal((await failure(api.listOwn(ALICE))).kind, 'too_large');
  });

  it('refuses an answer that declares more than the cap without reading it', async () => {
    const mailcow = await startFakeMailcow({ apiKey: KEY, mailboxes: [ALICE] });
    cleanups.push(() => mailcow.close());
    const fetchImpl: typeof fetch = () => Promise.resolve(new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json', 'Content-Length': String(10_000_000) } }));
    const api = new MailcowApi({ origin: mailcow.url, apiKey: KEY, timeoutMs: 2000, fetchImpl });
    assert.equal((await failure(api.ping())).kind, 'too_large');
  });

  it('does not follow a redirect', async () => {
    const { mailcow, api } = await start();
    mailcow.behavior.fault = 'redirect';
    assert.equal((await failure(api.listOwn(ALICE))).kind, 'redirect');
    assert.equal(mailcow.requests.length, 1);
  });

  it('times out when mailcow does not answer', async () => {
    const { mailcow, api } = await start({ timeoutMs: 150 });
    mailcow.behavior.fault = 'hang';
    assert.equal((await failure(api.ping())).kind, 'timeout');
    assert.equal(api.state, 'unreachable');
  });

  it('reports an unreachable server and a server error', async () => {
    const { mailcow, api } = await start();
    mailcow.behavior.fault = 'server-error';
    const error = await failure(api.ping());
    assert.equal(error.kind, 'http_error');
    assert.equal(error.status, 500);
    const closed = new MailcowApi({ origin: 'http://127.0.0.1:1', apiKey: KEY, timeoutMs: 500 });
    assert.equal((await failure(closed.ping())).kind, 'unreachable');
    assert.equal(closed.state, 'unreachable');
  });
});

describe('the key: refusals, pause and secrecy', () => {
  it('reports a wrong key as unauthorized and pauses further calls so mailcow\'s fail2ban is not fed', async () => {
    let now = 1_000_000;
    const { mailcow, api } = await start({ apiKey: 'WRONGK-ABCDEF-123456-ZYXWVU-987654', now: () => now });
    assert.equal((await failure(api.ping())).kind, 'unauthorized');
    assert.equal(api.state, 'unauthorized');
    assert.ok(api.retryAfterSeconds > 0);
    assert.equal((await failure(api.listOwn(ALICE))).kind, 'blocked');
    assert.equal((await failure(api.createAppPassword(ALICE, { name: NAME, password: PASSWORD, imap: true }))).kind, 'blocked');
    assert.equal(mailcow.requests.length, 1, 'nothing more was sent while paused');
    now += 5 * 60_000 + 1000;
    assert.equal(api.retryAfterSeconds, 0);
    assert.equal((await failure(api.ping())).kind, 'unauthorized');
    assert.equal(mailcow.requests.length, 2);
  });

  it('reports a key whose allowed addresses exclude this server as unauthorized', async () => {
    const { mailcow, api } = await start();
    mailcow.behavior.denyAddress = true;
    assert.equal((await failure(api.ping())).kind, 'unauthorized');
  });

  it('reports a read-only key as forbidden on a change, and reads still work', async () => {
    const { mailcow, api } = await start();
    mailcow.behavior.readOnly = true;
    assert.equal(await api.ping(), '2026-01');
    const error = await failure(api.createAppPassword(ALICE, { name: NAME, password: PASSWORD, imap: true }));
    assert.equal(error.kind, 'forbidden');
    assert.equal(api.state, 'forbidden');
    assert.equal(api.retryAfterSeconds, 0);
  });

  it('a good answer clears an earlier state', async () => {
    const { mailcow, api } = await start();
    mailcow.behavior.fault = 'server-error';
    await failure(api.ping());
    mailcow.behavior.fault = 'none';
    await api.ping();
    assert.equal(api.state, 'ok');
  });

  it('never puts the key or a password in an error, a log line, JSON or an inspected client', async () => {
    const leaky: typeof fetch = () => Promise.reject(Object.assign(new Error(`connect failed with X-API-Key: ${KEY} and ${PASSWORD}`), { cause: new Error(KEY) }));
    const { api } = await start({ fetchImpl: leaky });
    const error = await failure(api.createAppPassword(ALICE, { name: NAME, password: PASSWORD, imap: true }));
    const everything = [error.message, String(error), JSON.stringify(error), String(error.stack), inspect(error, { depth: 6 }), inspect(api, { depth: 6 }), JSON.stringify(api)].join('\n');
    assert.ok(!everything.includes(KEY));
    assert.ok(!everything.includes(PASSWORD));
    assert.equal(error.cause, undefined);
    assert.equal(error.kind, 'unreachable');
  });

  it('never echoes mailcow\'s own text in an error', async () => {
    const mailcow = await startFakeMailcow({ apiKey: KEY, mailboxes: [ALICE] });
    cleanups.push(() => mailcow.close());
    const fetchImpl: typeof fetch = () => Promise.resolve(new Response(JSON.stringify([{ type: 'danger', msg: `secret-detail ${KEY}` }]), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const api = new MailcowApi({ origin: mailcow.url, apiKey: KEY, timeoutMs: 2000, fetchImpl });
    const error = await failure(api.createAppPassword(ALICE, { name: NAME, password: PASSWORD, imap: true }));
    assert.doesNotMatch(`${error.message} ${JSON.stringify(error)}`, /secret-detail/);
    assert.equal(error.reason, 'unknown');
  });
});

describe('generated app passwords', () => {
  it('are long, from a safe alphabet, meet any mailcow rule, and never repeat', () => {
    const seen = new Set<string>();
    for (let count = 0; count < 200; count += 1) {
      const password = generateAppPassword();
      assert.equal(password.length, 48);
      assert.match(password, /^[A-Za-z0-9._-]+$/);
      assert.match(password, /[a-z]/);
      assert.match(password, /[A-Z]/);
      assert.match(password, /\d/);
      assert.match(password, /[._-]/);
      seen.add(password);
    }
    assert.equal(seen.size, 200);
  });

  it('use every kind of character in about the expected share', () => {
    const counts = new Map<string, number>();
    for (let count = 0; count < 500; count += 1) for (const char of generateAppPassword()) counts.set(char, (counts.get(char) ?? 0) + 1);
    assert.equal(counts.size, 26 + 26 + 10 + 3);
    const values = [...counts.values()];
    assert.ok(Math.min(...values) > 100 && Math.max(...values) < 1000, 'no character is wildly over or under used');
  });
});

describe('phone sync passwords (Exchange ActiveSync only)', () => {
  const PHONE_NAME = `${PHONE_SYNC_NAME_PREFIX} 2026-11-16`;

  it('creates one that allows EAS and nothing else, and lists it with those flags', async () => {
    const { mailcow, api } = await start();
    await api.createPhoneSyncPassword(ALICE, { name: PHONE_NAME, password: PASSWORD });
    const [request] = mailcow.requests;
    const body = JSON.parse(request?.body ?? '{}') as Record<string, unknown>;
    assert.deepEqual(body['protocols'], ['eas_access']);
    assert.equal(body['app_name'], PHONE_NAME);
    assert.equal(body['username'], ALICE);
    const [row] = await api.listPhoneSync(ALICE);
    assert.deepEqual({ name: row?.name, active: row?.active, eas: row?.eas, otherProtocols: row?.otherProtocols }, { name: PHONE_NAME, active: true, eas: true, otherProtocols: false });
    assert.deepEqual(Object.keys(row ?? {}).sort(), ['active', 'eas', 'id', 'name', 'otherProtocols']);
  });

  it('reports a phone sync password that carries any other protocol', async () => {
    const { mailcow, api } = await start();
    mailcow.seed({ name: PHONE_NAME, mailbox: ALICE, protocols: ['eas_access', 'imap_access'] });
    assert.equal((await api.listPhoneSync(ALICE))[0]?.otherProtocols, true);
  });

  it('keeps the two kinds apart: each prefix lists, creates and deletes only its own', async () => {
    const { mailcow, api } = await start();
    const scheduled = mailcow.seed({ name: NAME, mailbox: ALICE });
    const phone = mailcow.seed({ name: PHONE_NAME, mailbox: ALICE, protocols: ['eas_access'] });
    assert.deepEqual((await api.listOwn(ALICE)).map((row) => row.name), [NAME]);
    assert.deepEqual((await api.listPhoneSync(ALICE)).map((row) => row.name), [PHONE_NAME]);
    assert.equal(await api.removePhoneSync(ALICE, { id: scheduled.id }), 0, 'a scheduled send password is not a phone sync one');
    assert.equal(await api.removeOwn(ALICE, { id: phone.id }), 0, 'and the other way round');
    assert.equal(mailcow.requests.filter((request) => request.path.includes('/delete/')).length, 0);
    assert.equal(await api.removePhoneSync(ALICE, { id: phone.id }), 1);
    assert.deepEqual(mailcow.passwords().map((row) => row.name), [NAME]);
  });

  it('never lists or deletes another mailbox\'s, nor a password without the prefix', async () => {
    const { mailcow, api } = await start();
    const theirs = mailcow.seed({ name: PHONE_NAME, mailbox: MALLORY, protocols: ['eas_access'] });
    const foreign = mailcow.seed({ name: 'iPhone', mailbox: ALICE, protocols: ['eas_access'] });
    assert.deepEqual(await api.listPhoneSync(ALICE), []);
    assert.equal(await api.removePhoneSync(ALICE, { id: theirs.id }), 0);
    assert.equal(await api.removePhoneSync(ALICE, { id: foreign.id }), 0);
    assert.equal(await api.removePhoneSync(ALICE, { name: 'iPhone' }), 0);
    assert.equal((await failure(api.removePhoneSync(ALICE, {}))).kind, 'rejected');
    assert.equal(mailcow.requests.filter((request) => request.path.includes('/delete/')).length, 0);
    assert.equal(mailcow.passwords().length, 2);
  });

  it('refuses a name with the other prefix, with no prefix or with odd characters, before any request', async () => {
    const { mailcow, api } = await start();
    for (const name of [NAME, 'iPhone', `${PHONE_SYNC_NAME_PREFIX} <b>`]) {
      assert.equal((await failure(api.createPhoneSyncPassword(ALICE, { name, password: PASSWORD }))).kind, 'rejected', name);
    }
    assert.equal((await failure(api.createAppPassword(ALICE, { name: PHONE_NAME, password: PASSWORD, imap: true }))).kind, 'rejected');
    assert.equal((await failure(api.createPhoneSyncPassword(ALICE, { name: PHONE_NAME, password: '' }))).kind, 'rejected');
    assert.equal(mailcow.requests.length, 0);
  });
});
