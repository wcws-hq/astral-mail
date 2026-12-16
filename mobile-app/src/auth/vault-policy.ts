/**
 * When the stored sign-in (the opt-in "Stay signed in with Face ID" password) must be wiped. Pure, so the rules are
 * tested without a device. The vault itself is in vault.ts.
 */

export const VAULT_MAX_UNUSED_MS = 30 * 24 * 60 * 60 * 1000;
export const VAULT_MAX_FAILED_UNLOCKS = 5;

export interface VaultMeta {
  username: string;
  serverUrl: string;
  createdAt: number;
  lastUsedAt: number;
  failedUnlocks: number;
}

export type WipeReason =
  | 'unused'
  | 'too-many-failures'
  | 'no-passcode'
  | 'server-changed'
  | 'sign-out'
  | 'turned-off'
  | 'item-missing'
  | 'invalidated';

export interface VaultContext {
  now: number;
  serverUrl: string;
  /** Whether the device still has a screen lock with biometrics enrolled. */
  hasSecureLock: boolean;
}

/** Null when the vault may be used, otherwise the reason it must be wiped. */
export function wipeReasonFor(meta: VaultMeta, context: VaultContext): WipeReason | null {
  if (!context.hasSecureLock) return 'no-passcode';
  if (meta.serverUrl !== context.serverUrl) return 'server-changed';
  if (context.now - meta.lastUsedAt > VAULT_MAX_UNUSED_MS) return 'unused';
  if (meta.failedUnlocks >= VAULT_MAX_FAILED_UNLOCKS) return 'too-many-failures';
  return null;
}

export function afterFailedUnlock(meta: VaultMeta): VaultMeta {
  return { ...meta, failedUnlocks: meta.failedUnlocks + 1 };
}

export function afterSuccessfulUnlock(meta: VaultMeta, now: number): VaultMeta {
  return { ...meta, failedUnlocks: 0, lastUsedAt: now };
}

export const WIPE_NOTICES: Record<WipeReason, string> = {
  unused: 'The saved sign-in was removed because it was not used for 30 days.',
  'too-many-failures': 'The saved sign-in was removed after 5 failed unlock attempts.',
  'no-passcode':
    'The saved sign-in was removed because this phone no longer has a screen lock with Face ID or a fingerprint.',
  'server-changed': 'The saved sign-in was removed because the server address changed.',
  'sign-out': '',
  'turned-off': '',
  'item-missing': 'The saved sign-in is no longer available on this phone. Sign in again.',
  invalidated: 'The saved sign-in was removed because the phone security settings changed. Sign in again.',
};
