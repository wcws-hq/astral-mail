import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_PASSWORD_CHARS,
  assertionToJSON,
  base64urlToBytes,
  bytesToBase64url,
  creationOptionsFromJSON,
  deriveWrappingKey,
  normalizeEmail,
  prfSecret,
  randomBytes,
  registrationToJSON,
  requestOptionsFromJSON,
  unwrapPassword,
  wrapPassword,
} from '../../web/js/core/passkey-codec.js';

const who = { email: 'alice@example.test', credentialId: 'credential-one' };
const keyFrom = (fill) => deriveWrappingKey(new Uint8Array(32).fill(fill));

describe('base64url', () => {
  it('round trips every byte value and matches Node', () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);
    const text = bytesToBase64url(bytes);
    assert.equal(text, Buffer.from(bytes).toString('base64url'));
    assert.deepEqual(base64urlToBytes(text), bytes);
    assert.deepEqual(base64urlToBytes(''), new Uint8Array());
  });

  it('accepts an ArrayBuffer and refuses text that is not base64url', () => {
    assert.equal(bytesToBase64url(new Uint8Array([251, 255, 254]).buffer), '-__-');
    for (const bad of ['a+b', 'a/b', 'a=b', 'a b']) assert.throws(() => base64urlToBytes(bad), TypeError);
  });

  it('handles large inputs', () => {
    const big = randomBytes(60_000);
    assert.deepEqual(base64urlToBytes(bytesToBase64url(big)), big);
  });
});

describe('password wrapping', () => {
  it('decrypts what it encrypted, including non-ASCII passwords', async () => {
    const key = await keyFrom(1);
    for (const password of ['correct horse', 'p', 'pässwörd 🔑 日本語', 'x'.repeat(MAX_PASSWORD_CHARS)]) {
      const wrapped = await wrapPassword(key, password, who);
      assert.equal(await unwrapPassword(key, wrapped, who), password);
    }
  });

  it('is random every time and does not contain the password', async () => {
    const key = await keyFrom(1);
    const first = await wrapPassword(key, 'correct horse', who);
    const second = await wrapPassword(key, 'correct horse', who);
    assert.notEqual(first, second);
    assert.ok(!Buffer.from(first, 'base64url').includes(Buffer.from('correct horse')));
  });

  it('hides the password length in 64 byte steps and stays inside the server limit', async () => {
    const key = await keyFrom(1);
    const size = async (password) => base64urlToBytes(await wrapPassword(key, password, who)).length;
    assert.equal(await size('a'), await size('a'.repeat(60)));
    assert.equal((await size('a'.repeat(62))) - (await size('a')), 0);
    assert.equal((await size('a'.repeat(63))) - (await size('a')), 64);
    assert.ok((await size('é'.repeat(MAX_PASSWORD_CHARS))) <= 4400);
  });

  it('fails with another passkey secret, another account, another passkey or altered data', async () => {
    const key = await keyFrom(1);
    const wrapped = await wrapPassword(key, 'correct horse', who);
    await assert.rejects(unwrapPassword(await keyFrom(2), wrapped, who), 'other secret');
    await assert.rejects(unwrapPassword(key, wrapped, { ...who, email: 'bob@example.test' }), 'other account');
    await assert.rejects(unwrapPassword(key, wrapped, { ...who, credentialId: 'credential-two' }), 'other passkey');
    const bytes = base64urlToBytes(wrapped);
    bytes[20] ^= 1;
    await assert.rejects(unwrapPassword(key, bytesToBase64url(bytes), who), 'altered');
    await assert.rejects(unwrapPassword(key, 'AAAA', who), 'truncated');
  });

  it('treats the address the way the server does', async () => {
    const key = await keyFrom(1);
    const wrapped = await wrapPassword(key, 'correct horse', { ...who, email: ' Alice@Example.TEST ' });
    assert.equal(await unwrapPassword(key, wrapped, who), 'correct horse');
    assert.equal(normalizeEmail('  Alice@Example.TEST '), 'alice@example.test');
  });

  it('refuses empty and over-long passwords', async () => {
    const key = await keyFrom(1);
    await assert.rejects(wrapPassword(key, '', who), RangeError);
    await assert.rejects(wrapPassword(key, 'x'.repeat(MAX_PASSWORD_CHARS + 1), who), RangeError);
  });

  it('derives different keys from different secrets, and none of them can be exported', async () => {
    const key = await keyFrom(3);
    await assert.rejects(crypto.subtle.exportKey('raw', key));
    const a = await wrapPassword(await keyFrom(3), 'same', who);
    await assert.rejects(unwrapPassword(await keyFrom(4), a, who));
  });
});

