import { KV_KEYS, kv } from '@/core/kv';
import { NetworkError } from '@/core/errors';
import type { SessionInfo } from './auth-api';
import { onBeforeSignOut, onSessionWipe, setVaultProvider, useSession } from './session-store';
import type { VaultProvider } from './vault';
import type { WipeReason } from './vault-policy';

const mockFetchSession = jest.fn();
const mockLogin = jest.fn();
const mockLogout = jest.fn();
const mockResume = jest.fn();
const mockMeta: { current: { deviceId: string; expiresAt: number } | null } = { current: null };
const mockClearSessionState = jest.fn(() => Promise.resolve());

jest.mock('./auth-api', () => ({
  fetchSession: () => mockFetchSession() as unknown,
  login: (...args: unknown[]) => mockLogin(...args) as unknown,
  logout: () => mockLogout() as unknown,
}));
jest.mock('./resume', () => ({
  RESUME_ENDED_MESSAGE: 'This phone was signed out. Sign in again.',
  loadResumeMeta: () => mockMeta.current,
  resumeSession: () => mockResume() as unknown,
  clearResume: () => {
    mockMeta.current = null;
    return Promise.resolve();
  },
}));
jest.mock('@/core/runtime', () => ({
  configureRuntime: jest.fn(),
  dropApi: jest.fn(),
  onSessionEnded: jest.fn(),
  onSessionLost: jest.fn(),
  hasCsrfToken: () => true,
  restoreCookies: () => Promise.resolve(),
  clearSessionState: () => mockClearSessionState(),
}));
jest.mock('@/core/query', () => ({
  clearQueryCache: jest.fn(() => Promise.resolve()),
  queryClient: { invalidateQueries: jest.fn() },
}));
jest.mock('@/core/config', () => ({ defaultServerUrl: () => '' }));

const session: SessionInfo = {
  username: 'demo@example.test',
  displayName: 'Demo User',
  csrfToken: 'csrf',
  mailcowUiUrl: 'https://mail.example.test',
  maxUploadBytes: 1000,
  scheduledSend: true,
  scheduleMaxHours: 168,
  passkeys: true,
};

const vault: jest.Mocked<VaultProvider> = {
  isSupported: jest.fn(),
  status: jest.fn(() => null),
  enable: jest.fn(),
  unlock: jest.fn(),
  enforcePolicy: jest.fn<Promise<WipeReason | null>, [string]>(() => Promise.resolve(null)),
  wipe: jest.fn(() => Promise.resolve()),
};

beforeEach(() => {
  jest.clearAllMocks();
  mockMeta.current = null;
  kv.clearAll();
  setVaultProvider(vault);
  useSession.setState({
    status: 'booting',
    serverUrl: null,
    session: null,
    notice: null,
    vault: null,
    offerPending: false,
  });
});

describe('boot', () => {
  it('asks for the server when none is set', async () => {
    await useSession.getState().boot();
    expect(useSession.getState().status).toBe('needs-server');
  });

  it('is signed in when the server knows the cookie', async () => {
    kv.set(KV_KEYS.serverUrl, 'https://mail.example.test');
    mockFetchSession.mockResolvedValue(session);
    await useSession.getState().boot();
    expect(useSession.getState()).toMatchObject({ status: 'signed-in', serverUrl: 'https://mail.example.test' });
    expect(useSession.getState().session?.username).toBe('demo@example.test');
  });

  it('signs out and forgets the cookie when the session expired', async () => {
    kv.set(KV_KEYS.serverUrl, 'https://mail.example.test');
    mockFetchSession.mockResolvedValue(null);
    await useSession.getState().boot();
    expect(useSession.getState().status).toBe('signed-out');
    expect(mockClearSessionState).toHaveBeenCalled();
  });

  it('starts from the last session when nothing answers, so saved mail reads offline', async () => {
    kv.set(KV_KEYS.serverUrl, 'https://mail.example.test');
    mockFetchSession.mockResolvedValueOnce(session);
    await useSession.getState().boot();
    mockFetchSession.mockRejectedValue(new NetworkError());
    await useSession.getState().boot();
    expect(useSession.getState().status).toBe('signed-in');
    expect(useSession.getState().session?.csrfToken).toBe('');
  });

  it('is signed out when nothing answers and there is no saved session', async () => {
    kv.set(KV_KEYS.serverUrl, 'https://mail.example.test');
    mockFetchSession.mockRejectedValue(new NetworkError());
    await useSession.getState().boot();
    expect(useSession.getState().status).toBe('signed-out');
  });

  it('tells the person when the saved sign-in was removed by policy', async () => {
    kv.set(KV_KEYS.serverUrl, 'https://mail.example.test');
    vault.enforcePolicy.mockResolvedValueOnce('unused');
    mockFetchSession.mockResolvedValue(null);
    await useSession.getState().boot();
    expect(useSession.getState().notice).toMatch(/30 days/);
  });
});

