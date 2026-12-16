import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/server';
import { GOOD_PASSWORD, GOOD_USER, loginPosts, TOTP_CODE, TOTP_USER, signIn, startApp, type TestApp } from './helpers.ts';
import { SoftAuthenticator, type KeyKind } from './soft-authenticator.ts';

const ORIGIN = 'https://mail.example.test';
const SALT = Buffer.alloc(32, 7).toString('base64url');
const WRAPPED = Buffer.alloc(120, 9).toString('base64url');

interface Session {
  readonly cookie: string;
  readonly csrf: string;
}

async function passkeyEnv(extra: Record<string, string> = {}): Promise<Record<string, string>> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'passkeys-app-'));
  return { PASSKEYS_ENABLED: 'true', PASSKEY_STORE_PATH: path.join(dir, 'passkeys.json'), PUBLIC_URL: ORIGIN, ...extra };
}

class Client {
  public readonly test: TestApp;
  public constructor(test: TestApp) {
    this.test = test;
  }

  public post(url: string, payload: unknown, session?: Session, remoteAddress = '203.0.113.10') {
    return this.test.app.inject({
      method: 'POST',
      url,
      payload: payload as Record<string, unknown>,
      remoteAddress,
      headers: session ? { cookie: session.cookie, 'x-csrf-token': session.csrf } : {},
    });
  }

  /** Enrolls `authenticator` for the signed-in user, the way the browser does. */
  public async enroll(session: Session, authenticator: SoftAuthenticator, extra: { name?: string; replaceId?: string; origin?: string } = {}) {
    const asked = await this.post('/api/passkeys/register/options', { password: GOOD_PASSWORD, ...(extra.replaceId ? { replaceId: extra.replaceId } : {}) }, session);
    assert.equal(asked.statusCode, 200, asked.body);
    const { options } = asked.json<{ options: PublicKeyCredentialCreationOptionsJSON }>();
    const response = authenticator.register(options, { origin: extra.origin ?? ORIGIN });
    return this.post(
      '/api/passkeys/register/verify',
      { challenge: options.challenge, response, salt: SALT, wrapped: WRAPPED, ...(extra.name ? { name: extra.name } : {}) },
      session,
    );
  }

  public async signInOptions(email: string, remoteAddress?: string) {
    const response = await this.post('/api/passkey/options', { email }, undefined, remoteAddress);
    return { response, body: response.json<{ available: boolean; options?: PublicKeyCredentialRequestOptionsJSON; salts?: Record<string, string> }>() };
  }
}

describe('passkeys switched off', () => {
  let test: TestApp;
  before(async () => {
    test = await startApp();
  });
  after(async () => {
    await test.close();
  });

  it('has no passkey routes and tells the page so', async () => {
    const options = await test.app.inject({ method: 'POST', url: '/api/passkey/options', payload: { email: GOOD_USER } });
    assert.equal(options.statusCode, 404);
    const session = await signIn(test);
    const list = await test.app.inject({ method: 'GET', url: '/api/passkeys', headers: { cookie: session.cookie } });
    assert.equal(list.statusCode, 404);
    const info = await test.app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie: session.cookie } });
    assert.equal(info.json<{ passkeys: boolean }>().passkeys, false);
  });
});

