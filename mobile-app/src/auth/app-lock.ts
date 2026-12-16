/**
 * The app lock: Face ID, a fingerprint or the phone passcode before the app shows mail, after the app was in the
 * background for longer than the chosen time. Separate from the saved sign-in (vault.ts): it protects what is on screen
 * and in the cache, and works with or without a saved password.
 */
import * as LocalAuthentication from 'expo-local-authentication';
import { create } from 'zustand';
import { KV_KEYS, kv } from '@/core/kv';

export type LockTimeout = 0 | 60_000 | 300_000 | 900_000 | 3_600_000;

export const LOCK_TIMEOUTS: readonly { value: LockTimeout; label: string }[] = [
  { value: 0, label: 'Immediately' },
  { value: 60_000, label: 'After 1 minute' },
  { value: 300_000, label: 'After 5 minutes' },
  { value: 900_000, label: 'After 15 minutes' },
  { value: 3_600_000, label: 'After 1 hour' },
];

interface Saved {
  enabled: boolean;
  timeoutMs: LockTimeout;
}

interface LockState extends Saved {
  /** Locked until the person authenticates. Starts locked when the lock is on, so a cold start asks too. */
  locked: boolean;
  /** When the app last left the foreground, for the timeout. */
  leftAt: number | null;
  enable: (timeoutMs?: LockTimeout) => Promise<boolean>;
  disable: () => Promise<boolean>;
  setTimeoutMs: (timeoutMs: LockTimeout) => void;
  unlock: () => Promise<boolean>;
  /** Called when the app state changes. */
  appStateChanged: (state: 'active' | 'inactive' | 'background', now?: number) => void;
}

const saved = kv.getJson<Saved>(KV_KEYS.appLock, { enabled: false, timeoutMs: 60_000 });

async function authenticate(prompt: string): Promise<boolean> {
  const result = await LocalAuthentication.authenticateAsync({
    promptMessage: prompt,
    fallbackLabel: 'Use passcode',
    cancelLabel: 'Cancel',
    disableDeviceFallback: false,
  });
  return result.success;
}

export async function lockIsAvailable(): Promise<boolean> {
  return (await LocalAuthentication.hasHardwareAsync()) && (await LocalAuthentication.isEnrolledAsync());
}

/** Whether the lock should show now, given how long the app was away. Pure. */
export function shouldLock(leftAt: number | null, now: number, timeoutMs: number): boolean {
  return leftAt !== null && now - leftAt >= timeoutMs;
}

export const useAppLock = create<LockState>((set, get) => {
  const persist = (patch: Partial<Saved>): void => {
    const { enabled, timeoutMs } = { ...get(), ...patch };
    kv.setJson(KV_KEYS.appLock, { enabled, timeoutMs } satisfies Saved);
  };
  return {
    enabled: saved.enabled,
    timeoutMs: saved.timeoutMs,
    locked: saved.enabled,
    leftAt: null,

    enable: async (timeoutMs) => {
      if (!(await lockIsAvailable())) return false;
      if (!(await authenticate('Turn on the app lock'))) return false;
      const next = timeoutMs ?? get().timeoutMs;
      persist({ enabled: true, timeoutMs: next });
      set({ enabled: true, timeoutMs: next, locked: false });
      return true;
    },

    disable: async () => {
      if (!(await authenticate('Turn off the app lock'))) return false;
      persist({ enabled: false });
      set({ enabled: false, locked: false });
      return true;
    },

    setTimeoutMs: (timeoutMs) => {
      persist({ timeoutMs });
      set({ timeoutMs });
    },

    unlock: async () => {
      const ok = await authenticate('Unlock Astral Mail');
      if (ok) set({ locked: false, leftAt: null });
      return ok;
    },

    appStateChanged: (state, now = Date.now()) => {
      const { enabled, leftAt, timeoutMs } = get();
      if (!enabled) return;
      if (state === 'background') {
        set({ leftAt: now });
      } else if (state === 'active') {
        if (shouldLock(leftAt, now, timeoutMs)) set({ locked: true });
        set({ leftAt: null });
      }
    },
  };
});
