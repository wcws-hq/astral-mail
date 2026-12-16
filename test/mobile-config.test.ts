import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ConfigError, loadConfig } from '../server/config.ts';
import { SECRET } from './helpers.ts';

const base = { MAILCOW_URL: 'https://mail.example.test', SESSION_SECRET: SECRET };
const key = randomBytes(32).toString('base64');
const scheduled = { ...base, SCHEDULED_SEND_ENABLED: 'true', SCHEDULE_STORE_PATH: '/data/schedule', SMTP_HOST: 'smtp.example.test', IMAP_HOST: 'imap.example.test', SCHEDULE_ENCRYPTION_KEY: key };
const registry = { ...scheduled, MOBILE_DEVICE_STORE_PATH: '/data/mobile-devices.json' };
const pushOn = { ...registry, MOBILE_PUSH_ENABLED: 'true' };

const apnsKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
const p384Key = generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).privateKey.export({ type: 'pkcs8', format: 'pem' });
const rsaKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
const account = (overrides: Record<string, unknown> = {}): string =>
  JSON.stringify({
    type: 'service_account',
    project_id: 'astral-test-project',
    private_key_id: 'abc123',
    private_key: rsaKey,
    client_email: 'push@astral-test-project.iam.gserviceaccount.com',
    token_uri: 'https://oauth2.googleapis.com/token',
    ...overrides,
  });
const apns = { APNS_KEY_ID: 'ABC123DEFG', APNS_TEAM_ID: 'TEAM123456', APNS_BUNDLE_ID: 'com.example.mail', APNS_KEY: apnsKey };

const refused = (env: Record<string, string>, pattern: RegExp, repeated?: string): void => {
  assert.throws(
    () => loadConfig(env),
    (error: unknown) => {
      assert.ok(error instanceof ConfigError);
      assert.match(error.message, pattern);
      if (repeated !== undefined) assert.equal(error.message.includes(repeated), false, 'the message does not repeat the value');
      return true;
    },
  );
};