describe('passkey enrollment', () => {
  let test: TestApp;
  let client: Client;
  let session: Session;
  let file: string;
  before(async () => {
    const env = await passkeyEnv({ LOGIN_MAX_FAILURES_PER_USER: '50', LOGIN_MAX_FAILURES_PER_IP: '50', LOGIN_MAX_FAILURES_GLOBAL: '50' });
    file = env['PASSKEY_STORE_PATH'] ?? '';
    test = await startApp(env);
    client = new Client(test);
    session = await signIn(test);
  });
  after(async () => {
    await test.close();
  });

  it('reports that passkeys are on', async () => {
    const info = await test.app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie: session.cookie } });
    assert.equal(info.json<{ passkeys: boolean }>().passkeys, true);
  });

  it('needs a signed-in session and the CSRF token', async () => {
    const anonymous = await client.post('/api/passkeys/register/options', { password: GOOD_PASSWORD });
    assert.equal(anonymous.statusCode, 401);
    const noToken = await test.app.inject({
      method: 'POST',
      url: '/api/passkeys/register/options',
      payload: { password: GOOD_PASSWORD },
      headers: { cookie: session.cookie },
    });
    assert.equal(noToken.statusCode, 403);
    const crossSite = await test.app.inject({
      method: 'POST',
      url: '/api/passkeys/register/options',
      payload: { password: GOOD_PASSWORD },
      headers: { cookie: session.cookie, 'x-csrf-token': session.csrf, 'sec-fetch-site': 'cross-site' },
    });
    assert.equal(crossSite.statusCode, 403);
    for (const [method, url] of [['GET', '/api/passkeys'], ['DELETE', '/api/passkeys/abc']] as const) {
      const response = await test.app.inject({ method, url });
      assert.equal(response.statusCode, 401, `${method} ${url}`);
    }
    const rename = await test.app.inject({ method: 'PATCH', url: '/api/passkeys/abc', payload: { name: 'x' } });
    assert.equal(rename.statusCode, 401);
  });

  it('checks the mailbox password with mailcow first and ends the mailcow session it opened', async () => {
    const before = test.upstream.seen.length;
    const wrong = await client.post('/api/passkeys/register/options', { password: 'not it' }, session);
    assert.equal(wrong.statusCode, 401);
    assert.equal(wrong.json<{ error: string }>().error, 'invalid_credentials');

    const right = await client.post('/api/passkeys/register/options', { password: GOOD_PASSWORD }, session);
    assert.equal(right.statusCode, 200);
    const paths = test.upstream.seen.slice(before).map((entry) => `${entry.method} ${entry.path}`);
    assert.deepEqual(
      paths,
      [
        'GET /',
        'POST /',
        'GET /',
        'POST /',
        'GET /sogo-auth.php?login=alice%40example.test',
        'POST /SOGo/so/alice%40example.test/Preferences/jsonDefaults',
        'POST /',
      ],
      'one login that failed, one that worked and was logged out again',
    );
    assert.equal(test.upstream.seen.at(-1)?.body, 'logout=');
    const options = right.json<{ options: PublicKeyCredentialCreationOptionsJSON }>().options;
    assert.equal(options.rp.id, 'mail.example.test');
    assert.equal(options.user.name, GOOD_USER);
    assert.equal(options.attestation, 'none');
    assert.deepEqual(options.pubKeyCredParams.map((param) => param.alg).sort(), [-257, -7]);
    assert.equal(options.authenticatorSelection?.userVerification, 'required');
  });

  it('adds a passkey, lists it, renames it and removes it, ciphertext included', async () => {
    const authenticator = new SoftAuthenticator();
    const added = await client.enroll(session, authenticator, { name: '  Laptop  ' });
    assert.equal(added.statusCode, 201, added.body);
    const created = added.json<{ id: string; name: string; lastUsedAt: number | null }>();
    assert.equal(created.name, 'Laptop');
    assert.equal(created.lastUsedAt, null);

    const listed = await test.app.inject({ method: 'GET', url: '/api/passkeys', headers: { cookie: session.cookie } });
    const body = listed.json<{ passkeys: { id: string; name: string }[]; max: number }>();
    assert.equal(body.max, 10);
    assert.deepEqual(body.passkeys.map((passkey) => passkey.id), [created.id]);
    assert.ok(!listed.body.includes(WRAPPED) && !listed.body.includes(SALT), 'the list never carries the ciphertext');

    const headers = { cookie: session.cookie, 'x-csrf-token': session.csrf };
    const renamed = await test.app.inject({ method: 'PATCH', url: `/api/passkeys/${created.id}`, payload: { name: 'Work laptop' }, headers });
    assert.equal(renamed.statusCode, 204);
    const tooLong = await test.app.inject({ method: 'PATCH', url: `/api/passkeys/${created.id}`, payload: { name: 'x'.repeat(61) }, headers });
    assert.equal(tooLong.statusCode, 400);

    const stored = await readFile(file, 'utf8');
    assert.ok(stored.includes(WRAPPED), 'the wrapped blob is what the server keeps');

    assert.equal((await test.app.inject({ method: 'DELETE', url: `/api/passkeys/${created.id}`, headers })).statusCode, 204);
    assert.equal((await test.app.inject({ method: 'DELETE', url: `/api/passkeys/${created.id}`, headers })).statusCode, 404);
    assert.ok(!(await readFile(file, 'utf8')).includes(WRAPPED), 'removing deletes the ciphertext from disk');
    assert.equal((await client.signInOptions(GOOD_USER)).body.available, false);
  });

  it('refuses the same authenticator twice and limits the number of passkeys', async () => {
    const authenticator = new SoftAuthenticator();
    assert.equal((await client.enroll(session, authenticator)).statusCode, 201);
    // The options exclude it, so a real browser would refuse; a forged second registration is a duplicate.
    const again = await client.post('/api/passkeys/register/options', { password: GOOD_PASSWORD }, session);
    const options = again.json<{ options: PublicKeyCredentialCreationOptionsJSON }>().options;
    assert.deepEqual(options.excludeCredentials?.map((credential) => credential.id), [authenticator.id]);
    const duplicate = await client.post(
      '/api/passkeys/register/verify',
      { challenge: options.challenge, response: authenticator.register(options, { origin: ORIGIN }), salt: SALT, wrapped: WRAPPED },
      session,
    );
    assert.equal(duplicate.statusCode, 409);
    assert.equal(duplicate.json<{ error: string }>().error, 'duplicate_passkey');

    for (let count = 1; count < 10; count += 1) assert.equal((await client.enroll(session, new SoftAuthenticator())).statusCode, 201);
    const full = await client.post('/api/passkeys/register/options', { password: GOOD_PASSWORD }, session);
    assert.equal(full.statusCode, 409);
    assert.equal(full.json<{ error: string }>().error, 'passkey_limit');
  });
});

