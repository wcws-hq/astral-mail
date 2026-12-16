import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  ALERT_WINDOW_MS,
  COALESCE_MS,
  MAX_ACTIONS,
  MAX_BROWSERS,
  MAX_FAILURES,
  MAX_FILE_BYTES,
  MAX_SUCCESSES,
  MAX_USERS,
  describeClient,
  parseUserAgent,
  SignInLog,
  truncateIp,
  type ClientInfo,
  type SignInInput,
} from '../server/audit.ts';
import { loadConfig } from '../server/config.ts';

const CHROME_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const FIREFOX_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0';
const EDGE_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.2592.81';
const SAFARI_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const SAFARI_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15';
const CHROME_ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const OPERA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36 OPR/111.0.0.0';
const CHROME_LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

describe('parseUserAgent', () => {
  it('names the browser with its major version and the system', () => {
    assert.deepEqual(parseUserAgent(CHROME_MAC), { browser: 'Chrome 126', os: 'macOS' });
    assert.deepEqual(parseUserAgent(FIREFOX_WIN), { browser: 'Firefox 128', os: 'Windows' });
    assert.deepEqual(parseUserAgent(EDGE_WIN), { browser: 'Edge 126', os: 'Windows' });
    assert.deepEqual(parseUserAgent(SAFARI_IPHONE), { browser: 'Safari 17', os: 'iOS' });
    assert.deepEqual(parseUserAgent(SAFARI_MAC), { browser: 'Safari 17', os: 'macOS' });
    assert.deepEqual(parseUserAgent(CHROME_ANDROID), { browser: 'Chrome 126', os: 'Android' });
    assert.deepEqual(parseUserAgent(OPERA), { browser: 'Opera 111', os: 'Windows' });
    assert.deepEqual(parseUserAgent(CHROME_LINUX), { browser: 'Chrome 126', os: 'Linux' });
  });

  it('says unknown for anything it cannot read, and never throws', () => {
    assert.deepEqual(parseUserAgent(undefined), { browser: 'Unknown browser', os: 'Unknown system' });
    assert.deepEqual(parseUserAgent(''), { browser: 'Unknown browser', os: 'Unknown system' });
    assert.deepEqual(parseUserAgent('curl/8.4.0'), { browser: 'Unknown browser', os: 'Unknown system' });
    assert.equal(parseUserAgent('x'.repeat(100_000)).browser, 'Unknown browser');
  });

  it('stores nothing from a header beyond the browser, version and system', () => {
    const parsed = parseUserAgent(`${CHROME_MAC} secret-token-abc123`);
    assert.ok(!JSON.stringify(parsed).includes('secret-token'));
  });
});

describe('truncateIp', () => {
  it('keeps the /24 of an IPv4 address and the /48 of an IPv6 address', () => {
    assert.equal(truncateIp('203.0.113.77'), '203.0.113.0/24');
    assert.equal(truncateIp('2001:db8:abcd:12:1:2:3:4'), '2001:db8:abcd::/48');
    assert.equal(truncateIp('2001:db8::1'), '2001:db8:0::/48');
    assert.equal(truncateIp('::ffff:198.51.100.9'), '198.51.100.0/24');
  });

  it('never returns the full address, and says unknown for text that is not an address', () => {
    assert.ok(!truncateIp('203.0.113.77').includes('77'));
    assert.equal(truncateIp('not an address'), 'unknown');
    assert.equal(truncateIp(''), 'unknown');
  });

  it('describes a client without the raw User-Agent or address', () => {
    const client = describeClient(FIREFOX_WIN, '192.0.2.200');
    assert.deepEqual(client, { browser: 'Firefox 128', os: 'Windows', ip: '192.0.2.0/24' });
  });
});

const client = (browser: string, os = 'Windows', ip = '192.0.2.0/24'): ClientInfo => ({ browser, os, ip });
const input = (browser: string, extra: Partial<SignInInput> = {}, os = 'Windows'): SignInInput => ({ method: 'password', client: client(browser, os), ...extra });

function logAt(clock: { now: number }, extra: { path?: string } = {}): Promise<SignInLog> {
  return SignInLog.open({ secret: 'audit-test-secret-audit-test-secret', now: () => clock.now, ...extra });
}

