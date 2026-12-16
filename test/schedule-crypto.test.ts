import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';
import { DecryptError, isValidEncryptionKey, ScheduleCrypto } from '../server/schedule-crypto.ts';

const KEY = randomBytes(32);
const SESSION_SECRET = 'test-secret-test-secret-test-secret-123';

describe('ScheduleCrypto', () => {
  it('round trips text and binary data', () => {
    const crypto = new ScheduleCrypto(KEY);
    const text = crypto.seal('hello app password', 'credential/a@example.test');
    assert.equal(crypto.open(text, 'credential/a@example.test').toString('utf8'), 'hello app password');
    const binary = randomBytes(5000);
    assert.deepEqual(crypto.open(crypto.seal(binary, 'message/1/a'), 'message/1/a'), binary);
    assert.equal(crypto.open(crypto.seal('', 'empty'), 'empty').length, 0);
  });

  it('never repeats a nonce and never reveals the plaintext', () => {
    const crypto = new ScheduleCrypto(KEY);
    const seen = new Set<string>();
    for (let index = 0; index < 500; index += 1) {
      const envelope = crypto.seal('same text every time', 'ctx');
      assert.equal(envelope.includes(Buffer.from('same text')), false);
      seen.add(envelope.subarray(5, 17).toString('hex'));
    }
    assert.equal(seen.size, 500);
  });

  it('fails closed when any single byte is flipped', () => {
    const crypto = new ScheduleCrypto(KEY);
    const envelope = crypto.seal('secret message body', 'message/1/a');
    for (let index = 0; index < envelope.length; index += 1) {
      const tampered = Buffer.from(envelope);
      tampered[index] = (tampered[index] ?? 0) ^ 0x01;
      assert.throws(() => crypto.open(tampered, 'message/1/a'), DecryptError, `byte ${index}`);
    }
  });

  it('fails closed on truncated, extended and empty input', () => {
    const crypto = new ScheduleCrypto(KEY);
    const envelope = crypto.seal('secret', 'ctx');
    assert.throws(() => crypto.open(envelope.subarray(0, envelope.length - 1), 'ctx'), DecryptError);
    assert.throws(() => crypto.open(Buffer.concat([envelope, Buffer.from([0])]), 'ctx'), DecryptError);
    assert.throws(() => crypto.open(Buffer.alloc(0), 'ctx'), DecryptError);
    assert.throws(() => crypto.open(Buffer.alloc(40), 'ctx'), DecryptError);
  });

  it('does not open a record under another key, another context or another record', () => {
    const crypto = new ScheduleCrypto(KEY);
    const other = new ScheduleCrypto(randomBytes(32));
    const envelope = crypto.seal('secret', 'credential/a@example.test');
    assert.throws(() => other.open(envelope, 'credential/a@example.test'), DecryptError);
    assert.throws(() => crypto.open(envelope, 'credential/b@example.test'), DecryptError);
    assert.throws(() => crypto.open(envelope, 'message/credential/a@example.test'), DecryptError);
    assert.equal(crypto.hasKeyOf(envelope), true);
    assert.equal(other.hasKeyOf(envelope), false);
  });

  it('errors never contain the secret or a reason', () => {
    const crypto = new ScheduleCrypto(KEY);
    const envelope = crypto.seal('very secret value', 'ctx');
    envelope[envelope.length - 1] = (envelope.at(-1) ?? 0) ^ 0xff;
    try {
      crypto.open(envelope, 'ctx');
      assert.fail('should not open');
    } catch (error) {
      assert.ok(error instanceof DecryptError);
      assert.doesNotMatch(String(error), /secret/);
    }
  });

  it('refuses a key of the wrong size', () => {
    assert.throws(() => new ScheduleCrypto(randomBytes(16)), RangeError);
    assert.throws(() => new ScheduleCrypto(Buffer.alloc(0)), RangeError);
  });
});

describe('key selection', () => {
  it('uses SCHEDULE_ENCRYPTION_KEY when given', () => {
    const explicit = ScheduleCrypto.fromEnvironment({ encryptionKey: KEY.toString('base64'), sessionSecret: SESSION_SECRET });
    const envelope = new ScheduleCrypto(KEY).seal('x', 'ctx');
    assert.equal(explicit.open(envelope, 'ctx').toString(), 'x');
  });

  it('derives a key from SESSION_SECRET otherwise, so a different secret gives a different key', () => {
    const first = ScheduleCrypto.fromEnvironment({ encryptionKey: undefined, sessionSecret: SESSION_SECRET });
    const again = ScheduleCrypto.fromEnvironment({ encryptionKey: undefined, sessionSecret: SESSION_SECRET });
    const rotated = ScheduleCrypto.fromEnvironment({ encryptionKey: undefined, sessionSecret: `${SESSION_SECRET}-rotated` });
    const envelope = first.seal('x', 'ctx');
    assert.equal(again.open(envelope, 'ctx').toString(), 'x');
    assert.throws(() => rotated.open(envelope, 'ctx'), DecryptError);
  });

  it('keeps a dedicated key working when SESSION_SECRET rotates', () => {
    const before = ScheduleCrypto.fromEnvironment({ encryptionKey: KEY.toString('base64'), sessionSecret: SESSION_SECRET });
    const after = ScheduleCrypto.fromEnvironment({ encryptionKey: KEY.toString('base64'), sessionSecret: 'a-completely-different-session-secret-value' });
    assert.equal(after.open(before.seal('queued', 'ctx'), 'ctx').toString(), 'queued');
  });

  it('never derives the session secret itself as the key', () => {
    const derived = ScheduleCrypto.fromEnvironment({ encryptionKey: undefined, sessionSecret: SESSION_SECRET });
    const raw = new ScheduleCrypto(Buffer.from(SESSION_SECRET.padEnd(32, '0').slice(0, 32)));
    assert.throws(() => raw.open(derived.seal('x', 'ctx'), 'ctx'), DecryptError);
  });

  it('validates the key format', () => {
    assert.equal(isValidEncryptionKey(KEY.toString('base64')), true);
    assert.equal(isValidEncryptionKey(randomBytes(31).toString('base64')), false);
    assert.equal(isValidEncryptionKey(randomBytes(33).toString('base64')), false);
    assert.equal(isValidEncryptionKey('not base64!'), false);
    assert.equal(isValidEncryptionKey(''), false);
    assert.equal(isValidEncryptionKey(`${KEY.toString('base64')}\n`), false);
  });
});
