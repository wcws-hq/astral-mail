import * as SecureStore from 'expo-secure-store';
import { KV_KEYS, kv } from '@/core/kv';
import { NetworkError, SessionEndedError } from '@/core/errors';
import {
  clearSessionState,
  configureRuntime,
  cookieJar,
  getApi,
  onSessionEnded,
  onSessionLost,
  setCsrfToken,
} from '@/core/runtime';
import { useAppLock } from './app-lock';
import {
  clearResume,
  enableStaySignedIn,
  forgetThisPhone,
  loadResumeMeta,
  readStoredResume,
  resumeSession,
  storeResume,
} from './resume';

const mockRegister = jest.fn();
const mockUnregister = jest.fn(() => Promise.resolve());
jest.mock('@/sync/devices', () => ({
  registerThisDevice: (...args: unknown[]) => mockRegister(...args) as unknown,
  unregisterThisDevice: () => mockUnregister(),
}));

/** A stand-in for the Astral Mail server: the resume route, the session route, one mail route and the stay-signed-in route. */
function fakeServer() {
  const state = {
    token: 'token-1',
    generation: 0,
    expired: false,
    down: false,
    resumes: 0,
    mailCalls: 0,
    seenResumeHeaders: [] as Record<string, string>[],
  };
  let live = new Set<string>();
  const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const handler = (url: string, init: RequestInit): Response => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    const path = new URL(url).pathname;
    const cookie = headers.Cookie ?? '';
    const sid = /wm_sid=([^;]+)/.exec(cookie)?.[1];
    const authed = sid !== undefined && live.has(sid) && headers['X-CSRF-Token'] === `csrf-${sid}`;
    if (path === '/api/mobile/session/resume') {
      state.resumes += 1;
      state.seenResumeHeaders.push(headers);
      if (state.down) throw new TypeError('Network request failed');
      const body = JSON.parse(init.body as string) as { deviceId: string; deviceToken: string };
      if (state.expired) return json(401, { code: 'session_expired', message: 'Expired.' });
      if (body.deviceToken !== state.token) return json(401, { code: 'invalid_token', message: 'Not valid.' });
      state.generation += 1;
      state.token = `token-${state.generation + 1}`;
      const fresh = `s${state.generation}`;
      live = new Set([fresh]);
      return json(
        200,
        { csrfToken: `csrf-${fresh}`, deviceToken: state.token, expiresAt: 2_000_000 + state.generation },
        { 'set-cookie': `wm_sid=${fresh}; Path=/; HttpOnly` },
      );
    }
    if (state.down) throw new TypeError('Network request failed');
    if (path === '/api/auth/session') {
      return authed
        ? json(200, {
            username: 'demo@example.test',
            displayName: 'Demo',
            csrfToken: `csrf-${sid}`,
            mailcowUiUrl: '',
            maxUploadBytes: 1,
            scheduledSend: false,
            scheduleMaxHours: 0,
            passkeys: false,
          })
        : json(401, { error: 'unauthenticated' });
    }
    if (path === '/api/sogo/me/Mail/mailAccounts') {
      state.mailCalls += 1;
      return authed ? json(200, [{ name: 'demo' }]) : json(401, { error: 'session_expired' });
    }
    if (path.endsWith('/stay-signed-in'))
      return authed
        ? json(200, { deviceToken: 'token-1', expiresAt: 1_000_000 })
        : json(401, { error: 'unauthenticated' });
    return json(404, { error: 'not_found' });
  };
  return {
    state,
    handler,
    sessionStart: () => {
      live = new Set(['old']);
    },
  };
}

let server: ReturnType<typeof fakeServer>;

beforeEach(async () => {
  jest.clearAllMocks();
  kv.clearAll();
  await clearResume();
  await clearSessionState();
  server = fakeServer();
  global.fetch = ((url: string, init: RequestInit) => {
    try {
      return Promise.resolve(server.handler(url, init));
    } catch {
      return Promise.reject(new TypeError('Network request failed'));
    }
  }) as typeof fetch;
  configureRuntime('https://mail.example.test');
  cookieJar.load('wm_sid=stale');
  setCsrfToken('csrf-stale');
  onSessionLost(async () => {
    const result = await resumeSession();
    return result.kind === 'resumed'
      ? 'resumed'
      : result.kind === 'offline' || result.kind === 'unavailable'
        ? 'offline'
        : 'ended';
  });
  useAppLock.setState({ enabled: false, locked: false });
  mockRegister.mockResolvedValue({ state: 'no-token', deviceId: 'dev-1', reason: 'permission' });
});