describe('WebAuthn option conversion', () => {
  const id = bytesToBase64url(new Uint8Array([1, 2, 3]));

  it('turns creation options into binary ones that ask for PRF on the salt', () => {
    const salt = randomBytes(32);
    const options = creationOptionsFromJSON(
      {
        rp: { id: 'mail.example.test', name: 'Astral Mail' },
        user: { id, name: 'alice@example.test', displayName: 'Alice' },
        challenge: id,
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        timeout: 1000,
        excludeCredentials: [{ id, type: 'public-key', transports: ['internal'] }],
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
        attestation: 'direct',
        extensions: { credProps: true },
        hints: ['client-device'],
      },
      salt,
    );
    assert.deepEqual(options.user.id, new Uint8Array([1, 2, 3]));
    assert.deepEqual(options.challenge, new Uint8Array([1, 2, 3]));
    assert.deepEqual(options.excludeCredentials, [{ type: 'public-key', id: new Uint8Array([1, 2, 3]), transports: ['internal'] }]);
    assert.equal(options.attestation, 'none', 'the page decides, not the server response');
    assert.deepEqual(options.extensions, { prf: { eval: { first: salt } } });
    assert.equal(options.hints, undefined);
  });

  it('turns request options into binary ones with one PRF salt per credential', () => {
    const salt = bytesToBase64url(new Uint8Array(32).fill(5));
    const options = requestOptionsFromJSON(
      { challenge: id, rpId: 'mail.example.test', timeout: 1000, allowCredentials: [{ id, type: 'public-key' }] },
      { [id]: salt },
    );
    assert.equal(options.userVerification, 'required');
    assert.equal(options.rpId, 'mail.example.test');
    assert.deepEqual(options.allowCredentials[0].id, new Uint8Array([1, 2, 3]));
    assert.deepEqual(options.extensions.prf.evalByCredential[id].first, new Uint8Array(32).fill(5));
  });
});

describe('credential serialisation', () => {
  const buffer = (...bytes) => new Uint8Array(bytes).buffer;
  const secret = new Uint8Array(32).fill(9);
  const results = { prf: { enabled: true, results: { first: secret.buffer } } };

  it('sends a registration without the PRF secret', () => {
    const json = registrationToJSON({
      id: 'abc',
      rawId: buffer(1, 2),
      type: 'public-key',
      authenticatorAttachment: 'platform',
      getClientExtensionResults: () => results,
      response: { clientDataJSON: buffer(3), attestationObject: buffer(4), getTransports: () => ['internal'] },
    });
    assert.deepEqual(json, {
      id: 'abc',
      rawId: 'AQI',
      type: 'public-key',
      authenticatorAttachment: 'platform',
      clientExtensionResults: {},
      response: { clientDataJSON: 'Aw', attestationObject: 'BA', transports: ['internal'] },
    });
    assert.ok(!JSON.stringify(json).includes(bytesToBase64url(secret)));
  });

  it('sends an assertion without the PRF secret, and leaves out an empty user handle and unknown attachments', () => {
    const json = assertionToJSON({
      id: 'abc',
      rawId: buffer(1, 2),
      type: 'public-key',
      authenticatorAttachment: null,
      getClientExtensionResults: () => results,
      response: { clientDataJSON: buffer(3), authenticatorData: buffer(5), signature: buffer(6), userHandle: new ArrayBuffer(0) },
    });
    assert.deepEqual(json, {
      id: 'abc',
      rawId: 'AQI',
      type: 'public-key',
      clientExtensionResults: {},
      response: { clientDataJSON: 'Aw', authenticatorData: 'BQ', signature: 'Bg' },
    });
  });

  it('reads the PRF secret only when the authenticator returned one', () => {
    assert.deepEqual(prfSecret({ getClientExtensionResults: () => results }), secret);
    assert.equal(prfSecret({ getClientExtensionResults: () => ({ prf: { enabled: true } }) }), null);
    assert.equal(prfSecret({ getClientExtensionResults: () => ({}) }), null);
  });
});