describe('SignInLog', () => {
  it('lists events newest first with method, result, browser and network', async () => {
    const clock = { now: 1_000 };
    const log = await logAt(clock);
    log.recordSuccess('Alice@Example.test', input('Chrome 126'));
    clock.now = 2_000;
    log.recordFailure('alice@example.test', 'failure', { method: 'passkey', client: client('Firefox 128') });
    const events = log.list('ALICE@example.test');
    assert.equal(events.length, 2);
    assert.deepEqual(events.map((event) => [event.result, event.method, event.browser, event.ip]), [
      ['failure', 'passkey', 'Firefox 128', '192.0.2.0/24'],
      ['success', 'password', 'Chrome 126', '192.0.2.0/24'],
    ]);
    assert.deepEqual(log.list('nobody@example.test'), []);
  });

  it('keeps each account to its own events', async () => {
    const log = await logAt({ now: 1 });
    log.recordSuccess('a@example.test', input('Chrome 126'));
    log.recordSuccess('b@example.test', input('Firefox 128'));
    assert.deepEqual(log.list('a@example.test').map((event) => event.browser), ['Chrome 126']);
    assert.deepEqual(log.list('b@example.test').map((event) => event.browser), ['Firefox 128']);
  });

  it('caps successes and failures separately, so guessing cannot push real sign-ins out', async () => {
    const clock = { now: 0 };
    const log = await logAt(clock);
    for (let index = 0; index < MAX_SUCCESSES + 10; index += 1) {
      clock.now += 1;
      log.recordSuccess('a@example.test', { method: 'password', client: client('Chrome 126', 'macOS', `10.0.${index % 250}.0/24`) });
    }
    // Different networks each time, so nothing is merged.
    for (let index = 0; index < MAX_FAILURES + 15; index += 1) {
      clock.now += 1;
      log.recordFailure('a@example.test', 'failure', { method: 'password', client: client('curl', 'Linux', `172.16.${index}.0/24`) });
    }
    const events = log.list('a@example.test');
    assert.equal(events.filter((event) => event.result === 'success').length, MAX_SUCCESSES);
    assert.equal(events.filter((event) => event.result === 'failure').length, MAX_FAILURES);
    assert.equal(events.length, MAX_SUCCESSES + MAX_FAILURES);
    const newestSuccess = events.find((event) => event.result === 'success');
    assert.equal(newestSuccess?.ip, `10.0.${(MAX_SUCCESSES + 9) % 250}.0/24`);
  });

  it('merges repeated failures from one client into a count, until the window passes', async () => {
    const clock = { now: 1_000 };
    const log = await logAt(clock);
    log.recordSuccess('a@example.test', input('Chrome 126'));
    for (let index = 0; index < 5; index += 1) {
      clock.now += 1_000;
      log.recordFailure('a@example.test', 'failure', input('curl'));
    }
    let failures = log.list('a@example.test').filter((event) => event.result === 'failure');
    assert.equal(failures.length, 1);
    assert.equal(failures[0]?.count, 5);
    clock.now += COALESCE_MS + 1;
    log.recordFailure('a@example.test', 'failure', input('curl'));
    failures = log.list('a@example.test').filter((event) => event.result === 'failure');
    assert.equal(failures.length, 2);
    clock.now += 1;
    log.recordFailure('a@example.test', 'blocked', input('curl'));
    assert.equal(log.list('a@example.test').filter((event) => event.result === 'blocked').length, 1);
  });

  it('records no failure for an address that never signed in, so random guesses cannot grow the log', async () => {
    const log = await logAt({ now: 1 });
    assert.equal(log.recordFailure('stranger@example.test', 'failure', input('curl')), undefined);
    assert.deepEqual(log.list('stranger@example.test'), []);
  });

  it('flags a browser the account has not used, but not the first sign-in or a familiar browser', async () => {
    const log = await logAt({ now: 1 });
    assert.equal(log.recordSuccess('a@example.test', input('Chrome 126', {}, 'macOS')).unfamiliar, false, 'nothing to compare with yet');
    assert.equal(log.recordSuccess('a@example.test', input('Chrome 127', {}, 'macOS')).unfamiliar, false, 'a browser update is not a new browser');
    const fresh = log.recordSuccess('a@example.test', input('Firefox 128', {}, 'Windows'));
    assert.equal(fresh.unfamiliar, true);
    assert.equal(fresh.event.newBrowser, true);
    assert.equal(log.recordSuccess('a@example.test', input('Firefox 129', {}, 'Windows')).unfamiliar, false, 'it is familiar after the first time');
    assert.equal(log.recordSuccess('b@example.test', input('Firefox 128', {}, 'Windows')).unfamiliar, false, 'another account starts fresh');
  });

  it('remembers only the most recent browsers', async () => {
    const log = await logAt({ now: 1 });
    log.recordSuccess('a@example.test', input('Chrome 1', {}, 'os-0'));
    for (let index = 1; index <= MAX_BROWSERS; index += 1) log.recordSuccess('a@example.test', input('Chrome 1', {}, `os-${index}`));
    assert.equal(log.recordSuccess('a@example.test', input('Chrome 1', {}, 'os-0')).unfamiliar, true, 'the oldest was forgotten');
  });

  it('reports the newest unfamiliar sign-in only while it is recent', async () => {
    const clock = { now: 1_000 };
    const log = await logAt(clock);
    log.recordSuccess('a@example.test', input('Chrome 126', {}, 'macOS'));
    assert.equal(log.latestUnfamiliar('a@example.test'), undefined);
    clock.now += 10;
    const fresh = log.recordSuccess('a@example.test', input('Firefox 128'));
    assert.equal(log.latestUnfamiliar('a@example.test')?.id, fresh.event.id);
    clock.now += ALERT_WINDOW_MS + 1;
    assert.equal(log.latestUnfamiliar('a@example.test'), undefined);
  });

  it('ties a passkey label to the client address, expires it and spends it', async () => {
    const clock = { now: 1_000 };
    const log = await logAt(clock);
    log.noteProof('203.0.113.5');
    assert.equal(log.methodFor('203.0.113.5'), 'passkey');
    assert.equal(log.methodFor('198.51.100.1'), 'password');
    log.spendProof('203.0.113.5');
    assert.equal(log.methodFor('203.0.113.5'), 'password');
    log.noteProof('203.0.113.5');
    clock.now += 3 * 60_000;
    assert.equal(log.methodFor('203.0.113.5'), 'password');
  });

  it('drops the account that was active longest ago when it holds too many', async () => {
    const log = await logAt({ now: 1 });
    for (let index = 0; index <= MAX_USERS; index += 1) log.recordSuccess(`user${index}@example.test`, input('Chrome 126'));
    assert.deepEqual(log.list('user0@example.test'), []);
    assert.equal(log.list(`user${MAX_USERS}@example.test`).length, 1);
  });
});

