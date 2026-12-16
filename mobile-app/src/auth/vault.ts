/**
 * The opt-in "Stay signed in with Face ID or fingerprint" store. The mailbox password is kept in the OS secure store,
 * and only with the person's explicit choice:
 *   iOS      Keychain, accessible WhenPasscodeSetThisDeviceOnly, access control biometryCurrentSet: never synced to iCloud,
 *            never in backups, removed by the OS when the passcode is removed, invalid when the enrolled faces or fingers change.
 *   Android  Keystore key that requires user authentication for every use, invalidated when biometrics change.
 * It is wiped after 30 days unused, after 5 failed unlocks, on sign-out, on a server change and when the phone no longer
 * has a secure screen lock (vault-policy.ts). The password is never logged and never reaches a cache.
 *
 * VaultProvider is the seam for a future per-device credential issued by the server: it would implement the same
 * interface with a revocable token instead of the password, and nothing that uses it would change.
 */
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import { KV_KEYS, kv } from '@/core/kv';
import {
  VAULT_MAX_FAILED_UNLOCKS,
  afterFailedUnlock,
  afterSuccessfulUnlock,
  wipeReasonFor,
  type VaultMeta,
  type WipeReason,
} from './vault-policy';

const ITEM_KEY = 'astral.vault.credential';
const PROMPT = 'Unlock your saved sign-in';

export interface StoredLogin {
  username: string;
  password: string;
}

export type UnlockResult =
  | { kind: 'unlocked'; login: StoredLogin }
  | { kind: 'cancelled' }
  | { kind: 'failed' }
  | { kind: 'wiped'; reason: WipeReason };

export interface VaultProvider {
  /** Face ID, fingerprint or a screen lock is available, so the option can be offered at all. */
  isSupported(): Promise<boolean>;
  /** What is stored, without unlocking it. */
  status(): VaultMeta | null;
  enable(login: StoredLogin, serverUrl: string): Promise<void>;
  unlock(serverUrl: string): Promise<UnlockResult>;
  /** Checks the wipe rules that need no unlock (age, server, lock screen). Returns the reason when it wiped. */
  enforcePolicy(serverUrl: string): Promise<WipeReason | null>;
  wipe(): Promise<void>;
}

async function hasSecureLock(): Promise<boolean> {
  const level = await LocalAuthentication.getEnrolledLevelAsync();
  return level !== LocalAuthentication.SecurityLevel.NONE;
}

function readMeta(): VaultMeta | null {
  return kv.getJson<VaultMeta | null>(KV_KEYS.vaultMeta, null);
}

function writeMeta(meta: VaultMeta): void {
  kv.setJson(KV_KEYS.vaultMeta, meta);
}

const looksLikeCancel = (error: unknown): boolean =>
  /cancel|dismiss|user_cancel|negative button/i.test(
    error instanceof Error ? `${error.name} ${error.message}` : String(error),
  );

export const secureStoreVault: VaultProvider = {
  async isSupported() {
    if (!(await LocalAuthentication.hasHardwareAsync())) return false;
    return (await LocalAuthentication.isEnrolledAsync()) && SecureStore.canUseBiometricAuthentication();
  },

  status: readMeta,

  async enable(login, serverUrl) {
    await SecureStore.setItemAsync(ITEM_KEY, JSON.stringify(login), {
      requireAuthentication: true,
      authenticationPrompt: 'Save your sign-in on this phone',
      keychainAccessible: SecureStore.WHEN_PASSCODE_SET_THIS_DEVICE_ONLY,
    });
    const now = Date.now();
    writeMeta({ username: login.username, serverUrl, createdAt: now, lastUsedAt: now, failedUnlocks: 0 });
  },

  async enforcePolicy(serverUrl) {
    const meta = readMeta();
    if (!meta) return null;
    const reason = wipeReasonFor(meta, { now: Date.now(), serverUrl, hasSecureLock: await hasSecureLock() });
    if (reason) await secureStoreVault.wipe();
    return reason;
  },

  async unlock(serverUrl) {
    const meta = readMeta();
    if (!meta) return { kind: 'wiped', reason: 'item-missing' };
    const reason = await secureStoreVault.enforcePolicy(serverUrl);
    if (reason) return { kind: 'wiped', reason };
    let raw: string | null;
    try {
      raw = await SecureStore.getItemAsync(ITEM_KEY, { requireAuthentication: true, authenticationPrompt: PROMPT });
    } catch (error) {
      if (looksLikeCancel(error)) return { kind: 'cancelled' };
      const next = afterFailedUnlock(meta);
      if (next.failedUnlocks >= VAULT_MAX_FAILED_UNLOCKS) {
        await secureStoreVault.wipe();
        return { kind: 'wiped', reason: 'too-many-failures' };
      }
      writeMeta(next);
      // A key that no longer exists (biometrics changed, passcode removed) cannot come back.
      if (/invalidat|not found|no such|key permanently/i.test(error instanceof Error ? error.message : '')) {
        await secureStoreVault.wipe();
        return { kind: 'wiped', reason: 'invalidated' };
      }
      return { kind: 'failed' };
    }
    if (raw === null) {
      await secureStoreVault.wipe();
      return { kind: 'wiped', reason: 'item-missing' };
    }
    writeMeta(afterSuccessfulUnlock(meta, Date.now()));
    return { kind: 'unlocked', login: JSON.parse(raw) as StoredLogin };
  },

  async wipe() {
    kv.remove(KV_KEYS.vaultMeta);
    try {
      await SecureStore.deleteItemAsync(ITEM_KEY, { requireAuthentication: false });
    } catch {
      // the item may already be gone (the OS removes it when the passcode is removed)
    }
  },
};
