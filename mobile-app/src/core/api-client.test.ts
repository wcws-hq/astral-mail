import { ApiClient } from './api-client';
import { CookieJar } from './cookies';
import { ApiError, NetworkError, SessionEndedError, TimeoutError } from './errors';

interface Call {
  url: string;
  init: RequestInit;
}

function setup(respond: (call: Call) => Response | Promise<Response>, overrides: { csrf?: string } = {}) {
  const calls: Call[] = [];
  const cookies = new CookieJar();
  const ended = jest.fn();
  const network = jest.fn();
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond({ url, init });
  }) as unknown as typeof fetch;
  const client = new ApiClient({
    baseUrl: 'https://mail.example.test',
    cookies,
    csrfToken: () => overrides.csrf ?? 'csrf-token',
    onSessionEnded: ended,
    onNetworkResult: network,
    fetchImpl,
  });
  return { client, calls, cookies, ended, network };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

describe('ApiClient', () => {
  it('sends the CSRF token and the cookie on reads, omits the native cookie jar and never sets Sec-Fetch headers', async () => {
    const { client, calls, cookies } = setup(() => json(200, { ok: true }));
    cookies.load('wm_sid=abc');
    await client.request('/api/auth/session');
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers['X-CSRF-Token']).toBe('csrf-token');
    expect(headers.Cookie).toBe('wm_sid=abc');
    expect(calls[0]?.init.credentials).toBe('omit');
    expect(Object.keys(headers).some((name) => name.toLowerCase().startsWith('sec-fetch'))).toBe(false);
    expect(calls[0]?.url).toBe('https://mail.example.test/api/auth/session');
  });

  it('posts JSON with a content type', async () => {
    const { client, calls } = setup(() => json(200, {}));
    await client.sogo.post(['Mail', 'unseenCount'], { mailboxes: ['0/folderINBOX'] });
    expect(calls[0]?.url).toBe('https://mail.example.test/api/sogo/me/Mail/unseenCount');
    expect(calls[0]?.init.body).toBe('{"mailboxes":["0/folderINBOX"]}');
    expect((calls[0]?.init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
  });

  it('keeps the cookie the server sets and forgets one it clears', async () => {
    const { client, cookies } = setup(({ url }) =>
      url.endsWith('/login')
        ? json(200, {}, { 'set-cookie': 'wm_sid=fresh; Path=/; HttpOnly' })
        : json(200, {}, { 'set-cookie': 'wm_sid=; Max-Age=0' }),
    );
    await client.request('/login');
    expect(cookies.header()).toBe('wm_sid=fresh');
    await client.request('/logout');
    expect(cookies.isEmpty()).toBe(true);
  });

  it('turns a session error into SessionEndedError and tells the app', async () => {
    const { client, ended } = setup(() =>
      json(401, { error: 'session_expired', message: 'Your session has ended. Sign in again.' }),
    );
    await expect(client.request('/api/sogo/me/Mail/mailAccounts')).rejects.toBeInstanceOf(SessionEndedError);
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it('lets a sign-in 401 through as an ApiError without ending the session', async () => {
    const { client, ended } = setup(() =>
      json(401, { error: 'invalid_credentials', message: 'Incorrect email address or password.', requestId: 'r1' }),
    );
    const error = await client
      .request('/api/auth/login', { method: 'POST', json: {}, keepSessionOn401: true })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 401, code: 'invalid_credentials', requestId: 'r1' });
    expect(ended).not.toHaveBeenCalled();
  });

  it('does not end the session for other 4xx errors or invalid JSON bodies', async () => {
    const { client, ended } = setup(() => new Response('<html>bad gateway</html>', { status: 502 }));
    await expect(client.request('/x')).rejects.toMatchObject({ status: 502, code: 'request_failed' });
    expect(ended).not.toHaveBeenCalled();
  });

  it('reports no connection as NetworkError and a stalled request as TimeoutError', async () => {
    const down = setup(() => {
      throw new TypeError('Network request failed');
    });
    await expect(down.client.request('/x')).rejects.toBeInstanceOf(NetworkError);
    expect(down.network).toHaveBeenCalledWith(false);

    jest.useFakeTimers();
    const slow = setup(
      ({ init }) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        }),
    );
    const pending = slow.client.request('/x', { timeoutMs: 1000 }).catch((e: unknown) => e);
    await jest.advanceTimersByTimeAsync(1001);
    expect(await pending).toBeInstanceOf(TimeoutError);
    jest.useRealTimers();
  });

  it('returns null for an empty body and text on request', async () => {
    const empty = setup(() => new Response(null, { status: 204 }));
    expect(await empty.client.request('/x', { method: 'POST' })).toBeNull();
    const text = setup(() => new Response('From: a@b.c', { status: 200 }));
    expect(await text.client.sogo.text(['Mail', '0', 'folderINBOX', 1, 'viewsource'])).toBe('From: a@b.c');
  });
});
