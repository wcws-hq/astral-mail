import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { clearStalePasskeys, isStalePasskey, markStalePasskey } from '../../web/js/core/stale-passkeys.js';

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

describe('stale passkeys', () => {
  it('remembers a passkey whose password was refused, until a password is typed', () => {
    const storage = memoryStorage();
    assert.equal(isStalePasskey('abc', storage), false);
    markStalePasskey('abc', storage);
    markStalePasskey('abc', storage);
    assert.equal(isStalePasskey('abc', storage), true);
    assert.equal(isStalePasskey('other', storage), false);
    clearStalePasskeys(storage);
    assert.equal(isStalePasskey('abc', storage), false);
  });

  it('keeps only the latest entries and survives damaged or blocked storage', () => {
    const storage = memoryStorage();
    for (let i = 0; i < 30; i += 1) markStalePasskey(`id-${i}`, storage);
    assert.equal(isStalePasskey('id-29', storage), true);
    assert.equal(isStalePasskey('id-0', storage), false);
    storage.setItem('astral.stalePasskeys', '{not json');
    assert.equal(isStalePasskey('id-29', storage), false);
    const blocked = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    assert.doesNotThrow(() => markStalePasskey('x', blocked));
    assert.doesNotThrow(() => clearStalePasskeys(blocked));
    assert.equal(isStalePasskey('x', blocked), false);
  });
});