describe('phone app configuration', () => {
  let directory: string;
  before(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'mobile-config-'));
  });
  after(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('is off by default and needs nothing else', () => {
    const { mobile } = loadConfig(base);
    assert.equal(mobile.storePath, undefined);
    assert.equal(mobile.pushRequested, false);
    assert.equal(mobile.pushActive, false);
    assert.deepEqual(mobile.limits, { maxImapConnections: 64, maxConcurrentPolls: 3 });
    assert.deepEqual(mobile.association, { iosAppId: undefined, androidPackage: undefined, androidFingerprints: [] });
  });

  it('turns the device registry on with a store path, and needs the sealing key in production', () => {
    const { mobile } = loadConfig({ ...registry });
    assert.equal(mobile.storePath, '/data/mobile-devices.json');
    assert.equal(mobile.encryptionKey, key);
    assert.equal(mobile.pushActive, false);
    refused({ ...base, MOBILE_DEVICE_STORE_PATH: '/data/m.json' }, /SCHEDULE_ENCRYPTION_KEY: required in production/);
    assert.equal(loadConfig({ ...base, NODE_ENV: 'development', COOKIE_SECURE: 'false', MOBILE_DEVICE_STORE_PATH: '/tmp/m.json' }).mobile.storePath, '/tmp/m.json');
  });

  it('needs the pieces push depends on, and names the variable that is missing', () => {
    refused({ ...base, MOBILE_PUSH_ENABLED: 'true' }, /MOBILE_DEVICE_STORE_PATH: required/);
    refused({ ...base, SCHEDULE_ENCRYPTION_KEY: key, MOBILE_PUSH_ENABLED: 'true', MOBILE_DEVICE_STORE_PATH: '/data/m.json' }, /MOBILE_PUSH_ENABLED: needs SCHEDULED_SEND_ENABLED/);
    refused({ ...pushOn, IMAP_HOST: '' }, /IMAP_HOST: required/);
  });

  it('accepts push without a provider, which then sends nothing', () => {
    const { mobile } = loadConfig(pushOn);
    assert.equal(mobile.pushRequested, true);
    assert.equal(mobile.apns, undefined);
    assert.equal(mobile.fcm, undefined);
    assert.equal(mobile.pushActive, false);
  });

  it('refuses provider settings without MOBILE_PUSH_ENABLED, naming the one that is set', () => {
    refused({ ...registry, ...apns }, /APNS_KEY_ID: only used when MOBILE_PUSH_ENABLED=true/);
    refused({ ...registry, FCM_SERVICE_ACCOUNT_JSON: account() }, /FCM_SERVICE_ACCOUNT_JSON: only used when MOBILE_PUSH_ENABLED=true/, rsaKey.slice(40, 80));
  });

  it('reads an APNs key, switches between production and sandbox, and checks what it was given', () => {
    const on = loadConfig({ ...pushOn, ...apns });
    assert.equal(on.mobile.pushActive, true);
    assert.deepEqual({ ...on.mobile.apns, key: '' }, { keyId: 'ABC123DEFG', teamId: 'TEAM123456', bundleId: 'com.example.mail', key: '', environment: 'production' });
    assert.equal(loadConfig({ ...pushOn, ...apns, APNS_ENVIRONMENT: 'sandbox' }).mobile.apns?.environment, 'sandbox');
    assert.equal(loadConfig({ ...pushOn, ...apns, APNS_KEY: apnsKey.trim().replaceAll('\n', '\\n') }).mobile.pushActive, true, 'a key written on one line with \\n');
    refused({ ...pushOn, ...apns, APNS_ENVIRONMENT: 'staging' }, /APNS_ENVIRONMENT/);
    refused({ ...pushOn, ...apns, APNS_KEY_ID: 'short' }, /APNS_KEY_ID: must be the 10 character key id/);
    refused({ ...pushOn, ...apns, APNS_TEAM_ID: 'lower12345' }, /APNS_TEAM_ID/);
    refused({ ...pushOn, ...apns, APNS_BUNDLE_ID: 'not a bundle id' }, /APNS_BUNDLE_ID/);
    const needed: [string, RegExp][] = [
      ['APNS_KEY_ID', /APNS_KEY_ID: required when any APNs setting is given/],
      ['APNS_TEAM_ID', /APNS_TEAM_ID: required when any APNs setting is given/],
      ['APNS_BUNDLE_ID', /APNS_BUNDLE_ID: required when any APNs setting is given/],
      ['APNS_KEY', /APNS_KEY: required when any APNs setting is given/],
    ];
    for (const [name, pattern] of needed) {
      const partial = Object.fromEntries(Object.entries({ ...pushOn, ...apns }).filter(([key]) => key !== name));
      refused(partial, pattern);
    }
    refused({ ...pushOn, ...apns, APNS_KEY: 'not a key' }, /APNS_KEY: must be the PKCS#8 PEM of an Apple push key/, 'not a key');
    refused({ ...pushOn, ...apns, APNS_KEY: p384Key }, /APNS_KEY: must be the PKCS#8 PEM/, p384Key.slice(40, 80));
    refused({ ...pushOn, ...apns, APNS_KEY: rsaKey }, /APNS_KEY: must be the PKCS#8 PEM/, rsaKey.slice(40, 80));
  });

  it('reads the APNs key and the Google service account from files, never both ways at once', async () => {
    const keyFile = path.join(directory, 'AuthKey.p8');
    const accountFile = path.join(directory, 'service-account.json');
    await writeFile(keyFile, apnsKey);
    await writeFile(accountFile, account());
    const withoutKey = Object.fromEntries(Object.entries(apns).filter(([key]) => key !== 'APNS_KEY'));
    const fromFiles = loadConfig({ ...pushOn, ...withoutKey, APNS_KEY_FILE: keyFile, FCM_SERVICE_ACCOUNT_FILE: accountFile });
    assert.equal(fromFiles.mobile.apns?.keyId, 'ABC123DEFG');
    assert.equal(fromFiles.mobile.fcm?.projectId, 'astral-test-project');
    refused({ ...pushOn, ...apns, APNS_KEY_FILE: keyFile }, /APNS_KEY_FILE: set either APNS_KEY or APNS_KEY_FILE, not both/);
    refused({ ...pushOn, FCM_SERVICE_ACCOUNT_JSON: account(), FCM_SERVICE_ACCOUNT_FILE: accountFile }, /FCM_SERVICE_ACCOUNT_FILE: set either/);
    refused({ ...pushOn, ...withoutKey, APNS_KEY_FILE: path.join(directory, 'missing.p8') }, /APNS_KEY_FILE: cannot read the file \(ENOENT\)/);
    await writeFile(keyFile, 'garbage');
    refused({ ...pushOn, ...withoutKey, APNS_KEY_FILE: keyFile }, /APNS_KEY_FILE: must be the PKCS#8 PEM/, 'garbage');
  });

  it('reads a Google service account and checks its shape without repeating it', () => {
    const on = loadConfig({ ...pushOn, FCM_SERVICE_ACCOUNT_JSON: account() });
    assert.equal(on.mobile.pushActive, true);
    assert.equal(on.mobile.fcm?.clientEmail, 'push@astral-test-project.iam.gserviceaccount.com');
    assert.equal(on.mobile.fcm?.tokenUri, 'https://oauth2.googleapis.com/token');
    assert.equal(on.mobile.fcm?.privateKeyId, 'abc123');
    assert.equal(on.mobile.apns, undefined);
    assert.equal(loadConfig({ ...pushOn, FCM_SERVICE_ACCOUNT_JSON: account({ token_uri: undefined }) }).mobile.fcm?.tokenUri, 'https://oauth2.googleapis.com/token');
    refused({ ...pushOn, FCM_SERVICE_ACCOUNT_JSON: '{"type":' }, /FCM_SERVICE_ACCOUNT_JSON: must be the JSON key file/);
    refused({ ...pushOn, FCM_SERVICE_ACCOUNT_JSON: account({ type: 'authorized_user' }) }, /FCM_SERVICE_ACCOUNT_JSON: must be the JSON key file/);
    refused({ ...pushOn, FCM_SERVICE_ACCOUNT_JSON: account({ project_id: 'Bad Project' }) }, /must be the JSON key file/);
    refused({ ...pushOn, FCM_SERVICE_ACCOUNT_JSON: account({ client_email: 'nope' }) }, /must be the JSON key file/);
    refused({ ...pushOn, FCM_SERVICE_ACCOUNT_JSON: account({ private_key: 'not a key' }) }, /FCM_SERVICE_ACCOUNT_JSON: private_key must be the RSA private key/, 'not a key');
    refused({ ...pushOn, FCM_SERVICE_ACCOUNT_JSON: account({ private_key: apnsKey }) }, /private_key must be the RSA private key/, apnsKey.slice(40, 80));
    refused({ ...pushOn, FCM_SERVICE_ACCOUNT_JSON: account({ token_uri: 'http://oauth.example.test/token' }) }, /token_uri must use https in production/);
    assert.equal(
      loadConfig({ ...pushOn, NODE_ENV: 'development', COOKIE_SECURE: 'false', FCM_SERVICE_ACCOUNT_JSON: account({ token_uri: 'http://127.0.0.1:9/token' }) }).mobile.fcm?.tokenUri,
      'http://127.0.0.1:9/token',
    );
  });

  it('both providers can be on at once', () => {
    const on = loadConfig({ ...pushOn, ...apns, FCM_SERVICE_ACCOUNT_JSON: account() });
    assert.ok(on.mobile.apns && on.mobile.fcm);
  });

  it('keeps background checks below the sign-in allowance', () => {
    assert.equal(loadConfig({ ...base, MOBILE_MAX_CONCURRENT_POLLS: '5' }).mobile.limits.maxConcurrentPolls, 5);
    refused({ ...base, MOBILE_MAX_CONCURRENT_POLLS: '6' }, /MOBILE_MAX_CONCURRENT_POLLS: must be below LOGIN_MAX_FAILURES_GLOBAL/);
    assert.equal(loadConfig({ ...base, LOGIN_MAX_FAILURES_GLOBAL: '2' }).mobile.limits.maxConcurrentPolls, 1);
    assert.equal(loadConfig({ ...base, LOGIN_MAX_FAILURES_GLOBAL: '20', MOBILE_MAX_CONCURRENT_POLLS: '10', MOBILE_MAX_IMAP_CONNECTIONS: '200' }).mobile.limits.maxImapConnections, 200);
    refused({ ...base, MOBILE_MAX_IMAP_CONNECTIONS: '0' }, /MOBILE_MAX_IMAP_CONNECTIONS/);
  });

  it('reads the files that tie the apps to this site, and cleans what it is given', () => {
    const { association } = loadConfig({
      ...base,
      MOBILE_IOS_APP_ID: 'ABCDE12345.com.example.mail',
      MOBILE_ANDROID_PACKAGE: 'com.example.mail',
      MOBILE_ANDROID_SHA256_FINGERPRINTS: `${'ab:'.repeat(31)}cd, ${'AB:'.repeat(31)}CD ,${'01:'.repeat(31)}02`,
    }).mobile;
    assert.equal(association.iosAppId, 'ABCDE12345.com.example.mail');
    assert.equal(association.androidPackage, 'com.example.mail');
    assert.deepEqual(association.androidFingerprints, [`${'AB:'.repeat(31)}CD`, `${'01:'.repeat(31)}02`], 'upper case, without duplicates');
    refused({ ...base, MOBILE_IOS_APP_ID: 'com.example.mail' }, /MOBILE_IOS_APP_ID: must be the team id/);
    refused({ ...base, MOBILE_ANDROID_PACKAGE: 'mail', MOBILE_ANDROID_SHA256_FINGERPRINTS: `${'AB:'.repeat(31)}CD` }, /MOBILE_ANDROID_PACKAGE: must be the Android application id/);
    refused({ ...base, MOBILE_ANDROID_PACKAGE: 'com.example.mail' }, /MOBILE_ANDROID_SHA256_FINGERPRINTS: required when MOBILE_ANDROID_PACKAGE/);
    refused({ ...base, MOBILE_ANDROID_SHA256_FINGERPRINTS: `${'AB:'.repeat(31)}CD` }, /MOBILE_ANDROID_PACKAGE: required when/);
    refused({ ...base, MOBILE_ANDROID_PACKAGE: 'com.example.mail', MOBILE_ANDROID_SHA256_FINGERPRINTS: 'AB:CD' }, /MOBILE_ANDROID_SHA256_FINGERPRINTS: each entry must be a SHA-256/, 'AB:CD');
    const many = Array.from({ length: 9 }, (_, index) => `${index.toString(16).padStart(2, '0')}:${'AB:'.repeat(30)}CD`).join(',');
    refused({ ...base, MOBILE_ANDROID_PACKAGE: 'com.example.mail', MOBILE_ANDROID_SHA256_FINGERPRINTS: many }, /at most 8 fingerprints/);
  });
});

describe('extra passkey origins', () => {
  const passkeys = { ...base, PASSKEYS_ENABLED: 'true', PASSKEY_STORE_PATH: '/data/passkeys.json', PUBLIC_URL: 'https://mail.example.test' };
  const android = `android:apk-key-hash:${Buffer.alloc(32, 7).toString('base64url')}`;

  it('is empty by default', () => {
    const { passkeys: config } = loadConfig(passkeys);
    assert.ok(config.enabled);
    assert.deepEqual(config.extraOrigins, []);
  });

  it('accepts an Android signing origin and web origins on the relying party domain', () => {
    const { passkeys: config } = loadConfig({
      ...passkeys,
      PASSKEY_RP_ID: 'example.test',
      PASSKEY_EXTRA_ORIGINS: ` ${android}, https://example.test, https://app.example.test:8443 ,${android},https://mail.example.test`,
    });
    assert.ok(config.enabled);
    assert.deepEqual(config.extraOrigins, [android, 'https://example.test', 'https://app.example.test:8443'], 'in order, without duplicates and without the site\'s own origin');
  });

  it('refuses everything that is not exactly one of those', () => {
    const entries = [
      '*',
      'https://*.example.test',
      'https://evil.test',
      'https://example.test.evil.test',
      'https://mail.example.test/path',
      'https://mail.example.test/',
      'https://user@mail.example.test',
      'http://mail.example.test',
      'mail.example.test',
      'android:apk-key-hash:short',
      `${android}=`,
      `${android}x`,
      'android:apk-key-hash:' + '+/'.repeat(21) + 'A',
      'ios:something',
      'javascript:alert(1)',
    ];
    for (const entry of entries) refused({ ...passkeys, PASSKEY_EXTRA_ORIGINS: entry }, /PASSKEY_EXTRA_ORIGINS: each entry must be/, entry.length > 8 ? entry : undefined);
    refused({ ...passkeys, PASSKEY_EXTRA_ORIGINS: Array.from({ length: 11 }, (_, index) => `https://a${index}.mail.example.test`).join(',') }, /at most 10 entries/);
  });

  it('allows an http origin only outside production', () => {
    const dev = { ...passkeys, NODE_ENV: 'development', COOKIE_SECURE: 'false', PUBLIC_URL: 'http://localhost:3917', PASSKEY_EXTRA_ORIGINS: 'http://app.localhost:3917' };
    const { passkeys: config } = loadConfig(dev);
    assert.ok(config.enabled);
    assert.deepEqual(config.extraOrigins, ['http://app.localhost:3917']);
  });

  it('needs passkeys to be switched on', () => {
    refused({ ...base, PASSKEY_EXTRA_ORIGINS: android }, /PASSKEY_EXTRA_ORIGINS: only used when PASSKEYS_ENABLED=true/);
  });
});

describe('staying signed in (resumable phone sessions)', () => {
  const resumeKey = randomBytes(32).toString('base64');
  const on = { ...registry, MOBILE_RESUME_STORE_PATH: '/data/mobile-resume.json', MOBILE_RESUME_ENCRYPTION_KEY: resumeKey };

  it('is off unless both the file and the key are set', () => {
    assert.equal(loadConfig(registry).mobile.resume, undefined);
    assert.deepEqual(loadConfig(on).mobile.resume, { storePath: '/data/mobile-resume.json', encryptionKey: resumeKey, days: 30 });
    refused({ ...registry, MOBILE_RESUME_STORE_PATH: '/data/r.json' }, /MOBILE_RESUME_ENCRYPTION_KEY: required when MOBILE_RESUME_STORE_PATH is set/);
    refused({ ...registry, MOBILE_RESUME_ENCRYPTION_KEY: resumeKey }, /MOBILE_RESUME_STORE_PATH: required when MOBILE_RESUME_ENCRYPTION_KEY is set/, resumeKey);
  });

  it('needs the phone registry, and a key of exactly 32 bytes', () => {
    refused({ ...base, MOBILE_RESUME_STORE_PATH: '/data/r.json', MOBILE_RESUME_ENCRYPTION_KEY: resumeKey }, /MOBILE_DEVICE_STORE_PATH: required when staying signed in/);
    refused({ ...on, MOBILE_RESUME_ENCRYPTION_KEY: 'short' }, /MOBILE_RESUME_ENCRYPTION_KEY: must be base64 of exactly 32 bytes/, 'short');
  });

  it('slides over 30 days by default, at most 90', () => {
    assert.equal(loadConfig({ ...on, MOBILE_RESUME_DAYS: '7' }).mobile.resume?.days, 7);
    assert.equal(loadConfig({ ...on, MOBILE_RESUME_DAYS: '90' }).mobile.resume?.days, 90);
    for (const days of ['0', '91', '1.5', 'many']) refused({ ...on, MOBILE_RESUME_DAYS: days }, /MOBILE_RESUME_DAYS/);
  });
});