describe('sign in and out', () => {
  it('a password sign-in offers the easier ways in and keeps no password in the store', async () => {
    mockLogin.mockResolvedValue({ kind: 'signed-in', session });
    const result = await useSession.getState().signInWithPassword('demo@example.test', 'secret-password');
    expect(result.kind).toBe('signed-in');
    const state = useSession.getState();
    expect(state).toMatchObject({ status: 'signed-in', offerPending: true });
    expect(JSON.stringify(state)).not.toContain('secret-password');
    expect(kv.get(KV_KEYS.lastSession)).not.toContain('csrf');
  });

  it('a failed sign-in changes nothing', async () => {
    mockLogin.mockResolvedValue({
      kind: 'failed',
      code: 'invalid_credentials',
      message: 'Incorrect email address or password.',
    });
    const result = await useSession.getState().signInWithPassword('demo@example.test', 'wrong');
    expect(result.kind).toBe('failed');
    expect(useSession.getState().status).toBe('booting');
  });

  it('sign-out ends the server session and wipes the saved sign-in, the cookie, the cache and the outbox', async () => {
    mockLogin.mockResolvedValue({ kind: 'signed-in', session });
    await useSession.getState().signInWithPassword('demo@example.test', 'secret-password');
    kv.set(KV_KEYS.outbox, '[{"to":"a@b.c"}]');
    await useSession.getState().signOut();
    expect(mockLogout).toHaveBeenCalled();
    expect(vault.wipe).toHaveBeenCalled();
    expect(mockClearSessionState).toHaveBeenCalled();
    expect(kv.get(KV_KEYS.outbox)).toBeNull();
    expect(kv.get(KV_KEYS.lastSession)).toBeNull();
    expect(useSession.getState()).toMatchObject({ status: 'signed-out', session: null });
  });

  it('changing the server wipes everything first', async () => {
    useSession.setState({ serverUrl: 'https://one.example.test', status: 'signed-out' });
    await useSession.getState().setServer('https://two.example.test');
    expect(vault.wipe).toHaveBeenCalled();
    expect(kv.get(KV_KEYS.serverUrl)).toBe('https://two.example.test');
  });

  it('the saved sign-in removes itself when the password no longer works', async () => {
    useSession.setState({ serverUrl: 'https://mail.example.test' });
    vault.unlock.mockResolvedValue({ kind: 'unlocked', login: { username: 'demo@example.test', password: 'old' } });
    mockLogin.mockResolvedValue({ kind: 'failed', code: 'invalid_credentials', message: 'x' });
    const result = await useSession.getState().signInWithVault();
    expect(result.kind).toBe('failed');
    expect(vault.wipe).toHaveBeenCalled();
  });

  it('cancelling the biometric prompt does nothing', async () => {
    useSession.setState({ serverUrl: 'https://mail.example.test' });
    vault.unlock.mockResolvedValue({ kind: 'cancelled' });
    expect(await useSession.getState().signInWithVault()).toEqual({ kind: 'cancelled' });
    expect(mockLogin).not.toHaveBeenCalled();
  });
});

describe('cleanup hooks of other features', () => {
  const order: string[] = [];
  const before = jest.fn(() => {
    order.push('before');
    return Promise.resolve();
  });
  const wipe = jest.fn(() => {
    order.push('wipe');
    return Promise.resolve();
  });
  const broken = jest.fn(() => Promise.reject(new Error('the phone refused')));

  beforeAll(() => {
    onBeforeSignOut(broken);
    onBeforeSignOut(before);
    onSessionWipe(broken);
    onSessionWipe(wipe);
  });
  beforeEach(() => {
    order.length = 0;
    mockLogout.mockImplementation(() => {
      order.push('logout');
      return Promise.resolve();
    });
  });

  it('sign-out runs the before hooks while the session still works, then wipes, even when one hook fails', async () => {
    mockLogin.mockResolvedValue({ kind: 'signed-in', session });
    await useSession.getState().signInWithPassword('demo@example.test', 'secret-password');
    await useSession.getState().signOut();
    expect(order).toEqual(['before', 'logout', 'wipe']);
    expect(useSession.getState().status).toBe('signed-out');
  });

  it('a server change wipes the data of the other features', async () => {
    useSession.setState({ serverUrl: 'https://one.example.test', status: 'signed-out' });
    await useSession.getState().setServer('https://two.example.test');
    expect(wipe).toHaveBeenCalled();
  });

  it('another mailbox signing in wipes the data of the previous one', async () => {
    kv.setJson(KV_KEYS.lastSession, { ...session, username: 'someone@example.test' });
    await useSession.getState().completeSignIn(session);
    expect(wipe).toHaveBeenCalledTimes(1);
    wipe.mockClear();
    await useSession.getState().completeSignIn(session);
    expect(wipe).not.toHaveBeenCalled();
  });
});

