import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ConfigError, loadConfig } from '../server/config.ts';
import { SECRET } from './helpers.ts';

const valid = { MAILCOW_URL: 'https://mail.example.test/some/path', SESSION_SECRET: SECRET };

describe('loadConfig', () => {
  it('applies defaults and normalises the mailcow URL to its origin', () => {
    const config = loadConfig(valid);
    assert.equal(config.mailcowOrigin, 'https://mail.example.test');
    assert.equal(config.mailcowUiUrl, 'https://mail.example.test');
    assert.equal(config.port, 3000);
    assert.equal(config.trustProxyHops, 1);
    assert.equal(config.cookieSecure, true);
    assert.equal(config.sessionIdleMs, 60 * 60_000);
  });

  it('treats empty strings from an orchestrator as unset', () => {
    const config = loadConfig({ ...valid, MAILCOW_UI_URL: '', PORT: '' });
    assert.equal(config.port, 3000);
    assert.equal(config.mailcowUiUrl, 'https://mail.example.test');
  });

  it('refuses to start without required settings and never echoes secret values', () => {
    assert.throws(
      () => loadConfig({ SESSION_SECRET: 'too-short-but-secret-value' }),
      (error: unknown) => {
        assert.ok(error instanceof ConfigError);
        assert.match(error.message, /MAILCOW_URL/);
        assert.match(error.message, /SESSION_SECRET/);
        assert.doesNotMatch(error.message, /too-short-but-secret-value/);
        return true;
      },
    );
  });

  it('requires https for mailcow in production but allows http elsewhere', () => {
    assert.throws(() => loadConfig({ ...valid, MAILCOW_URL: 'http://mail.example.test' }), /https/);
    const dev = loadConfig({ ...valid, MAILCOW_URL: 'http://127.0.0.1:8025', NODE_ENV: 'development' });
    assert.equal(dev.mailcowOrigin, 'http://127.0.0.1:8025');
  });

  it('rejects malformed numbers and flags', () => {
    assert.throws(() => loadConfig({ ...valid, PORT: 'abc' }), ConfigError);
    assert.throws(() => loadConfig({ ...valid, COOKIE_SECURE: 'yes' }), ConfigError);
  });
});

describe('MAILCOW_API_KEY', () => {
  const KEY = 'TESTKY-ABCDEF-123456-ZYXWVU-987654';
  const scheduled = { ...valid, NODE_ENV: 'test', SCHEDULED_SEND_ENABLED: 'true', SCHEDULE_STORE_PATH: '/data/schedule', SMTP_HOST: 'mail.example.test' };

  it('is off when not set, or empty', () => {
    assert.equal(loadConfig(scheduled).mailcowApiKey, undefined);
    assert.equal(loadConfig({ ...scheduled, MAILCOW_API_KEY: '' }).mailcowApiKey, undefined);
  });

  it('carries a valid key through when scheduled send is on', () => {
    assert.equal(loadConfig({ ...scheduled, MAILCOW_API_KEY: KEY }).mailcowApiKey, KEY);
  });

  it('refuses anything that is not a mailcow key, naming the variable and never echoing the value', () => {
    for (const bad of ['short', `${KEY} extra`, `${KEY}\nX-Other: 1`, 'under_score-ABCDEF-123456-ZYXWVU-987654', 'k'.repeat(200)]) {
      assert.throws(
        () => loadConfig({ ...scheduled, MAILCOW_API_KEY: bad }),
        (error: unknown) => {
          assert.ok(error instanceof ConfigError);
          assert.match(error.message, /MAILCOW_API_KEY/);
          assert.ok(!error.message.includes(bad.trim().slice(0, 12)));
          return true;
        },
      );
    }
  });

  it('is refused without scheduled send, because it would sit in the environment doing nothing', () => {
    assert.throws(() => loadConfig({ ...valid, NODE_ENV: 'test', MAILCOW_API_KEY: KEY }), /MAILCOW_API_KEY: only used .*SCHEDULED_SEND_ENABLED=true/);
  });

  it('turns offline reading on for people who never chose, only when the operator switches that on', () => {
    assert.equal(loadConfig({ ...valid, NODE_ENV: 'test' }).offlineAutoEnable, false, 'off by default: the operator decides');
    assert.equal(loadConfig({ ...valid, NODE_ENV: 'test', OFFLINE_AUTO_ENABLE: 'true' }).offlineAutoEnable, true);
    assert.throws(() => loadConfig({ ...valid, NODE_ENV: 'test', OFFLINE_AUTO_ENABLE: 'maybe' }), /OFFLINE_AUTO_ENABLE/);
  });

  it('sets background access up at sign-in only when it is asked for and both things it needs exist', () => {
    const asked = { ...scheduled, BACKGROUND_ACCESS_AUTO_SETUP: 'true' };
    assert.equal(loadConfig({ ...scheduled, MAILCOW_API_KEY: KEY }).backgroundAccessAutoSetup, false, 'off by default');
    assert.equal(loadConfig({ ...asked, MAILCOW_API_KEY: KEY, BACKGROUND_ACCESS_AUTO_SETUP: 'false' }).backgroundAccessAutoSetup, false);
    assert.equal(loadConfig({ ...asked, MAILCOW_API_KEY: KEY }).backgroundAccessAutoSetup, true);
    assert.equal(loadConfig(asked).backgroundAccessAutoSetup, false, 'without a mailcow API key it does nothing');
    assert.equal(loadConfig({ ...valid, NODE_ENV: 'test', BACKGROUND_ACCESS_AUTO_SETUP: 'true' }).backgroundAccessAutoSetup, false, 'without scheduled send it does nothing');
    assert.throws(() => loadConfig({ ...asked, BACKGROUND_ACCESS_AUTO_SETUP: 'yes' }), /BACKGROUND_ACCESS_AUTO_SETUP/);
  });

  it('has no setting that switches certificate checks off for mailcow', () => {
    const config = loadConfig({ ...scheduled, MAILCOW_API_KEY: KEY, MAILCOW_API_TLS_REJECT_UNAUTHORIZED: 'false', NODE_TLS_REJECT_UNAUTHORIZED: '0' });
    assert.deepEqual(Object.keys(config).filter((name) => /tls|reject/i.test(name)), []);
  });
});