describe('SignInLog file', () => {
  const tempFile = async (): Promise<string> => path.join(await mkdtemp(path.join(os.tmpdir(), 'audit-test-')), 'signins.json');

  it('writes a 0600 file that holds no address, User-Agent or secret, and reloads it', async () => {
    const file = await tempFile();
    const clock = { now: 5_000 };
    const log = await logAt(clock, { path: file });
    assert.equal(log.persistent, true);
    log.recordSuccess('a@example.test', { method: 'passkey', client: describeClient(CHROME_MAC, '203.0.113.77') });
    await log.flush();
    const text = await readFile(file, 'utf8');
    assert.ok(!text.includes('203.0.113.77'));
    assert.ok(!text.includes('Mozilla'));
    assert.ok(!text.includes('audit-test-secret'));
    assert.equal((await stat(file)).mode & 0o777, 0o600);

    const again = await logAt(clock, { path: file });
    assert.deepEqual(again.list('a@example.test').map((event) => [event.method, event.browser, event.ip]), [['passkey', 'Chrome 126', '203.0.113.0/24']]);
    assert.equal(again.recordSuccess('a@example.test', { method: 'password', client: describeClient(CHROME_MAC, '203.0.113.1') }).unfamiliar, false, 'the known browsers survive a restart');
    assert.equal(again.recordSuccess('a@example.test', { method: 'password', client: describeClient(FIREFOX_WIN, '203.0.113.1') }).unfamiliar, true);
  });

  it('is in memory without a path', async () => {
    const log = await logAt({ now: 1 });
    assert.equal(log.persistent, false);
    log.recordSuccess('a@example.test', input('Chrome 126'));
    await log.flush();
  });

  it('refuses a damaged file and leaves it untouched', async () => {
    const file = await tempFile();
    await writeFile(file, '{"version":1,"users":{"a@example.test":{"successes":"nope"}}}');
    await assert.rejects(logAt({ now: 1 }, { path: file }), /AUDIT_STORE_PATH: the sign-in log is damaged/);
    assert.equal(await readFile(file, 'utf8'), '{"version":1,"users":{"a@example.test":{"successes":"nope"}}}');
    await writeFile(file, 'not json');
    await assert.rejects(logAt({ now: 1 }, { path: file }), /damaged/);
  });

  it('fails startup, naming the variable, when it cannot write', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'audit-test-'));
    await writeFile(path.join(dir, 'blocker'), 'x');
    await assert.rejects(logAt({ now: 1 }, { path: path.join(dir, 'blocker', 'signins.json') }), /AUDIT_STORE_PATH/);
  });

  it('keeps running in memory when a later write fails, and says so', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'audit-test-'));
    const codes: string[] = [];
    const log = await SignInLog.open({ secret: 'audit-test-secret-audit-test-secret', path: path.join(dir, 'sub', 'signins.json'), onWriteError: (code) => codes.push(code) });
    // The directory is replaced by a plain file, so the next write cannot succeed.
    await rm(path.join(dir, 'sub'), { recursive: true });
    await writeFile(path.join(dir, 'sub'), 'x');
    log.recordSuccess('a@example.test', input('Chrome 126'));
    await log.flush();
    assert.equal(codes.length, 1);
    assert.equal(log.list('a@example.test').length, 1);
  });

  it('survives a 500-digit User-Agent version through flush() and open()', async () => {
    const file = await tempFile();
    const clock = { now: 7_000 };
    const log = await logAt(clock, { path: file });
    const hostile = `Mozilla/5.0 Chrome/${'9'.repeat(500)}`;
    const info = describeClient(hostile, '203.0.113.9');
    assert.ok(info.browser.length <= 64 && info.os.length <= 64);
    log.recordSuccess('a@example.test', { method: 'password', client: info });
    // Even a caller that hands over oversized labels cannot put an event on disk that the loader would not accept.
    log.recordSuccess('a@example.test', { method: 'password', client: { browser: 'B'.repeat(500), os: 'O'.repeat(500), ip: 'I'.repeat(500) } });
    log.recordFailure('a@example.test', 'failure', { method: 'password', client: { browser: 'B'.repeat(500), os: 'O'.repeat(500), ip: 'I'.repeat(500) } });
    await log.flush();
    const again = await logAt(clock, { path: file });
    assert.equal(again.list('a@example.test').length, 3);
    assert.ok(again.list('a@example.test').every((event) => event.browser.length <= 64 && event.os.length <= 64 && event.ip.length <= 64));
  });

  it('drops events that do not fit instead of refusing to start', async () => {
    const file = await tempFile();
    const good = { id: 'abc', at: 5, method: 'password', result: 'success', ip: '192.0.2.0/24', browser: 'Chrome 126', os: 'Windows', count: 1, newBrowser: false };
    const bad = { ...good, id: 'bad', browser: 'Chrome '.padEnd(500, '1') };
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        users: { 'a@example.test': { successes: [bad, good], failures: [{ nonsense: true }], browsers: ['abcdef', 'x'.repeat(200), 7] }, ['u'.repeat(300)]: { successes: [], failures: [], browsers: [] } },
      }),
    );
    const log = await logAt({ now: 9 }, { path: file });
    assert.deepEqual(log.list('a@example.test').map((event) => event.id), ['abc']);
    assert.deepEqual(log.list('u'.repeat(300)), []);
    assert.equal(log.recordSuccess('a@example.test', input('Chrome 126')).unfamiliar, true, 'the one valid browser entry was kept');
  });

  it('never writes past the byte cap, dropping the accounts active longest ago, and reloads what it wrote', async () => {
    const file = await tempFile();
    const clock = { now: 1 };
    const log = await logAt(clock, { path: file });
    const wide = { browser: 'B'.repeat(20), os: 'O'.repeat(20), ip: 'I'.repeat(20) };
    for (let index = 0; index < MAX_USERS; index += 1) {
      const name = `user${index}@example.test`;
      for (let n = 0; n < MAX_SUCCESSES; n += 1) log.recordSuccess(name, { method: 'password', client: wide });
      for (let n = 0; n < MAX_FAILURES; n += 1) log.recordFailure(name, 'failure', { method: 'password', client: { ...wide, ip: `${n}.${'I'.repeat(17)}` } });
      clock.now += 1_000_000;
    }
    await log.flush();
    assert.ok((await stat(file)).size <= MAX_FILE_BYTES);
    assert.deepEqual(log.list('user0@example.test'), [], 'the least recently active account was dropped');
    assert.equal(log.list(`user${MAX_USERS - 1}@example.test`).length, MAX_SUCCESSES + MAX_FAILURES);
    const again = await logAt(clock, { path: file });
    assert.equal(again.list(`user${MAX_USERS - 1}@example.test`).length, MAX_SUCCESSES + MAX_FAILURES);
    assert.deepEqual(again.list('user0@example.test'), []);
  });

  it('writes only when something changed, and writes once for a burst of changes', async () => {
    const file = await tempFile();
    const log = await logAt({ now: 1 }, { path: file });
    log.recordSuccess('a@example.test', input('Chrome 126'));
    await Promise.all([log.flush(), log.flush(), log.flush()]);
    assert.equal(log.list('a@example.test').length, 1);
    await rm(file);
    await log.flush();
    await assert.rejects(stat(file), 'nothing changed, so nothing was written');
    log.recordSuccess('a@example.test', input('Chrome 126'));
    await log.flush();
    assert.equal((await stat(file)).isFile(), true);
  });
});

