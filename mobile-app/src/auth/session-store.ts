/**
 * Signed-in state of the app. The session itself lives on the server (an httpOnly cookie, kept by hand: see
 * core/cookies.ts); here is what the screens need to know and the actions that change it.
 */
import { create } from 'zustand';
import { clearQueryCache, queryClient } from '@/core/query';
import { KV_KEYS, kv } from '@/core/kv';
import { NetworkError, TimeoutError } from '@/core/errors';
import {
  clearSessionState,
  configureRuntime,
  dropApi,
  hasCsrfToken,
  onSessionEnded,
  onSessionLost,
  restoreCookies,
} from '@/core/runtime';
import { useConnectivity } from '@/core/connectivity';
import { defaultServerUrl } from '@/core/config';
import { fetchSession, login, logout, type LoginResult, type SessionInfo } from './auth-api';
import { SESSION_ENDED_MESSAGE } from './messages';
import {
  RESUME_ENDED_MESSAGE,
  clearResume,
  loadResumeMeta,
  resumeSession,
  type ResumeMeta,
  type ResumeResult,
} from './resume';
import { clearSecret, holdSecret } from './transient-secret';
import { secureStoreVault, type VaultProvider } from './vault';
import { WIPE_NOTICES, type VaultMeta, type WipeReason } from './vault-policy';

export type SessionStatus = 'booting' | 'needs-server' | 'signed-out' | 'signed-in';

interface LastSession {
  username: string;
  displayName: string;
  mailcowUiUrl: string;
  maxUploadBytes: number;
  scheduledSend: boolean;
  scheduleMaxHours: number;
  passkeys: boolean;
}

interface SessionState {
  status: SessionStatus;
  serverUrl: string | null;
  session: SessionInfo | null;
  /** A short sentence for the sign-in screen: the session ended, the saved sign-in was removed. */
  notice: string | null;
  vault: VaultMeta | null;
  /** This phone holds a device token ("Stay signed in"). Not secret: the token itself is in the secure store. */
  resume: ResumeMeta | null;
  /** True right after a password sign-in until the "make signing in easier" screen is answered. */
  offerPending: boolean;
  /** The person asked to enter another server address from the sign-in screen. */
  choosingServer: boolean;
  chooseServer: (choosing: boolean) => void;
  boot: () => Promise<void>;
  setServer: (url: string) => Promise<void>;
  /** Forget the server: wipes the session, the saved sign-in and the cache. */
  changeServer: () => Promise<void>;
  signInWithPassword: (username: string, password: string, code?: string) => Promise<LoginResult>;
  /** The session was created by another provider (a passkey). */
  completeSignIn: (session: SessionInfo, options?: { offer?: boolean }) => Promise<void>;
  signInWithVault: () => Promise<VaultSignIn>;
  /** Signs in from the device token, for the button on the sign-in screen (after the app lock was cancelled or the server was busy). */
  resumeNow: () => Promise<ResumeResult>;
  /** Re-reads what the phone holds about staying signed in, after it was turned on or off. */
  refreshResume: () => void;
  signOut: () => Promise<void>;
  dismissOffer: () => void;
  refreshVault: () => void;
  clearNotice: () => void;
}

export type VaultSignIn =
  { kind: 'signed-in' } | { kind: 'cancelled' } | { kind: 'failed'; message: string } | { kind: 'totp-required' };

/** Swappable for tests. */
let vaultProvider: VaultProvider = secureStoreVault;
export function setVaultProvider(provider: VaultProvider): void {
  vaultProvider = provider;
}

type CleanupHook = () => Promise<void>;
const beforeSignOutHooks: CleanupHook[] = [];
const wipeHooks: CleanupHook[] = [];

/** Work that needs the session while it still works, such as telling the server this phone is gone. */
export function onBeforeSignOut(hook: CleanupHook): void {
  beforeSignOutHooks.push(hook);
}

/** Work that removes this mailbox's data from the phone: sign-out, a server change, another mailbox signing in. */
export function onSessionWipe(hook: CleanupHook): void {
  wipeHooks.push(hook);
}

async function runHooks(hooks: readonly CleanupHook[]): Promise<void> {
  for (const hook of hooks) {
    try {
      await hook();
    } catch {
      // a feature's cleanup must never keep a person from signing out
    }
  }
}