describe('passkey enrollment details', () => {
  let test: TestApp;
  let client: Client;
  let session: Session;
  before(async () => {
    test = await startApp(await passkeyEnv({ LOGIN_MAX_FAILURES_PER_USER: '50', LOGIN_MAX_FAILURES_PER_IP: '50', LOGIN_MAX_FAILURES_GLOBAL: '50' }));
    client = new Client(test);
    session = await signIn(test);
  });
  after(async () => {
    await test.close();
  });

  it('accepts ES256 and RS256 and rejects other key types', async () => {
    for (const kind of ['es256', 'rs256'] as KeyKind[]) {
      assert.equal((await client.enroll(session, new SoftAuthenticator(kind))).statusCode, 201, kind);
    }
    const refused = await client.enroll(session, new SoftAuthenticator('eddsa'));
    assert.equal(refused.statusCode, 400);
    assert.equal(refused.json<{ error: string }>().error, 'invalid_passkey');
  });

  it('rejects a wrong origin, a response without user verification and a replayed challenge', async () => {
    const wrongOrigin = await client.enroll(session, new SoftAuthenticator(), { origin: 'https://evil.example.test' });
    assert.equal(wrongOrigin.json<{ error: string }>().error, 'invalid_passkey');

    const asked = await client.post('/api/passkeys/register/options', { password: GOOD_PASSWORD }, session);
    const { options } = asked.json<{ options: PublicKeyCredentialCreationOptionsJSON }>();
    const noUv = await client.post(
      '/api/passkeys/register/verify',
      { challenge: options.challenge, response: new SoftAuthenticator().register(options, { origin: ORIGIN, userVerified: false }), salt: SALT, wrapped: WRAPPED },
      session,
    );
    assert.equal(noUv.json<{ error: string }>().error, 'invalid_passkey');
    const replay = await client.post(
      '/api/passkeys/register/verify',
      { challenge: options.challenge, response: new SoftAuthenticator().register(options, { origin: ORIGIN }), salt: SALT, wrapped: WRAPPED },
      session,
    );
    assert.equal(replay.json<{ error: string }>().error, 'challenge_expired', 'the challenge is single use, even after a failure');
  });

  it('binds the challenge to the session and the client address', async () => {
    const other = await signIn(test);
    const asked = await client.post('/api/passkeys/register/options', { password: GOOD_PASSWORD }, session);
    const { options } = asked.json<{ options: PublicKeyCredentialCreationOptionsJSON }>();
    const body = { challenge: options.challenge, response: new SoftAuthenticator().register(options, { origin: ORIGIN }), salt: SALT, wrapped: WRAPPED };
    assert.equal((await client.post('/api/passkeys/register/verify', body, other)).statusCode, 400, 'another session');

    const again = await client.post('/api/passkeys/register/options', { password: GOOD_PASSWORD }, session);
    const second = again.json<{ options: PublicKeyCredentialCreationOptionsJSON }>().options;
    const moved = await client.post(
      '/api/passkeys/register/verify',
      { ...body, challenge: second.challenge, response: new SoftAuthenticator().register(second, { origin: ORIGIN }) },
      session,
      '198.51.100.9',
    );
    assert.equal(moved.statusCode, 400, 'another address');
  });

  it('validates the blob, the salt and the name', async () => {
    const asked = await client.post('/api/passkeys/register/options', { password: GOOD_PASSWORD }, session);
    const { options } = asked.json<{ options: PublicKeyCredentialCreationOptionsJSON }>();
    const response = new SoftAuthenticator().register(options, { origin: ORIGIN });
    for (const bad of [{ salt: 'AAAA' }, { wrapped: 'AAAA' }, { wrapped: 'x'.repeat(7000) }, { name: 'a\nb' }, { extra: 1 }]) {
      const result = await client.post(
        '/api/passkeys/register/verify',
        { challenge: options.challenge, response, salt: SALT, wrapped: WRAPPED, ...bad },
        session,
      );
      assert.equal(result.statusCode, 400, JSON.stringify(Object.keys(bad)));
    }
  });

  it('refreshes a passkey: the new one replaces the old in one step', async () => {
    const first = new SoftAuthenticator();
    const added = await client.enroll(session, first, { name: 'Phone' });
    const { id } = added.json<{ id: string }>();
    const fresh = new SoftAuthenticator();
    const replaced = await client.enroll(session, fresh, { replaceId: id });
    assert.equal(replaced.statusCode, 201);
    const listed = await test.app.inject({ method: 'GET', url: '/api/passkeys', headers: { cookie: session.cookie } });
    const ids = listed.json<{ passkeys: { id: string }[] }>().passkeys.map((passkey) => passkey.id);
    assert.ok(!ids.includes(id));
    const unknown = await client.post('/api/passkeys/register/options', { password: GOOD_PASSWORD, replaceId: 'nope-nope-nope-nope' }, session);
    assert.equal(unknown.statusCode, 404);
  });
});

