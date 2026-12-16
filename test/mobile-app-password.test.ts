import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { startFakeMailcow, type FakeMailcow } from '../dev/fake-mailcow.ts';
import { SignInLog } from '../server/audit.ts';
import { APP_NAME_PREFIX, MailcowApi } from '../server/mailcow-api.ts';
import { createScheduling } from '../server/schedule-setup.ts';
import { SogoClient } from '../server/sogo.ts';
import { LoginThrottle } from '../server/throttle.ts';
import { GOOD_USER, SECRET, testConfig } from './helpers.ts';

const KEY = 'TESTKY-ABCDEF-123456-ZYXWVU-987654';
const NAME = `${APP_NAME_PREFIX} abc123`;
const rsaKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
const account = JSON.stringify({
  type: 'service_account',
  project_id: 'astral-test-project',
  private_key: rsaKey,
  client_email: 'push@astral-test-project.iam.gserviceaccount.com',
  token_uri: 'https://oauth2.googleapis.com/token',
});

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function fakeMailcow(): Promise<FakeMailcow> {
  const mailcow = await startFakeMailcow({ apiKey: KEY, mailboxes: [GOOD_USER] });
  cleanups.push(() => mailcow.close());
  return mailcow;
}

describe('the mailcow API client and calendar access', () => {
  it('grants DAV only when asked, and nothing beyond SMTP, IMAP and DAV', async () => {
    const mailcow = await fakeMailcow();
    const api = new MailcowApi({ origin: mailcow.url, apiKey: KEY, timeoutMs: 2000 });
    await api.createAppPassword(GOOD_USER, { name: `${NAME}1`, password: 'Aa1-Aa1-Aa1-Aa1', imap: true, dav: true });
    await api.createAppPassword(GOOD_USER, { name: `${NAME}2`, password: 'Aa1-Aa1-Aa1-Aa2', imap: true });
    await api.createAppPassword(GOOD_USER, { name: `${NAME}3`, password: 'Aa1-Aa1-Aa1-Aa3', imap: false, dav: true });
    const bodies = mailcow.requests.filter((request) => request.path === '/api/v1/add/app-passwd').map((request) => (JSON.parse(request.body) as { protocols: string[] }).protocols);
    assert.deepEqual(bodies, [['smtp_access', 'imap_access', 'dav_access'], ['smtp_access', 'imap_access'], ['smtp_access', 'dav_access']]);
    const rows = await api.listOwn(GOOD_USER);
    assert.deepEqual(
      rows.map((row) => [row.imap, row.dav, row.otherProtocols]),
      [
        [true, true, false],
        [true, false, false],
        [false, true, false],
      ],
    );
  });

  it('still flags a protocol that is never granted', async () => {
    const mailcow = await fakeMailcow();
    mailcow.seed({ name: `${NAME}x`, mailbox: GOOD_USER, protocols: ['smtp_access', 'eas_access'] });
    mailcow.seed({ name: `${NAME}y`, mailbox: GOOD_USER, protocols: ['smtp_access', 'pop3_access'] });
    mailcow.seed({ name: `${NAME}z`, mailbox: GOOD_USER, protocols: ['smtp_access', 'sieve_access'] });
    const api = new MailcowApi({ origin: mailcow.url, apiKey: KEY, timeoutMs: 2000 });
    assert.deepEqual((await api.listOwn(GOOD_USER)).map((row) => row.otherProtocols), [true, true, true]);
  });
});

describe('background access created for the phone app', () => {
  const setupRequest = async (env: Record<string, string>): Promise<string[]> => {
    const mailcow = await fakeMailcow();
    const directory = await mkdtemp(path.join(os.tmpdir(), 'mobile-app-password-'));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const config = testConfig(mailcow.url, {
      SCHEDULED_SEND_ENABLED: 'true',
      SCHEDULE_STORE_PATH: path.join(directory, 'queue'),
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: '9',
      SMTP_SECURE: 'starttls',
      IMAP_HOST: '127.0.0.1',
      IMAP_PORT: '9',
      IMAP_SECURE: 'implicit',
      MAILCOW_API_KEY: KEY,
      ...env,
    });
    const throttle = new LoginThrottle(config.login);
    const scheduling = await createScheduling(config, new SogoClient(config.mailcowOrigin, 2000), throttle, await SignInLog.open({ secret: SECRET }), { info: () => undefined, warn: () => undefined });
    assert.ok(scheduling?.appPasswords);
    // The mail servers are not there, so the setup ends after mailcow was asked and the password is taken back again: what mailcow was asked for is the point.
    const result = await scheduling.appPasswords.setup({ username: GOOD_USER, ip: '203.0.113.1', client: { browser: 'test', os: 'test', ip: '203.0.113.0/24' } });
    assert.equal(result.ok, false);
    return mailcow.requests.filter((request) => request.path === '/api/v1/add/app-passwd').flatMap((request) => (JSON.parse(request.body) as { protocols: string[] }).protocols);
  };

  it('also gets calendar and contacts access when the change watcher runs', async () => {
    const protocols = await setupRequest({ MOBILE_DEVICE_STORE_PATH: '/tmp/unused-devices.json', MOBILE_PUSH_ENABLED: 'true', FCM_SERVICE_ACCOUNT_JSON: account });
    assert.deepEqual(protocols, ['smtp_access', 'imap_access', 'dav_access']);
  });

  it('does not get it when push is not switched on, or has no provider to send through', async () => {
    assert.deepEqual(await setupRequest({}), ['smtp_access', 'imap_access']);
    assert.deepEqual(await setupRequest({ MOBILE_DEVICE_STORE_PATH: '/tmp/unused-devices.json', MOBILE_PUSH_ENABLED: 'true' }), ['smtp_access', 'imap_access']);
    assert.deepEqual(await setupRequest({ MOBILE_DEVICE_STORE_PATH: '/tmp/unused-devices.json' }), ['smtp_access', 'imap_access']);
  });
});