function remember(session: SessionInfo): void {
  const saved: LastSession = {
    username: session.username,
    displayName: session.displayName,
    mailcowUiUrl: session.mailcowUiUrl,
    maxUploadBytes: session.maxUploadBytes,
    scheduledSend: session.scheduledSend,
    scheduleMaxHours: session.scheduleMaxHours,
    passkeys: session.passkeys,
  };
  kv.setJson(KV_KEYS.lastSession, saved);
}

/** The sign-in answer as it was last seen, for starting offline. It carries no token. */
function lastSession(): SessionInfo | null {
  const saved = kv.getJson<LastSession | null>(KV_KEYS.lastSession, null);
  return saved ? { ...saved, csrfToken: '' } : null;
}

const isOfflineFailure = (error: unknown): boolean => error instanceof NetworkError || error instanceof TimeoutError;

export const useSession = create<SessionState>((set, get) => {
  const vaultNotice = (reason: WipeReason | null): string | null => (reason ? WIPE_NOTICES[reason] || null : null);

  const wipeAll = async (): Promise<void> => {
    clearSecret();
    await vaultProvider.wipe();
    await clearResume();
    await clearSessionState();
    await runHooks(wipeHooks);
    await clearQueryCache();
    kv.remove(KV_KEYS.lastSession);
    kv.remove(KV_KEYS.outbox);
    kv.remove(KV_KEYS.draftIndex);
  };

  onSessionEnded(() => {
    if (get().status !== 'signed-in') return;
    set({
      status: 'signed-out',
      session: null,
      notice: get().notice ?? SESSION_ENDED_MESSAGE,
      offerPending: false,
      resume: loadResumeMeta(),
    });
  });

  /** Applies what a resume found out to the store. Returns what the API client should do with the request that failed. */
  const applyResume = (result: ResumeResult): 'resumed' | 'offline' | 'ended' => {
    if (result.kind === 'resumed') {
      // The new session is live even when its details could not be read just now: use what was last seen.
      const info = result.session ?? lastSession();
      if (result.session) remember(result.session);
      if (info) set({ session: info, status: 'signed-in', notice: null });
      set({ resume: loadResumeMeta() });
      return 'resumed';
    }
    set({ resume: loadResumeMeta() });
    if (result.kind === 'expired') {
      set({ notice: RESUME_ENDED_MESSAGE });
      return 'ended';
    }
    return result.kind === 'offline' || result.kind === 'unavailable' ? 'offline' : 'ended';
  };

  // Any request the server refuses for a lost session asks for a new one here, once for all of them.
  onSessionLost(async () => applyResume(await resumeSession()));

  // A phone that started offline has no CSRF token; once the server answers again, get the session (or a new one).
  useConnectivity.subscribe((state, previous) => {
    if (!previous.offline || state.offline || get().status !== 'signed-in' || hasCsrfToken()) return;
    void (async () => {
      try {
        const current = await fetchSession();
        if (current) {
          remember(current);
          set({ session: current });
          return;
        }
      } catch {
        return;
      }
      const outcome = applyResume(await resumeSession());
      if (outcome === 'ended') set({ status: 'signed-out', session: null, offerPending: false });
    })();
  });

  return {
    status: 'booting',
    serverUrl: null,
    session: null,
    notice: null,
    vault: null,
    resume: null,
    offerPending: false,
    choosingServer: false,

    chooseServer: (choosing) => {
      set({ choosingServer: choosing });
    },

    boot: async () => {
      const serverUrl = kv.get(KV_KEYS.serverUrl) ?? defaultServerUrl();
      if (!serverUrl) {
        set({ status: 'needs-server', serverUrl: null });
        return;
      }
      configureRuntime(serverUrl);
      set({ serverUrl });
      const wiped = await vaultProvider.enforcePolicy(serverUrl);
      set({ vault: vaultProvider.status(), notice: vaultNotice(wiped) });
      await restoreCookies();
      set({ resume: loadResumeMeta() });
      try {
        const session = await fetchSession();
        if (session) {
          remember(session);
          set({ status: 'signed-in', session });
          return;
        }
      } catch (error) {
        const saved = lastSession();
        // Nothing answered: start from what was last seen, so saved mail can be read offline.
        if (isOfflineFailure(error) && saved) {
          set({ status: 'signed-in', session: saved });
          return;
        }
        set({ status: 'signed-out', session: null });
        return;
      }
      await clearSessionState();
      // The cookie is gone or refused. A phone that stays signed in gets a new session from its device token, once.
      if (loadResumeMeta()) {
        const result = await resumeSession();
        const outcome = applyResume(result);
        if (outcome === 'resumed' && get().session) {
          set({ status: 'signed-in' });
          return;
        }
        const saved = lastSession();
        if (outcome === 'offline' && result.kind === 'offline' && saved) {
          set({ status: 'signed-in', session: saved });
          return;
        }
      }
      set({ status: 'signed-out', session: null });
    },

    setServer: async (url) => {
      const previous = get().serverUrl;
      if (previous && previous !== url) await wipeAll();
      kv.set(KV_KEYS.serverUrl, url);
      configureRuntime(url);
      set({
        serverUrl: url,
        status: 'signed-out',
        session: null,
        vault: null,
        resume: null,
        notice: null,
        choosingServer: false,
      });
    },

    changeServer: async () => {
      await wipeAll();
      kv.remove(KV_KEYS.serverUrl);
      dropApi();
      set({
        serverUrl: null,
        status: defaultServerUrl() ? 'signed-out' : 'needs-server',
        session: null,
        vault: null,
        resume: null,
        notice: null,
        offerPending: false,
        choosingServer: false,
      });
      if (defaultServerUrl()) await get().boot();
    },

    completeSignIn: async (session, options = {}) => {
      const previous = kv.getJson<LastSession | null>(KV_KEYS.lastSession, null);
      // Another mailbox on the same phone must not see the first one's cached mail.
      if (previous && previous.username !== session.username) {
        await clearQueryCache();
        await runHooks(wipeHooks);
      }
      remember(session);
      set({ status: 'signed-in', session, notice: null, offerPending: options.offer === true });
      void queryClient.invalidateQueries();
    },

    signInWithPassword: async (username, password, code) => {
      const result = await login(username, password, code);
      if (result.kind === 'signed-in') {
        // Kept in memory for the offer screen only.
        holdSecret(username.trim(), password);
        await get().completeSignIn(result.session, { offer: get().resume === null });
      }
      return result;
    },

    signInWithVault: async () => {
      const serverUrl = get().serverUrl;
      if (!serverUrl) return { kind: 'failed', message: 'The server address is not set.' };
      const unlocked = await vaultProvider.unlock(serverUrl);
      set({ vault: vaultProvider.status() });
      if (unlocked.kind === 'cancelled') return { kind: 'cancelled' };
      if (unlocked.kind === 'wiped') {
        set({ notice: vaultNotice(unlocked.reason) });
        return { kind: 'failed', message: WIPE_NOTICES[unlocked.reason] || 'Sign in with your password.' };
      }
      if (unlocked.kind === 'failed')
        return { kind: 'failed', message: 'Face ID or fingerprint did not match. Try again.' };
      const result = await login(unlocked.login.username, unlocked.login.password);
      if (result.kind === 'signed-in') {
        await get().completeSignIn(result.session);
        return { kind: 'signed-in' };
      }
      if (result.kind === 'totp-required') return { kind: 'totp-required' };
      if (result.code === 'invalid_credentials') {
        // The password changed: the saved copy is useless.
        await vaultProvider.wipe();
        set({ vault: null });
        return { kind: 'failed', message: 'Your saved password no longer works. Sign in with your new password.' };
      }
      return { kind: 'failed', message: result.message };
    },

    resumeNow: async () => {
      const result = await resumeSession();
      const outcome = applyResume(result);
      if (outcome === 'resumed' && get().session) set({ status: 'signed-in' });
      return result;
    },

    refreshResume: () => {
      set({ resume: loadResumeMeta() });
    },

    signOut: async () => {
      if (get().status === 'signed-in') {
        await runHooks(beforeSignOutHooks);
        await logout();
      }
      await wipeAll();
      set({ status: 'signed-out', session: null, vault: null, resume: null, notice: null, offerPending: false });
    },

    dismissOffer: () => {
      clearSecret();
      set({ offerPending: false });
    },

    refreshVault: () => {
      set({ vault: vaultProvider.status() });
    },

    clearNotice: () => {
      set({ notice: null });
    },
  };
});
