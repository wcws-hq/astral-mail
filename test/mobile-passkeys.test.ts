import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/server';
import { GOOD_PASSWORD, GOOD_USER, signIn, startApp, type TestApp } from './helpers.ts';
import { SoftAuthenticator } from './soft-authenticator.ts';

const ORIGIN = 'https://mail.example.test';
const ANDROID_ORIGIN = `android:apk-key-hash:${Buffer.alloc(32, 9).toString('base64url')}`;
const OTHER_APP = `android:apk-key-hash:${Buffer.alloc(32, 10).toString('base64url')}`;
const SUBDOMAIN = 'https://app.mail.example.test';
const SALT = Buffer.alloc(32, 7).toString('base64url');
const WRAPPED = Buffer.alloc(120, 9).toString('base64url');

interface Signed {
  readonly cookie: string;
  readonly csrf: string;
}

describe('passkeys from a native app', () => {
  let root: string;
  let test: TestApp;
  let session: Signed;
  let plain: TestApp;
  let plainSession: Signed;

  before(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'mobile-passkeys-'));
    const env = (name: string, extra: Record<string, string>): Record<string, string> => ({
      PASSKEYS_ENABLED: 'true',
      PASSKEY_STORE_PATH: path.join(root, name),
      PUBLIC_URL: ORIGIN,
      LOGIN_MAX_FAILURES_PER_USER: '50',
      LOGIN_MAX_FAILURES_PER_IP: '50',
      LOGIN_MAX_FAILURES_GLOBAL: '50',
      ...extra,
    });
    test = await startApp(env('extra.json', { PASSKEY_EXTRA_ORIGINS: `${ANDROID_ORIGIN},${SUBDOMAIN}` }));
    session = await signIn(test);
    plain = await startApp(env('plain.json', {}));
    plainSession = await signIn(plain);
  });
  after(async () => {
    await test.close();
    await plain.close();
    await rm(root, { recursive: true, force: true });
  });

  const post = (app: TestApp, url: string, payload: unknown, who?: Signed, remoteAddress = '203.0.113.10') =>
    app.app.inject({ method: 'POST', url, payload: payload as Record<string, unknown>, remoteAddress, headers: who ? { cookie: who.cookie, 'x-csrf-token': who.csrf } : {} });

  const enroll = async (app: TestApp, who: Signed, authenticator: SoftAuthenticator, origin: string) => {
    const asked = await post(app, '/api/passkeys/register/options', { password: GOOD_PASSWORD }, who);
    assert.equal(asked.statusCode, 200, asked.body);
    const { options } = asked.json<{ options: PublicKeyCredentialCreationOptionsJSON }>();
    return post(app, '/api/passkeys/register/verify', { challenge: options.challenge, response: authenticator.register(options, { origin }), salt: SALT, wrapped: WRAPPED }, who);
  };

  const signInWith = async (app: TestApp, authenticator: SoftAuthenticator, origin: string, remoteAddress: string) => {
    const options = await post(app, '/api/passkey/options', { email: GOOD_USER }, undefined, remoteAddress);
    const body = options.json<{ available: boolean; options?: PublicKeyCredentialRequestOptionsJSON }>();
    assert.ok(body.options);
    return post(app, '/api/passkey/verify', { challenge: body.options.challenge, response: authenticator.assert(body.options, { origin }) }, undefined, remoteAddress);
  };

  it('enrolls and signs in with the origin an Android app reports for its signing certificate', async () => {
    const authenticator = new SoftAuthenticator();
    const created = await enroll(test, session, authenticator, ANDROID_ORIGIN);
    assert.equal(created.statusCode, 201, created.body);
    const result = await signInWith(test, authenticator, ANDROID_ORIGIN, '203.0.113.21');
    assert.equal(result.statusCode, 200, result.body);
    assert.deepEqual(result.json(), { wrapped: WRAPPED });
  });

  it('also accepts a further web origin on the relying party domain, and still the site\'s own', async () => {
    const web = new SoftAuthenticator();
    assert.equal((await enroll(test, session, web, SUBDOMAIN)).statusCode, 201);
    assert.equal((await signInWith(test, web, SUBDOMAIN, '203.0.113.22')).statusCode, 200);
    const own = new SoftAuthenticator();
    assert.equal((await enroll(test, session, own, ORIGIN)).statusCode, 201);
    assert.equal((await signInWith(test, own, ORIGIN, '203.0.113.23')).statusCode, 200);
  });

  it('refuses the origin of another app, another site and a look-alike', async () => {
    for (const origin of [OTHER_APP, 'https://evil.example.test', 'https://mail.example.test.evil.test', 'android:apk-key-hash:', `${ANDROID_ORIGIN}x`]) {
      const response = await enroll(test, session, new SoftAuthenticator(), origin);
      assert.notEqual(response.statusCode, 201, origin);
      assert.ok(response.statusCode >= 400, origin);
    }
    const enrolled = new SoftAuthenticator();
    assert.equal((await enroll(test, session, enrolled, ANDROID_ORIGIN)).statusCode, 201);
    const signed = await signInWith(test, enrolled, OTHER_APP, '203.0.113.24');
    assert.equal(signed.statusCode, 401);
    assert.equal(signed.json<{ error: string }>().error, 'passkey_failed');
  });

  it('refuses an app origin when none is configured', async () => {
    const response = await enroll(plain, plainSession, new SoftAuthenticator(), ANDROID_ORIGIN);
    assert.ok(response.statusCode >= 400, response.body);
    assert.notEqual(response.statusCode, 201);
  });
});