describe('resuming a lost session', () => {
  it('gets a new session from the device token and replays the failed request', async () => {
    await storeResume({ deviceId: 'dev-1', deviceToken: 'token-1', expiresAt: 1_000_000 });
    const accounts = await getApi().sogo.get(['Mail', 'mailAccounts']);
    expect(accounts).toEqual([{ name: 'demo' }]);
    expect(server.state.resumes).toBe(1);
    // the first call was refused, the replay worked
    expect(server.state.mailCalls).toBe(2);
    expect(cookieJar.header()).toBe('wm_sid=s1');
    expect(await readStoredResume()).toMatchObject({ deviceId: 'dev-1', deviceToken: 'token-2', expiresAt: 2_000_001 });
  });

  it('sends neither the cookie nor the CSRF token with the resume request', async () => {
    await storeResume({ deviceId: 'dev-1', deviceToken: 'token-1', expiresAt: 1 });
    await resumeSession();
    const headers = server.state.seenResumeHeaders[0] ?? {};
    expect(headers.Cookie).toBeUndefined();
    expect(headers['X-CSRF-Token']).toBeUndefined();
  });

  it('makes one resume for a burst of failing requests, and every request is replayed', async () => {
    await storeResume({ deviceId: 'dev-1', deviceToken: 'token-1', expiresAt: 1_000_000 });
    const results = await Promise.all(Array.from({ length: 6 }, () => getApi().sogo.get(['Mail', 'mailAccounts'])));
    expect(results).toHaveLength(6);
    expect(server.state.resumes).toBe(1);
    expect((await readStoredResume())?.deviceToken).toBe('token-2');
  });

  it('never loops: a replay that is refused again ends the session', async () => {
    await storeResume({ deviceId: 'dev-1', deviceToken: 'token-1', expiresAt: 1_000_000 });
    const ended = jest.fn();
    onSessionEnded(ended);
    configureRuntime('https://mail.example.test');
    onSessionLost(async () => {
      const result = await resumeSession();
      return result.kind === 'resumed' ? 'resumed' : 'ended';
    });
    // the server loses the new session straight away
    const original = server.handler;
    server.handler = (url, init) => {
      const response = original(url, init);
      if (url.endsWith('/Mail/mailAccounts'))
        return new Response(JSON.stringify({ error: 'session_expired' }), { status: 401 });
      return response;
    };
    await expect(getApi().sogo.get(['Mail', 'mailAccounts'])).rejects.toBeInstanceOf(SessionEndedError);
    expect(server.state.resumes).toBe(1);
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it('an expired or invalid token is wiped and the session ends with a plain error', async () => {
    await storeResume({ deviceId: 'dev-1', deviceToken: 'token-1', expiresAt: 1_000_000 });
    server.state.expired = true;
    const ended = jest.fn();
    onSessionEnded(ended);
    configureRuntime('https://mail.example.test');
    onSessionLost(async () => ((await resumeSession()).kind === 'resumed' ? 'resumed' : 'ended'));
    await expect(getApi().sogo.get(['Mail', 'mailAccounts'])).rejects.toBeInstanceOf(SessionEndedError);
    expect(ended).toHaveBeenCalled();
    expect(await readStoredResume()).toBeNull();
    expect(loadResumeMeta()).toBeNull();
    // with no token there is nothing left to try
    expect(await resumeSession()).toEqual({ kind: 'none' });
    expect(server.state.resumes).toBe(1);
  });

  it('a token the server does not know is wiped too', async () => {
    await storeResume({ deviceId: 'dev-1', deviceToken: 'someone-elses', expiresAt: 1 });
    expect(await resumeSession()).toEqual({ kind: 'expired' });
    expect(await readStoredResume()).toBeNull();
  });

  it('keeps the token when nothing answers, and surfaces offline instead of signing out', async () => {
    await storeResume({ deviceId: 'dev-1', deviceToken: 'token-1', expiresAt: 1_000_000 });
    server.state.down = true;
    await expect(getApi().sogo.get(['Mail', 'mailAccounts'])).rejects.toBeInstanceOf(NetworkError);
    expect((await readStoredResume())?.deviceToken).toBe('token-1');
    expect(loadResumeMeta()).toEqual({ deviceId: 'dev-1', expiresAt: 1_000_000 });
  });

  it('keeps the token when the server is busy', async () => {
    await storeResume({ deviceId: 'dev-1', deviceToken: 'token-1', expiresAt: 1 });
    const original = server.handler;
    server.handler = (url, init) =>
      url.endsWith('/resume') ? new Response('{}', { status: 503 }) : original(url, init);
    expect(await resumeSession()).toEqual({ kind: 'unavailable' });
    expect((await readStoredResume())?.deviceToken).toBe('token-1');
  });

  it('releases the token only after the app lock is open', async () => {
    await storeResume({ deviceId: 'dev-1', deviceToken: 'token-1', expiresAt: 1 });
    const unlock = jest.fn(() => Promise.resolve(false));
    useAppLock.setState({ enabled: true, locked: true, unlock });
    expect(await resumeSession()).toEqual({ kind: 'locked' });
    expect(server.state.resumes).toBe(0);
    unlock.mockResolvedValueOnce(true);
    const result = await resumeSession();
    expect(result.kind).toBe('resumed');
    expect(server.state.resumes).toBe(1);
  });
});

describe('storing the token', () => {
  it('rotates without a moment in which no valid token exists', async () => {
    await storeResume({ deviceId: 'dev-1', deviceToken: 'old', expiresAt: 1 });
    const real = SecureStore.setItemAsync;
    const spy = jest.spyOn(SecureStore, 'setItemAsync').mockImplementation((key, value, options) => {
      // the app stops after the new token was written next to the old one but before it became the current one
      if (key === 'astral.resume.token') return Promise.reject(new Error('app stopped'));
      return real(key, value, options);
    });
    await expect(storeResume({ deviceId: 'dev-1', deviceToken: 'new', expiresAt: 2 })).rejects.toThrow('app stopped');
    spy.mockRestore();
    // the next start finds the newer token and finishes the move
    expect(await readStoredResume()).toEqual({ deviceId: 'dev-1', deviceToken: 'new', expiresAt: 2 });
    expect(await SecureStore.getItemAsync('astral.resume.pending')).toBeNull();
    expect((await readStoredResume())?.deviceToken).toBe('new');
    expect(loadResumeMeta()).toEqual({ deviceId: 'dev-1', expiresAt: 2 });
  });

  it('keeps the token itself out of the key-value store, which also holds the cache', async () => {
    await storeResume({ deviceId: 'dev-1', deviceToken: 'very-secret-token', expiresAt: 5 });
    expect(kv.get(KV_KEYS.resumeMeta)).not.toContain('very-secret-token');
    expect(JSON.stringify(kv.getJson(KV_KEYS.resumeMeta, null))).toBe('{"deviceId":"dev-1","expiresAt":5}');
  });
});

describe('turning it on and off', () => {
  it('registers the phone without a push token, asks for the device token and stores it', async () => {
    server.sessionStart();
    cookieJar.load('wm_sid=old');
    setCsrfToken('csrf-old');
    const result = await enableStaySignedIn();
    expect(result).toEqual({ kind: 'enabled', expiresAt: 1_000_000 });
    expect(mockRegister).toHaveBeenCalledWith({ askPermission: false });
    expect(await readStoredResume()).toEqual({ deviceId: 'dev-1', deviceToken: 'token-1', expiresAt: 1_000_000 });
  });

  it('says so plainly when the server has no phone registry, is full, or cannot be reached', async () => {
    mockRegister.mockResolvedValueOnce({ state: 'no-registry' });
    expect(await enableStaySignedIn()).toEqual({ kind: 'unsupported' });
    mockRegister.mockResolvedValueOnce({ state: 'limit' });
    expect(await enableStaySignedIn()).toEqual({ kind: 'limit' });
    mockRegister.mockResolvedValueOnce({ state: 'offline' });
    expect(await enableStaySignedIn()).toEqual({ kind: 'offline' });
    expect(await readStoredResume()).toBeNull();
  });

  it('forgetting removes the phone on the server and the token on the phone', async () => {
    await storeResume({ deviceId: 'dev-1', deviceToken: 'token-1', expiresAt: 1 });
    await forgetThisPhone();
    expect(mockUnregister).toHaveBeenCalled();
    expect(await readStoredResume()).toBeNull();
    expect(loadResumeMeta()).toBeNull();
  });
});
