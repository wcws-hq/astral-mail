import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PasskeyError, createPasskey, getAssertion, passkeysSupported } from '../../web/js/core/passkey.js';
import { base64urlToBytes, bytesToBase64url, deriveWrappingKey, unwrapPassword, wrapPassword } from '../../web/js/core/passkey-codec.js';

const buffer = (...bytes) => new Uint8Array(bytes).buffer;
const secret = new Uint8Array(32).fill(42);
const id = bytesToBase64url(new Uint8Array([7, 7, 7]));
const email = 'alice@example.test';

const creationJSON = {
  rp: { id: 'mail.example.test', name: 'Astral Mail' },
  user: { id, name: email, displayName: 'Alice' },
  challenge: id,
  pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
  excludeCredentials: [],
};

function credential({ prf, rawId = buffer(7, 7, 7) } = {}) {
  return {
    id,
    rawId,
    type: 'public-key',
    authenticatorAttachment: 'platform',
    getClientExtensionResults: () => (prf ? { prf } : {}),
    response: {
      clientDataJSON: buffer(1),
      attestationObject: buffer(2),
      authenticatorData: buffer(3),
      signature: buffer(4),
      userHandle: null,
      getTransports: () => ['internal'],
    },
  };
}

function fakeCredentials({ created, asserted }) {
  const calls = { create: [], get: [] };
  return {
    calls,
    create: (options) => {
      calls.create.push(options);
      return typeof created === 'function' ? created(options) : created;
    },
    get: (options) => {
      calls.get.push(options);
      return typeof asserted === 'function' ? asserted(options) : asserted;
    },
  };
}

const failWith = (name) => () => Promise.reject(Object.assign(new Error('dom'), { name }));
const withSecret = { enabled: true, results: { first: secret.buffer } };

describe('createPasskey', () => {
  it('wraps the password with the PRF secret returned at creation', async () => {
    const credentials = fakeCredentials({ created: credential({ prf: withSecret }) });
    const result = await createPasskey({ options: creationJSON, email, password: 'correct horse', credentials });
    assert.equal(credentials.calls.create.length, 1);
    assert.equal(credentials.calls.get.length, 0, 'no second prompt when the secret came with the creation');
    const asked = credentials.calls.create[0].publicKey;
    assert.equal(asked.extensions.prf.eval.first.length, 32);
    assert.equal(bytesToBase64url(asked.extensions.prf.eval.first), result.salt, 'the salt that was evaluated is the one that is stored');

    const key = await deriveWrappingKey(secret);
    assert.equal(await unwrapPassword(key, result.wrapped, { email, credentialId: id }), 'correct horse');
    assert.equal(result.response.id, id);
    assert.ok(!JSON.stringify(result).includes(bytesToBase64url(secret)), 'the secret is not part of what is sent');
  });

  it('evaluates PRF with a second prompt when the authenticator only supports it at sign-in', async () => {
    const credentials = fakeCredentials({ created: credential({ prf: { enabled: true } }), asserted: credential({ prf: withSecret }) });
    const result = await createPasskey({ options: creationJSON, email, password: 'pw', credentials });
    const sent = credentials.calls.get[0].publicKey;
    assert.equal(sent.rpId, 'mail.example.test');
    assert.equal(sent.userVerification, 'required');
    assert.deepEqual(sent.allowCredentials[0].id, buffer(7, 7, 7));
    assert.deepEqual(sent.extensions.prf.eval.first, base64urlToBytes(result.salt));
    const key = await deriveWrappingKey(secret);
    assert.equal(await unwrapPassword(key, result.wrapped, { email, credentialId: id }), 'pw');
  });

  it('refuses plainly when the authenticator or browser has no PRF', async () => {
    for (const [label, credentials] of [
      ['no extension result', fakeCredentials({ created: credential() })],
      ['not enabled', fakeCredentials({ created: credential({ prf: { enabled: false } }) })],
      ['enabled but never evaluates', fakeCredentials({ created: credential({ prf: { enabled: true } }), asserted: credential({ prf: { enabled: true } }) })],
    ]) {
      await assert.rejects(
        createPasskey({ options: creationJSON, email, password: 'pw', credentials }),
        (error) => error instanceof PasskeyError && error.code === 'prf_unsupported' && /PRF/.test(error.message),
        label,
      );
    }
  });

  it('explains cancelled prompts and passkeys that were already added', async () => {
    const attempt = (created) => createPasskey({ options: creationJSON, email, password: 'pw', credentials: fakeCredentials({ created }) });
    await assert.rejects(attempt(failWith('NotAllowedError')), { code: 'cancelled' });
    await assert.rejects(attempt(null), { code: 'cancelled' });
    await assert.rejects(attempt(failWith('InvalidStateError')), { code: 'already_added' });
    await assert.rejects(attempt(failWith('SecurityError')), { code: 'failed' });
  });
});

describe('getAssertion', () => {
  const requestJSON = { challenge: id, rpId: 'mail.example.test', allowCredentials: [{ id, type: 'public-key' }] };
  const salt = bytesToBase64url(new Uint8Array(32).fill(1));

  it('returns the assertion for the server and unlocks the wrapped password with the PRF secret', async () => {
    const key = await deriveWrappingKey(secret);
    const wrapped = await wrapPassword(key, 'correct horse', { email, credentialId: id });
    const credentials = fakeCredentials({ asserted: credential({ prf: { results: { first: secret.buffer } } }) });
    const { response, unlock } = await getAssertion({ options: requestJSON, salts: { [id]: salt }, email, credentials });
    assert.equal(credentials.calls.get[0].publicKey.userVerification, 'required');
    assert.ok(credentials.calls.get[0].publicKey.extensions.prf.evalByCredential[id]);
    assert.equal(response.response.signature, 'BA');
    assert.equal(await unlock(wrapped), 'correct horse');
    const other = await wrapPassword(key, 'x', { email: 'bob@example.test', credentialId: id });
    await assert.rejects(unlock(other), 'a blob for another account does not open');
  });

  it('reports a passkey that returns no PRF secret and a cancelled prompt', async () => {
    const noSecret = fakeCredentials({ asserted: credential() });
    await assert.rejects(getAssertion({ options: requestJSON, salts: {}, email, credentials: noSecret }), { code: 'prf_unsupported' });
    const cancelled = fakeCredentials({ asserted: failWith('NotAllowedError') });
    await assert.rejects(getAssertion({ options: requestJSON, salts: {}, email, credentials: cancelled }), { code: 'cancelled' });
  });
});

describe('passkeysSupported', () => {
  const full = () => ({
    isSecureContext: true,
    PublicKeyCredential: function PublicKeyCredential() {},
    navigator: { credentials: { create() {} } },
    crypto: { subtle: { deriveKey() {} } },
  });

  it('needs WebAuthn, WebCrypto and a secure context', () => {
    assert.equal(passkeysSupported(full()), true);
    assert.equal(passkeysSupported({ ...full(), PublicKeyCredential: undefined }), false);
    assert.equal(passkeysSupported({ ...full(), navigator: {} }), false);
    assert.equal(passkeysSupported({ ...full(), crypto: {} }), false);
    assert.equal(passkeysSupported({ ...full(), isSecureContext: false }), false);
  });
});