describe('passkey enrollment for an account with a verification code', () => {
  let test: TestApp;
  let client: Client;
  before(async () => {
    test = await startApp(await passkeyEnv({ LOGIN_MAX_FAILURES_PER_USER: '50', LOGIN_MAX_FAILURES_PER_IP: '50', LOGIN_MAX_FAILURES_GLOBAL: '50' }));
    client = new Client(test);
  });
  after(async () => {
    await test.close();
  });

  it('asks for the code, then checks it', async () => {
    const signed = await test.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: TOTP_USER, password: GOOD_PASSWORD, verificationCode: TOTP_CODE },
    });
    const set = signed.cookies[0];
    assert.ok(set);
    const session = { cookie: `${set.name}=${set.value}`, csrf: signed.json<{ csrfToken: string }>().csrfToken };

    const asked = await client.post('/api/passkeys/register/options', { password: GOOD_PASSWORD }, session);
    assert.deepEqual(asked.json(), { status: 'totp_required' });
    const wrong = await client.post('/api/passkeys/register/options', { password: GOOD_PASSWORD, verificationCode: '000000' }, session);
    assert.equal(wrong.json<{ error: string }>().error, 'invalid_totp');
    const right = await client.post('/api/passkeys/register/options', { password: GOOD_PASSWORD, verificationCode: TOTP_CODE }, session);
    assert.equal(right.statusCode, 200);
  });
});