describe('staying signed in (device token)', () => {
  beforeEach(() => {
    kv.set(KV_KEYS.serverUrl, 'https://mail.example.test');
    mockMeta.current = { deviceId: 'dev-1', expiresAt: 5 };
  });

  it('cold start with a refused cookie resumes once and is signed in without a password', async () => {
    mockFetchSession.mockResolvedValueOnce(null);
    mockResume.mockResolvedValue({ kind: 'resumed', session });
    await useSession.getState().boot();
    expect(mockResume).toHaveBeenCalledTimes(1);
    expect(mockLogin).not.toHaveBeenCalled();
    expect(useSession.getState()).toMatchObject({ status: 'signed-in', notice: null });
    expect(useSession.getState().session?.username).toBe('demo@example.test');
  });

  it('does not resume when the cookie still works', async () => {
    mockFetchSession.mockResolvedValue(session);
    await useSession.getState().boot();
    expect(mockResume).not.toHaveBeenCalled();
    expect(useSession.getState().status).toBe('signed-in');
  });

  it('an expired token returns to sign-in with a short plain message', async () => {
    mockFetchSession.mockResolvedValue(null);
    mockResume.mockImplementation(() => {
      mockMeta.current = null;
      return Promise.resolve({ kind: 'expired' });
    });
    await useSession.getState().boot();
    expect(useSession.getState()).toMatchObject({
      status: 'signed-out',
      notice: 'This phone was signed out. Sign in again.',
      resume: null,
    });
  });

  it('with no connection it keeps the token and opens the saved mail offline', async () => {
    mockFetchSession.mockResolvedValueOnce(session);
    await useSession.getState().boot();
    mockFetchSession.mockResolvedValue(null);
    mockResume.mockResolvedValue({ kind: 'offline' });
    await useSession.getState().boot();
    expect(useSession.getState().status).toBe('signed-in');
    expect(useSession.getState().resume).toEqual({ deviceId: 'dev-1', expiresAt: 5 });
  });

  it('with no connection and nothing saved it stays signed out but offers to continue', async () => {
    mockFetchSession.mockResolvedValue(null);
    mockResume.mockResolvedValue({ kind: 'offline' });
    await useSession.getState().boot();
    expect(useSession.getState().status).toBe('signed-out');
    expect(useSession.getState().resume).not.toBeNull();
  });

  it('a cancelled app lock keeps the token and shows the continue button', async () => {
    mockFetchSession.mockResolvedValue(null);
    mockResume.mockResolvedValue({ kind: 'locked' });
    await useSession.getState().boot();
    expect(useSession.getState()).toMatchObject({ status: 'signed-out', resume: { deviceId: 'dev-1', expiresAt: 5 } });
    mockResume.mockResolvedValue({ kind: 'resumed', session });
    expect((await useSession.getState().resumeNow()).kind).toBe('resumed');
    expect(useSession.getState().status).toBe('signed-in');
  });

  it('a password sign-in offers staying signed in only when the phone does not already hold a token', async () => {
    mockLogin.mockResolvedValue({ kind: 'signed-in', session });
    useSession.setState({ resume: null });
    await useSession.getState().signInWithPassword('demo@example.test', 'pw-123456');
    expect(useSession.getState().offerPending).toBe(true);
    useSession.setState({ offerPending: false, resume: { deviceId: 'dev-1', expiresAt: 5 } });
    await useSession.getState().signInWithPassword('demo@example.test', 'pw-123456');
    expect(useSession.getState().offerPending).toBe(false);
  });

  it('sign-out wipes the device token', async () => {
    mockLogin.mockResolvedValue({ kind: 'signed-in', session });
    await useSession.getState().signInWithPassword('demo@example.test', 'pw-123456');
    await useSession.getState().signOut();
    expect(mockMeta.current).toBeNull();
    expect(useSession.getState().resume).toBeNull();
  });
});
