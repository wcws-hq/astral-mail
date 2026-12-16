import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import { ConfigError, loadConfig } from '../server/config.ts';

const HOUR = 3_600_000;
const MEGABYTE = 1_048_576;
const KEY = randomBytes(32).toString('base64');
const valid = { MAILCOW_URL: 'https://mail.example.test', SESSION_SECRET: 'test-secret-test-secret-test-secret-123' };
const enabled = { ...valid, SCHEDULED_SEND_ENABLED: 'true', SCHEDULE_STORE_PATH: '/data/schedule', SMTP_HOST: 'mail.example.test', SCHEDULE_ENCRYPTION_KEY: KEY };

function problem(env: Record<string, string>): string {
  try {
    loadConfig(env);
  } catch (error) {
    assert.ok(error instanceof ConfigError);
    return error.message;
  }
  return '';
}

describe('scheduled send configuration', () => {
  it('is off by default and needs nothing else then', () => {
    assert.deepEqual(loadConfig(valid).scheduledSend, { enabled: false, maxMs: 168 * HOUR });
    assert.deepEqual(loadConfig({ ...valid, SCHEDULED_SEND_ENABLED: 'false', SMTP_HOST: 'ignored.example.test' }).scheduledSend, { enabled: false, maxMs: 168 * HOUR });
  });

  it('reads the defaults when switched on: STARTTLS on 587, certificate checks on, no IMAP', () => {
    const { scheduledSend } = loadConfig(enabled);
    assert.ok(scheduledSend.enabled);
    assert.equal(scheduledSend.storePath, '/data/schedule');
    assert.equal(scheduledSend.encryptionKey, KEY);
    assert.deepEqual(scheduledSend.smtp, { host: 'mail.example.test', port: 587, security: 'starttls', rejectUnauthorized: true });
    assert.equal(scheduledSend.imap, undefined);
    assert.deepEqual(scheduledSend.limits, { maxPendingPerUser: 20, maxMessageBytes: 25 * MEGABYTE, maxTotalBytes: 500 * MEGABYTE });
    assert.equal(scheduledSend.maxMs, 168 * HOUR);
  });

  it('chooses implicit TLS on 465 and STARTTLS everywhere else, and lets the admin say so explicitly', () => {
    const security = (extra: Record<string, string>) => {
      const { scheduledSend } = loadConfig({ ...enabled, ...extra });
      assert.ok(scheduledSend.enabled);
      return scheduledSend.smtp.security;
    };
    assert.equal(security({ SMTP_PORT: '465' }), 'implicit');
    assert.equal(security({ SMTP_PORT: '587' }), 'starttls');
    assert.equal(security({ SMTP_PORT: '2525' }), 'starttls');
    assert.equal(security({ SMTP_PORT: '2525', SMTP_SECURE: 'implicit' }), 'implicit');
    assert.equal(security({ SMTP_PORT: '465', SMTP_SECURE: 'starttls' }), 'starttls');
    assert.equal(security({ SMTP_PORT: '465', SMTP_SECURE: 'auto' }), 'implicit');
  });

  it('requires a dedicated encryption key in production and derives one from the session secret elsewhere', () => {
    const withoutKey = Object.fromEntries(Object.entries(enabled).filter(([name]) => name !== 'SCHEDULE_ENCRYPTION_KEY'));
    assert.match(problem(withoutKey), /SCHEDULE_ENCRYPTION_KEY: required in production/);
    assert.equal(problem({ ...withoutKey, NODE_ENV: 'development' }), '');
    assert.equal(problem({ ...valid }), '', 'irrelevant while the feature is off');
  });

  it('has no plain-text option', () => {
    for (const value of ['none', 'false', 'plain', 'off', 'true']) assert.match(problem({ ...enabled, SMTP_SECURE: value }), /SMTP_SECURE/, value);
    for (const value of ['none', 'plain']) assert.match(problem({ ...enabled, IMAP_HOST: 'mail.example.test', IMAP_SECURE: value }), /IMAP_SECURE/, value);
  });

  it('reads IMAP when a host is set', () => {
    const { scheduledSend } = loadConfig({ ...enabled, IMAP_HOST: 'imap.example.test' });
    assert.ok(scheduledSend.enabled);
    assert.deepEqual(scheduledSend.imap, { host: 'imap.example.test', port: 993, security: 'implicit', rejectUnauthorized: true });
    const starttls = loadConfig({ ...enabled, IMAP_HOST: 'imap.example.test', IMAP_PORT: '143' }).scheduledSend;
    assert.ok(starttls.enabled);
    assert.equal(starttls.imap?.security, 'starttls');
  });

  it('refuses to start without the settings it needs, naming the variable and never a value', () => {
    assert.match(problem({ ...valid, SCHEDULED_SEND_ENABLED: 'true', SMTP_HOST: 'mail.example.test' }), /SCHEDULE_STORE_PATH/);
    assert.match(problem({ ...valid, SCHEDULED_SEND_ENABLED: 'true', SCHEDULE_STORE_PATH: '/data/schedule' }), /SMTP_HOST/);
    const message = problem({ ...enabled, SCHEDULE_ENCRYPTION_KEY: 'super-secret-but-not-a-key' });
    assert.match(message, /SCHEDULE_ENCRYPTION_KEY/);
    assert.doesNotMatch(message, /super-secret/);
  });

  it('validates the encryption key, host names, ports and numbers', () => {
    const accepted = loadConfig({ ...enabled, SCHEDULE_ENCRYPTION_KEY: KEY }).scheduledSend;
    assert.ok(accepted.enabled);
    assert.equal(accepted.encryptionKey, KEY);
    for (const key of [randomBytes(16).toString('base64'), randomBytes(48).toString('base64'), 'x', `${KEY}=`, KEY.replace(/.$/, '!')]) {
      assert.match(problem({ ...enabled, SCHEDULE_ENCRYPTION_KEY: key }), /SCHEDULE_ENCRYPTION_KEY/, key);
    }
    for (const host of ['smtp://mail.example.test', 'mail.example.test:587', 'mail example', 'mail.example.test/path', '-bad.example.test', 'a..b', '']) {
      if (host === '') continue;
      assert.match(problem({ ...enabled, SMTP_HOST: host }), /SMTP_HOST/, host);
    }
    for (const host of ['mail.example.test', '10.0.0.5', 'localhost', '::1']) assert.equal(problem({ ...enabled, SMTP_HOST: host }), '', host);
    for (const port of ['0', '70000', 'smtp', '-1', '58.7']) assert.match(problem({ ...enabled, SMTP_PORT: port }), /SMTP_PORT/, port);
    for (const bad of [{ SCHEDULE_MAX_HOURS: '0' }, { SCHEDULE_MAX_HOURS: '5000' }, { SCHEDULE_MAX_HOURS: 'soon' }, { SCHEDULED_SEND_ENABLED: 'yes' }, { SCHEDULE_MAX_PENDING_PER_USER: '0' }, { SCHEDULE_MAX_MESSAGE_MB: '-5' }]) {
      assert.throws(() => loadConfig({ ...enabled, ...bad }), ConfigError, JSON.stringify(bad));
    }
  });

  it('reads the caps and checks they fit together', () => {
    const { scheduledSend } = loadConfig({ ...enabled, SCHEDULE_MAX_PENDING_PER_USER: '3', SCHEDULE_MAX_MESSAGE_MB: '2', SCHEDULE_MAX_TOTAL_MB: '10', SCHEDULE_MAX_HOURS: '48' });
    assert.ok(scheduledSend.enabled);
    assert.deepEqual(scheduledSend.limits, { maxPendingPerUser: 3, maxMessageBytes: 2 * MEGABYTE, maxTotalBytes: 10 * MEGABYTE });
    assert.equal(scheduledSend.maxMs, 48 * HOUR);
    assert.match(problem({ ...enabled, SCHEDULE_MAX_MESSAGE_MB: '30', SCHEDULE_MAX_TOTAL_MB: '20' }), /SCHEDULE_MAX_MESSAGE_MB/);
  });

  it('allows switching certificate checks off only outside production', () => {
    const dev = { ...enabled, NODE_ENV: 'development', SMTP_TLS_REJECT_UNAUTHORIZED: 'false', IMAP_HOST: 'imap.example.test', IMAP_TLS_REJECT_UNAUTHORIZED: 'false' };
    const { scheduledSend } = loadConfig(dev);
    assert.ok(scheduledSend.enabled);
    assert.equal(scheduledSend.smtp.rejectUnauthorized, false);
    assert.equal(scheduledSend.imap?.rejectUnauthorized, false);
    assert.match(problem({ ...enabled, SMTP_TLS_REJECT_UNAUTHORIZED: 'false' }), /SMTP_TLS_REJECT_UNAUTHORIZED.*production/);
    assert.match(problem({ ...enabled, IMAP_HOST: 'imap.example.test', IMAP_TLS_REJECT_UNAUTHORIZED: 'false' }), /IMAP_TLS_REJECT_UNAUTHORIZED.*production/);
    assert.equal(problem({ ...valid, SMTP_TLS_REJECT_UNAUTHORIZED: 'false' }), '', 'irrelevant while the feature is off');
  });
});