describe('passkey sign-in', () => {
  let test: TestApp;
  let client: Client;
  let session: Session;
  const authenticator = new SoftAuthenticator();
  before(async () => {
    test = await startApp(await passkeyEnv({ LOGIN_MAX_FAILURES_PER_USER: '50', LOGIN_MAX_FAILURES_PER_IP: '4', LOGIN_MAX_FAILURES_GLOBAL: '50' }));
    client = new Client(test);
    session = await signIn(test);
    assert.equal((await client.enroll(session, authenticator)).statusCode, 201);
  });
  after(async () => {
    await test.close();
  });

  const sign = async (extra: Parameters<SoftAuthenticator['assert']>[1] = {}, address = '203.0.113.20') => {
    const { body } = await client.signInOptions(GOOD_USER.toUpperCase(), address);
    assert.ok(body.options);
    const response = authenticator.assert(body.options, { origin: ORIGIN, ...extra });
    return { body, result: await client.post('/api/passkey/verify', { challenge: body.options.challenge, response }, undefined, address) };
  };

  it('offers a passkey only to an address that has one, with the same shape otherwise', async () => {
    const known = await client.signInOptions(`  ${GOOD_USER.toUpperCase()} `);
    assert.equal(known.body.available, true);
    assert.equal(known.body.options?.rpId, 'mail.example.test');
    assert.equal(known.body.options?.userVerification, 'required');
    assert.deepEqual(known.body.options?.allowCredentials?.map((credential) => credential.id), [authenticator.id]);
    assert.equal(known.body.salts?.[authenticator.id], SALT);
    assert.ok(!known.response.body.includes(WRAPPED), 'the ciphertext is only released after a verified assertion');
    assert.equal(known.response.headers['cache-control'], 'no-store');

    const unknown = await client.signInOptions('nobody@example.test');
    assert.equal(unknown.response.statusCode, 200);
    assert.deepEqual(unknown.body, { available: false });
  });

  it('verifies the assertion and returns the wrapped password, once per challenge', async () => {
    const { body, result } = await sign();
    assert.equal(result.statusCode, 200, result.body);
    assert.deepEqual(result.json(), { wrapped: WRAPPED });
    const replay = await client.post(
      '/api/passkey/verify',
      { challenge: body.options?.challenge, response: authenticator.assert(body.options as PublicKeyCredentialRequestOptionsJSON, { origin: ORIGIN }) },
      undefined,
      '203.0.113.20',
    );
    assert.equal(replay.statusCode, 401);
    assert.equal(replay.json<{ error: string }>().error, 'passkey_failed');

    const listed = await test.app.inject({ method: 'GET', url: '/api/passkeys', headers: { cookie: session.cookie } });
    assert.notEqual(listed.json<{ passkeys: { lastUsedAt: number | null }[] }>().passkeys[0]?.lastUsedAt, null, 'last used is recorded');
  });

  it('rejects a wrong origin, a missing user verification flag, a bad signature and a replay from another address', async () => {
    for (const [label, extra, address] of [
      ['origin', { origin: 'https://evil.example.test' }, undefined],
      ['user verification', { userVerified: false }, undefined],
      ['signature', { wrongKey: true }, undefined],
    ] as const) {
      const { result } = await sign(extra, address === undefined ? '203.0.113.21' : address);
      assert.equal(result.statusCode, 401, label);
      assert.equal(result.json<{ error: string }>().error, 'passkey_failed', label);
    }
    const { body } = await client.signInOptions(GOOD_USER, '203.0.113.22');
    const stolen = await client.post(
      '/api/passkey/verify',
      { challenge: body.options?.challenge, response: authenticator.assert(body.options as PublicKeyCredentialRequestOptionsJSON, { origin: ORIGIN }) },
      undefined,
      '198.51.100.77',
    );
    assert.equal(stolen.statusCode, 401, 'a challenge only works from the address that asked for it');
  });

  it('rejects an authenticator whose sign counter went backwards, and accepts a counter that stays at zero', async () => {
    assert.equal((await sign({ counter: 50 }, '203.0.113.30')).result.statusCode, 200);
    assert.equal((await sign({ counter: 49 }, '203.0.113.31')).result.statusCode, 401, 'lower');
    assert.equal((await sign({ counter: 50 }, '203.0.113.32')).result.statusCode, 401, 'equal');
    assert.equal((await sign({ counter: 51 }, '203.0.113.33')).result.statusCode, 200, 'higher');

    const synced = new SoftAuthenticator();
    const other = await signIn(test);
    assert.equal((await client.enroll(other, synced)).statusCode, 201);
    const { body } = await client.signInOptions(GOOD_USER, '203.0.113.34');
    const options = body.options as PublicKeyCredentialRequestOptionsJSON;
    const ok = await client.post('/api/passkey/verify', { challenge: options.challenge, response: synced.assert(options, { origin: ORIGIN, counter: 0 }) }, undefined, '203.0.113.34');
    assert.equal(ok.statusCode, 200, 'passkeys that sync between devices always report zero');
  });

  it('answers a credential that belongs to another account like any other failure', async () => {
    const stranger = new SoftAuthenticator();
    const { body } = await client.signInOptions(GOOD_USER, '203.0.113.40');
    const options = body.options as PublicKeyCredentialRequestOptionsJSON;
    const result = await client.post('/api/passkey/verify', { challenge: options.challenge, response: stranger.assert(options, { origin: ORIGIN }) }, undefined, '203.0.113.40');
    assert.equal(result.statusCode, 401);
    assert.equal(result.json<{ error: string }>().error, 'passkey_failed');
  });

  it('rejects malformed requests and cross-site requests', async () => {
    assert.equal((await client.post('/api/passkey/options', { email: 'x' })).statusCode, 400);
    assert.equal((await client.post('/api/passkey/options', { email: GOOD_USER, extra: 1 })).statusCode, 400);
    assert.equal((await client.post('/api/passkey/verify', { challenge: 'x' })).statusCode, 400);
    const crossSite = await test.app.inject({
      method: 'POST',
      url: '/api/passkey/options',
      payload: { email: GOOD_USER },
      headers: { 'sec-fetch-site': 'cross-site' },
    });
    assert.equal(crossSite.statusCode, 403);
    const foreignOrigin = await test.app.inject({
      method: 'POST',
      url: '/api/passkey/options',
      payload: { email: GOOD_USER },
      headers: { origin: 'https://evil.example.test' },
    });
    assert.equal(foreignOrigin.statusCode, 403);
  });

  it('throttles repeated failures per address without touching mailcow', async () => {
    const connects = loginPosts(test.upstream);
    const address = '203.0.113.99';
    const fail = () => client.post('/api/passkey/verify', { challenge: 'x'.repeat(43), response: authenticator.assert({ challenge: 'x', rpId: 'mail.example.test' }, { origin: ORIGIN }) }, undefined, address);
    for (let i = 0; i < 4; i += 1) assert.equal((await fail()).statusCode, 401);
    const blocked = await fail();
    assert.equal(blocked.statusCode, 429);
    assert.ok(Number(blocked.headers['retry-after']) >= 1);
    assert.equal(loginPosts(test.upstream), connects);
  });
});