describe('AUDIT_STORE_PATH', () => {
  const base = { MAILCOW_URL: 'https://mail.example.test', SESSION_SECRET: 'x'.repeat(40) };

  it('is optional, and empty counts as not set', () => {
    assert.equal(loadConfig(base).audit.storePath, undefined);
    assert.equal(loadConfig({ ...base, AUDIT_STORE_PATH: '' }).audit.storePath, undefined);
  });

  it('carries the path through', () => {
    assert.equal(loadConfig({ ...base, AUDIT_STORE_PATH: '/data/signins.json' }).audit.storePath, '/data/signins.json');
  });
});

describe('security actions', () => {
  it('lists the newest first, per account, with the client network and nothing else', async () => {
    const clock = { now: 1_000 };
    const log = await logAt(clock);
    log.recordAction('Alice@Example.test', 'app_password_created', client('Chrome 126'));
    clock.now = 2_000;
    log.recordAction('alice@example.test', 'app_password_removed');
    log.recordAction('bob@example.test', 'app_password_created', client('Firefox 128'));
    const actions = log.actions('ALICE@example.test');
    assert.deepEqual(actions.map((action) => [action.kind, action.at, action.browser, action.ip]), [
      ['app_password_removed', 2_000, 'Unknown browser', 'unknown'],
      ['app_password_created', 1_000, 'Chrome 126', '192.0.2.0/24'],
    ]);
    assert.deepEqual(Object.keys(actions[0] ?? {}).sort(), ['at', 'browser', 'id', 'ip', 'kind', 'os']);
    assert.equal(log.actions('bob@example.test').length, 1);
    assert.deepEqual(log.actions('nobody@example.test'), []);
  });

  it('keeps only the newest few per account', async () => {
    const clock = { now: 0 };
    const log = await logAt(clock);
    for (let count = 0; count < MAX_ACTIONS + 5; count += 1) {
      clock.now = count + 1;
      log.recordAction('a@example.test', 'app_password_created', client('Chrome 126'));
    }
    const actions = log.actions('a@example.test');
    assert.equal(actions.length, MAX_ACTIONS);
    assert.equal(actions[0]?.at, MAX_ACTIONS + 5);
  });

  it('survives a restart, and a file from before actions existed still loads', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'audit-test-'));
    const file = path.join(dir, 'signins.json');
    const log = await logAt({ now: 5 }, { path: file });
    log.recordAction('a@example.test', 'app_password_rotated', client('Chrome 126'));
    await log.flush();
    assert.deepEqual((await logAt({ now: 6 }, { path: file })).actions('a@example.test').map((action) => action.kind), ['app_password_rotated']);
    await writeFile(file, '{"version":1,"users":{"old@example.test":{"successes":[],"failures":[],"browsers":[]}}}');
    assert.deepEqual((await logAt({ now: 6 }, { path: file })).actions('old@example.test'), []);
    await writeFile(file, '{"version":1,"users":{"a@example.test":{"successes":[],"failures":[],"browsers":[],"actions":[{"id":"x","at":1,"kind":"bogus","ip":"i","browser":"b","os":"o"},{"id":"y","at":2,"kind":"app_password_removed","ip":"i","browser":"b","os":"o"}]}}}');
    assert.deepEqual((await logAt({ now: 6 }, { path: file })).actions('a@example.test').map((action) => action.kind), ['app_password_removed'], 'an entry that does not fit is dropped');
  });
});
