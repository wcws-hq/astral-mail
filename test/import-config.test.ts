import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ConfigError, loadConfig } from '../server/config.ts';
import { SECRET } from './helpers.ts';

const base = { MAILCOW_URL: 'https://mail.example.test', SESSION_SECRET: SECRET, COOKIE_SECURE: 'true' };
const scheduled = { SCHEDULED_SEND_ENABLED: 'true', SCHEDULE_STORE_PATH: '/tmp/x', SMTP_HOST: 'mail.example.test', MAILCOW_API_KEY: 'TESTKY-ABCDEF-123456-ZYXWVU-987654' };
const asDevelopment = { ...base, NODE_ENV: 'development', ...scheduled };

describe('IMPORT_DEV_TARGETS', () => {
  it('is empty unless set', () => {
    assert.deepEqual(loadConfig({ ...asDevelopment }).mailImport.devTargets, []);
  });

  it('is refused in production, whatever it says', () => {
    const production = { ...base, NODE_ENV: 'production', ...scheduled, SCHEDULE_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'), IMPORT_DEV_TARGETS: 'imap.gmail.com:993=127.0.0.1:8994' };
    assert.throws(() => loadConfig(production), (error: unknown) => error instanceof ConfigError && /IMPORT_DEV_TARGETS: is for development only/.test(error.message));
  });

  it('needs the mailcow API key, since the import does', () => {
    const withoutKey = Object.fromEntries(Object.entries(scheduled).filter(([name]) => name !== 'MAILCOW_API_KEY'));
    assert.throws(() => loadConfig({ ...base, NODE_ENV: 'development', ...withoutKey, IMPORT_DEV_TARGETS: 'imap.gmail.com:993' }), /IMPORT_DEV_TARGETS: only used by the mail import/);
  });

  it('reads host:port and host:port=connectHost:connectPort entries', () => {
    const config = loadConfig({ ...asDevelopment, IMPORT_DEV_TARGETS: 'imap.gmail.com:993=127.0.0.1:8994, mail.provider.test:143' });
    assert.deepEqual(config.mailImport.devTargets, [
      { host: 'imap.gmail.com', port: 993, connectHost: '127.0.0.1', connectPort: 8994 },
      { host: 'mail.provider.test', port: 143, connectHost: 'mail.provider.test', connectPort: 143 },
    ]);
  });

  it('refuses entries that are not host and port', () => {
    for (const bad of ['imap.gmail.com', 'imap.gmail.com:0', 'imap.gmail.com:993=x', 'a:1=b:2=c:3', ':993', 'imap gmail.com:993']) {
      assert.throws(() => loadConfig({ ...asDevelopment, IMPORT_DEV_TARGETS: bad }), /IMPORT_DEV_TARGETS: each entry must be/, bad);
    }
  });
});
