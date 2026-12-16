import {
  VAULT_MAX_FAILED_UNLOCKS,
  VAULT_MAX_UNUSED_MS,
  afterFailedUnlock,
  afterSuccessfulUnlock,
  wipeReasonFor,
  type VaultMeta,
} from './vault-policy';

const DAY = 24 * 60 * 60 * 1000;
const meta: VaultMeta = {
  username: 'a@example.test',
  serverUrl: 'https://mail.example.test',
  createdAt: 0,
  lastUsedAt: 10 * DAY,
  failedUnlocks: 0,
};
const context = { now: 11 * DAY, serverUrl: 'https://mail.example.test', hasSecureLock: true };

describe('saved sign-in wipe rules', () => {
  it('keeps a fresh vault', () => {
    expect(wipeReasonFor(meta, context)).toBeNull();
  });
  it('wipes after 30 days unused, not before', () => {
    expect(wipeReasonFor(meta, { ...context, now: meta.lastUsedAt + VAULT_MAX_UNUSED_MS })).toBeNull();
    expect(wipeReasonFor(meta, { ...context, now: meta.lastUsedAt + VAULT_MAX_UNUSED_MS + 1 })).toBe('unused');
  });
  it('wipes after 5 failed unlocks', () => {
    let current = meta;
    for (let attempt = 1; attempt < VAULT_MAX_FAILED_UNLOCKS; attempt += 1) {
      current = afterFailedUnlock(current);
      expect(wipeReasonFor(current, context)).toBeNull();
    }
    current = afterFailedUnlock(current);
    expect(current.failedUnlocks).toBe(5);
    expect(wipeReasonFor(current, context)).toBe('too-many-failures');
  });
  it('a good unlock resets the failures and the clock', () => {
    const next = afterSuccessfulUnlock({ ...meta, failedUnlocks: 4 }, 20 * DAY);
    expect(next).toMatchObject({ failedUnlocks: 0, lastUsedAt: 20 * DAY });
  });
  it('wipes when the phone lost its secure screen lock or the server changed', () => {
    expect(wipeReasonFor(meta, { ...context, hasSecureLock: false })).toBe('no-passcode');
    expect(wipeReasonFor(meta, { ...context, serverUrl: 'https://other.example.test' })).toBe('server-changed');
  });
});
