/**
 * HTTP client for the Astral Mail server. Native requests carry no Sec-Fetch headers, so the server wants the CSRF token
 * on every request, reads included (server/app.ts authorize()), and the session cookie. Both are added here. Requests
 * go out with credentials omitted and an explicit Cookie header, so the app, not the OS cookie jar, decides what is
 * sent and can forget it on sign-out.
 */
import { CookieJar } from './cookies';
import { ApiError, NetworkError, SessionEndedError, TimeoutError } from './errors';
import { sogoPath, type PathSegments, type Query } from './sogo-url';

const SESSION_ERRORS = new Set(['session_expired', 'unauthenticated']);
export const DEFAULT_TIMEOUT_MS = 30_000;

export type ResumeOutcome = 'resumed' | 'offline' | 'ended';

/** A 401 that means the session is gone. Never leaves this file: raw() turns it into a resume or SessionEndedError. */
class SessionLostError extends Error {}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Sent as a JSON body. */
  json?: unknown;
  /** Sent as is (FormData and the like). */
  body?: FormData | string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** A 401 with a session error ends the session unless this is set (sign-in answers 401 for a wrong password). */
  keepSessionOn401?: boolean;
  /** Send neither the session cookie nor the CSRF token (resuming a session has neither yet). */
  anonymous?: boolean;
  /** Set by the client on the one replay after a session was resumed. */
  replayed?: boolean;
}

export interface ApiClientDeps {
  baseUrl: string;
  cookies: CookieJar;
  /** The CSRF token of the current session, or '' before sign-in. */
  csrfToken: () => string;
  /** Called when the server no longer accepts the session. */
  onSessionEnded: () => void;
  /**
   * Called once (shared by every request that fails together) when the server refuses the session, to try to get a new one.
   * 'resumed': replay the request. 'offline': nothing answered, keep the session state. 'ended': the session is over.
   */
  resumeSession?: () => Promise<ResumeOutcome>;
  /** Changes every time a new session starts, so a request that failed with the old one is replayed without resuming again. */
  authEpoch?: () => number;
  /** Called after the cookie jar changed, so it can be saved. */
  onCookiesChanged?: () => void;
  /** Called with false when nothing answered (no connection, a timeout) and true when the server did. */
  onNetworkResult?: (reached: boolean) => void;
  fetchImpl?: typeof fetch;
}

interface ErrorBody {
  error?: unknown;
  code?: unknown;
  message?: unknown;
  requestId?: unknown;
}

async function readErrorBody(response: Response): Promise<ErrorBody | null> {
  try {
    return (await response.json()) as ErrorBody | null;
  } catch {
    // not JSON: a generic error follows
    return null;
  }
}

type SogoOptions = Omit<RequestOptions, 'method' | 'json'> & { query?: Query; owner?: string };

export class ApiClient {
  readonly baseUrl: string;
  private readonly deps: ApiClientDeps;

  constructor(deps: ApiClientDeps) {
    this.deps = deps;
    this.baseUrl = deps.baseUrl;
  }

  /** Absolute URL for a path on the server. */
  url(path: string): string {
    return `${this.baseUrl}${path}`;
  }

  /** Headers that authenticate a request made outside this client (a native download, a WebView, an upload). */
  authHeaders(): Record<string, string> {
    const headers: Record<string, string> = { 'X-CSRF-Token': this.deps.csrfToken() };
    const cookie = this.deps.cookies.header();
    if (cookie !== '') headers.Cookie = cookie;
    return headers;
  }

  /** Reads Set-Cookie from a response made outside this client (an upload). */
  noteResponseHeaders(setCookie: string | null): void {
    if (this.deps.cookies.apply(setCookie)) this.deps.onCookiesChanged?.();
  }

  /** The raw response of a successful request. Errors are thrown as typed errors. */
  async raw(path: string, options: RequestOptions = {}): Promise<Response> {
    const epoch = this.deps.authEpoch?.() ?? 0;
    try {
      return await this.send(path, options);
    } catch (error) {
      if (!(error instanceof SessionLostError)) throw error;
      if (options.replayed !== true && this.deps.resumeSession) {
        // Another request may already have started a new session while this one was on its way.
        const outcome = (this.deps.authEpoch?.() ?? 0) === epoch ? await this.deps.resumeSession() : 'resumed';
        if (outcome === 'resumed') return this.raw(path, { ...options, replayed: true });
        if (outcome === 'offline') throw new NetworkError();
      }
      this.deps.onSessionEnded();
      throw new SessionEndedError();
    }
  }