describe('passkey sign-in abuse', () => {
  let test: TestApp;
  let client: Client;
  const authenticator = new SoftAuthenticator();
  before(async () => {
    test = await startApp(await passkeyEnv({ LOGIN_MAX_FAILURES_PER_USER: '3', LOGIN_MAX_FAILURES_PER_IP: '50', LOGIN_MAX_FAILURES_GLOBAL: '50' }));
    client = new Client(test);
    assert.equal((await client.enroll(await signIn(test), authenticator)).statusCode, 201);
  });
  after(async () => {
    await test.close();
  });

  const attempt = async (address: string, extra: Parameters<SoftAuthenticator['assert']>[1] = {}) => {
    const { body } = await client.signInOptions(GOOD_USER, address);
    assert.ok(body.options);
    return client.post('/api/passkey/verify', { challenge: body.options.challenge, response: authenticator.assert(body.options, { origin: ORIGIN, ...extra }) }, undefined, address);
  };

  it('does not let someone else burn the failure budget of an account and lock its owner out', async () => {
    for (let i = 0; i < 3; i += 1) assert.equal((await attempt('198.51.100.5', { wrongKey: true })).statusCode, 401);
    assert.equal((await attempt('198.51.100.5', { wrongKey: true })).statusCode, 429, 'the attacker is stopped');
    const owner = await attempt('203.0.113.5');
    assert.equal(owner.statusCode, 200, 'the owner, from another address, still signs in');
  });

  it('counts an IPv6 client per /64 for the rate limits, so rotating addresses does not help', async () => {
    let blockedAt = 0;
    for (let i = 1; i <= 40 && blockedAt === 0; i += 1) {
      const { response } = await client.signInOptions('nobody@example.test', `2001:db8:1:2::${i.toString(16)}`);
      if (response.statusCode === 429) blockedAt = i;
    }
    assert.ok(blockedAt > 1 && blockedAt <= 31, `blocked after ${blockedAt - 1} requests`);
    assert.equal((await client.signInOptions('nobody@example.test', '2001:db8:1:3::1')).response.statusCode, 200, 'another /64 is unaffected');
  });

  it('keeps a limited number of open challenges per client and leaves other clients alone', async () => {
    const other = await client.signInOptions(GOOD_USER, '203.0.113.60');
    const first = await client.signInOptions(GOOD_USER, '203.0.113.61');
    for (let i = 0; i < 20; i += 1) await client.signInOptions(GOOD_USER, '203.0.113.61');
    const replay = (body: typeof first.body, address: string) =>
      client.post('/api/passkey/verify', { challenge: body.options?.challenge, response: authenticator.assert(body.options as PublicKeyCredentialRequestOptionsJSON, { origin: ORIGIN }) }, undefined, address);
    assert.equal((await replay(first.body, '203.0.113.61')).statusCode, 401, 'the oldest challenge of the busy client was replaced');
    assert.equal((await replay(other.body, '203.0.113.60')).statusCode, 200, 'another client keeps its challenge');
  });

  it('compares the passkey routes Origin header with the configured origin', async () => {
    const post = (origin: string) => test.app.inject({ method: 'POST', url: '/api/passkey/options', payload: { email: GOOD_USER }, remoteAddress: '203.0.113.70', headers: { origin } });
    assert.equal((await post(ORIGIN)).statusCode, 200);
    assert.equal((await post('http://mail.example.test')).statusCode, 403, 'same host, other scheme');
    assert.equal((await post('https://mail.example.test:8443')).statusCode, 403, 'same host, other port');
  });
});

