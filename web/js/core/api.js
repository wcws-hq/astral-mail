/**
 * HTTP client for this app's backend. SOGo calls go through /api/sogo/<user>/..., where the
 * server swaps "me" for the signed-in user and attaches the user's mailcow session. Everything SOGo's own
 * web UI can do is reachable through the same endpoints.
 */
import { OFFLINE_MESSAGE, isOffline, noteNetworkResult } from './connectivity.js';
import { readThrough, slotFor, warmThrough } from './offline-reads.js';
import { csrfToken, redirectToLogin } from './session.js';

const SOGO_PREFIX = '/api/sogo';
const SELF = 'me';
const SESSION_ERRORS = new Set(['session_expired', 'unauthenticated']);

export class ApiError extends Error {
  constructor(status, code, message, requestId, body = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    /** Parsed JSON error body, or null. SOGo can answer with structured details (for example event conflicts). */
    this.body = body;
  }
}

async function failure(response) {
  let body = null;
  try {
    body = await response.json();
  } catch {
    // not JSON: fall through to a generic error
  }
  const code = body?.error ?? 'request_failed';
  if (response.status === 401 && SESSION_ERRORS.has(code)) redirectToLogin();
  const message = typeof body?.message === 'string' ? body.message : `Request failed (${response.status})`;
  return new ApiError(response.status, code, message, body?.requestId, body);
}

/**
 * Low-level request. `expect` is 'json' (default; empty bodies give null), 'text', 'blob' or 'response'.
 * A few read-only mail requests are also saved for offline reading, when the person turned that on (core/offline-reads.js).
 * `onSaved(answer)` is called with a saved folder-list snapshot when "Open mail faster" is on and it arrives before the real answer.
 * While offline, requests that would change something fail at once.
 * @param {string} url
 * @param {{method?: string, json?: unknown, body?: BodyInit, headers?: Record<string,string>, signal?: AbortSignal, expect?: string, onSaved?: (answer: any) => void, warm?: boolean}} [options]
 */
export function request(url, options = {}) {
  const { method = 'GET', json, expect = 'json' } = options;
  const slot = expect === 'json' ? slotFor(url, method, json) : null;
  if (slot && options.warm === true) return warmThrough(slot, () => send(url, options));
  if (slot) return readThrough(slot, () => send(url, options), { onSaved: options.onSaved });
  if (isOffline() && method !== 'GET' && method !== 'HEAD') return Promise.reject(new ApiError(0, 'offline', OFFLINE_MESSAGE));
  return send(url, options);
}

async function send(url, options) {
  const { method = 'GET', json, body, headers = {}, signal, expect = 'json' } = options;
  const init = { method, credentials: 'same-origin', headers: { ...headers }, signal };
  // Sent with reads as well: a change needs it, and for a browser that does not label its requests (no Sec-Fetch
  // headers) it is what tells the server that a read comes from this page and not from a link someone followed.
  init.headers['X-CSRF-Token'] = csrfToken();
  if (json !== undefined) {
    init.body = JSON.stringify(json);
    init.headers['Content-Type'] = 'application/json';
  } else if (body !== undefined) {
    init.body = body;
  }
  let response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    // fetch only fails like this when nothing answered at all: no connection, or the server is down.
    if (!(error instanceof TypeError)) throw error;
    noteNetworkResult(false);
    throw new ApiError(0, 'offline', OFFLINE_MESSAGE);
  }
  noteNetworkResult(true);
  if (!response.ok) throw await failure(response);
  if (expect === 'response') return response;
  if (expect === 'blob') return response.blob();
  const text = await response.text();
  if (expect === 'text') return text;
  return text === '' ? null : JSON.parse(text);
}

function encodePath(path) {
  return Array.isArray(path) ? path.map((segment) => encodeURIComponent(String(segment))).join('/') : path;
}

function queryString(query) {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null) params.set(key, String(value));
  }
  const text = params.toString();
  return text === '' ? '' : `?${text}`;
}

/**
 * URL for a SOGo resource, usable in fetch() or as <img src>/<a href> (the browser sends the session cookie).
 * `path` is either an array of raw segments (each gets encoded) or an already-encoded string.
 * Pass `owner` (a SOGo uid) to address another user's shared folder; default is the signed-in user.
 */
export function sogoUrl(path, query, owner = SELF) {
  return `${SOGO_PREFIX}/${encodeURIComponent(owner)}/${encodePath(path)}${queryString(query)}`;
}

export const sogo = {
  url: sogoUrl,
  get: (path, query, options = {}) => request(sogoUrl(path, query, options.owner), options),
  post: (path, json, options = {}) => request(sogoUrl(path, options.query, options.owner), { ...options, method: 'POST', json }),
  put: (path, json, options = {}) => request(sogoUrl(path, options.query, options.owner), { ...options, method: 'PUT', json }),
  delete: (path, options = {}) => request(sogoUrl(path, options.query, options.owner), { ...options, method: 'DELETE' }),
  /** Multipart upload (attachments, imports). The browser sets the boundary. */
  upload: (path, formData, options = {}) =>
    request(sogoUrl(path, options.query, options.owner), { ...options, method: 'POST', body: formData }),
};
