import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ConfigError, loadConfig } from '../server/config.ts';
import { SECRET } from './helpers.ts';

const base = { MAILCOW_URL: 'https://mail.example.test', SESSION_SECRET: SECRET };
const on = { ...base, PASSKEYS_ENABLED: 'true', PASSKEY_STORE_PATH: '/data/passkeys.json', PUBLIC_URL: 'https://webmail.example.test' };

const refused = (env: Record<string, string>, pattern: RegExp): void => {
  assert.throws(
    () => loadConfig(env),
    (error: unknown) => error instanceof ConfigError && pattern.test(error.message),
  );
};

describe('passkey configuration', () => {
  it('is off by default and needs nothing else', () => {
    assert.deepEqual(loadConfig(base).passkeys, { enabled: false });
    assert.deepEqual(loadConfig({ ...base, PUBLIC_URL: 'https://webmail.example.test' }).passkeys, { enabled: false });
  });

  it('derives the origin and relying party id from PUBLIC_URL, never from a request', () => {
    const { passkeys } = loadConfig({ ...on, PUBLIC_URL: 'https://webmail.example.test/some/path?x=1' });
    assert.deepEqual(passkeys, {
      enabled: true,
      storePath: '/data/passkeys.json',
      origin: 'https://webmail.example.test',
      rpId: 'webmail.example.test',
      extraOrigins: [],
    });
  });

  it('lets PASSKEY_ORIGIN and PASSKEY_RP_ID override, and the id may be a parent domain', () => {
    const { passkeys } = loadConfig({ ...on, PASSKEY_ORIGIN: 'https://mail.corp.example.test:8443', PASSKEY_RP_ID: 'Example.Test' });
    assert.equal(passkeys.enabled && passkeys.origin, 'https://mail.corp.example.test:8443');
    assert.equal(passkeys.enabled && passkeys.rpId, 'example.test');
  });

  it('fails closed when passkeys are on but the store path or the public address is missing', () => {
    refused({ ...on, PASSKEY_STORE_PATH: '' }, /PASSKEY_STORE_PATH/);
    refused({ ...on, PUBLIC_URL: '' }, /PUBLIC_URL/);
    refused({ ...on, PUBLIC_URL: '', NODE_ENV: 'production' }, /PUBLIC_URL/);
  });

  it('requires https in production but allows localhost over http in development', () => {
    refused({ ...on, PUBLIC_URL: 'http://webmail.example.test', NODE_ENV: 'production' }, /PUBLIC_URL: must use https/);
    const dev = loadConfig({ ...on, PUBLIC_URL: 'http://localhost:3917', NODE_ENV: 'development', COOKIE_SECURE: 'false' });
    assert.equal(dev.passkeys.enabled && dev.passkeys.rpId, 'localhost');
  });

  it('refuses IP addresses and relying party ids that do not match the origin', () => {
    refused({ ...on, PUBLIC_URL: 'https://203.0.113.7', NODE_ENV: 'development', COOKIE_SECURE: 'false' }, /domain name/);
    refused({ ...on, PASSKEY_RP_ID: 'other.test' }, /PASSKEY_RP_ID: must be the host/);
    refused({ ...on, PASSKEY_RP_ID: 'ample.test' }, /PASSKEY_RP_ID: must be the host/);
    refused({ ...on, PASSKEY_RP_ID: 'test' }, /full domain name/);
  });
});