describe('passkey sign-in limits', () => {
  it('rate limits the options endpoint per address', async () => {
    const test = await startApp(await passkeyEnv());
    try {
      const client = new Client(test);
      let blockedAt = 0;
      for (let i = 1; i <= 40 && blockedAt === 0; i += 1) {
        const { response } = await client.signInOptions('nobody@example.test', '203.0.113.50');
        if (response.statusCode === 429) blockedAt = i;
      }
      assert.ok(blockedAt > 1 && blockedAt <= 31, `blocked after ${blockedAt - 1} requests`);
      assert.equal((await client.signInOptions('nobody@example.test', '203.0.113.51')).response.statusCode, 200, 'another address is unaffected');
    } finally {
      await test.close();
    }
  });

  it('keeps passkeys across a restart', async () => {
    const env = await passkeyEnv({ LOGIN_MAX_FAILURES_PER_USER: '50', LOGIN_MAX_FAILURES_PER_IP: '50', LOGIN_MAX_FAILURES_GLOBAL: '50' });
    const first = await startApp(env);
    const authenticator = new SoftAuthenticator();
    try {
      assert.equal((await new Client(first).enroll(await signIn(first), authenticator)).statusCode, 201);
    } finally {
      await first.close();
    }
    const second = await startApp(env);
    try {
      const { body } = await new Client(second).signInOptions(GOOD_USER);
      assert.equal(body.available, true);
      assert.deepEqual(body.options?.allowCredentials?.map((credential) => credential.id), [authenticator.id]);
    } finally {
      await second.close();
    }
  });
});