  private async send(path: string, options: RequestOptions): Promise<Response> {
    const { method = 'GET', json, body, headers = {}, signal, timeoutMs = DEFAULT_TIMEOUT_MS } = options;
    const init: RequestInit = {
      method,
      credentials: 'omit',
      headers: {
        Accept: 'application/json, */*',
        ...(options.anonymous === true ? {} : this.authHeaders()),
        ...headers,
      },
    };
    if (json !== undefined) {
      init.body = JSON.stringify(json);
      (init.headers as Record<string, string>)['Content-Type'] = 'application/json';
    } else if (body !== undefined) {
      init.body = body;
    }

    const controller = new AbortController();
    const state = { timedOut: false };
    const timer = setTimeout(() => {
      state.timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onAbort = (): void => {
      controller.abort();
    };
    signal?.addEventListener('abort', onAbort);
    init.signal = controller.signal;

    let response: Response;
    try {
      response = await (this.deps.fetchImpl ?? fetch)(this.url(path), init);
    } catch (error) {
      if (signal?.aborted && !state.timedOut) throw error;
      this.deps.onNetworkResult?.(false);
      throw state.timedOut ? new TimeoutError() : new NetworkError();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }

    this.deps.onNetworkResult?.(true);
    this.noteResponseHeaders(response.headers.get('set-cookie'));
    if (!response.ok) throw await this.failure(response, options.keepSessionOn401 === true);
    return response;
  }

  /** JSON answer; an empty body gives null. */
  async request<T = unknown>(path: string, options: RequestOptions = {}): Promise<T> {
    const text = await (await this.raw(path, options)).text();
    return (text === '' ? null : JSON.parse(text)) as T;
  }

  async text(path: string, options: RequestOptions = {}): Promise<string> {
    return (await this.raw(path, options)).text();
  }

  async blob(path: string, options: RequestOptions = {}): Promise<Blob> {
    return (await this.raw(path, options)).blob();
  }

  private async failure(response: Response, keepSession: boolean): Promise<Error> {
    const parsed = await readErrorBody(response);
    const code =
      typeof parsed?.error === 'string'
        ? parsed.error
        : typeof parsed?.code === 'string'
          ? parsed.code
          : 'request_failed';
    if (response.status === 401 && SESSION_ERRORS.has(code) && !keepSession) return new SessionLostError();
    const message = typeof parsed?.message === 'string' ? parsed.message : `Request failed (${response.status}).`;
    return new ApiError(
      response.status,
      code,
      message,
      typeof parsed?.requestId === 'string' ? parsed.requestId : undefined,
      parsed,
    );
  }

  /** The SOGo proxy: paths below /api/sogo/me/. */
  readonly sogo = {
    url: (path: PathSegments, query?: Query, owner?: string): string => sogoPath(path, query, owner),
    get: <T = unknown>(path: PathSegments, query?: Query, options: SogoOptions = {}): Promise<T> =>
      this.request<T>(sogoPath(path, query ?? options.query, options.owner), options),
    text: (path: PathSegments, query?: Query, options: SogoOptions = {}): Promise<string> =>
      this.text(sogoPath(path, query ?? options.query, options.owner), options),
    post: <T = unknown>(path: PathSegments, json?: unknown, options: SogoOptions = {}): Promise<T> =>
      this.request<T>(sogoPath(path, options.query, options.owner), { ...options, method: 'POST', json }),
    put: <T = unknown>(path: PathSegments, json?: unknown, options: SogoOptions = {}): Promise<T> =>
      this.request<T>(sogoPath(path, options.query, options.owner), { ...options, method: 'PUT', json }),
    delete: <T = unknown>(path: PathSegments, options: SogoOptions = {}): Promise<T> =>
      this.request<T>(sogoPath(path, options.query, options.owner), { ...options, method: 'DELETE' }),
  };
}
