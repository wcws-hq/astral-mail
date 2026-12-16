/** Holds the signed-in user's details and handles sign-in state. Uses plain fetch to avoid a cycle with api.js. */

const SESSION_URL = '/api/auth/session';
const LOGOUT_URL = '/api/auth/logout';
const LOGIN_PAGE = '/login';

let current = null;

/**
 * Fetches the current session. Resolves to null when nobody is signed in. Rejects with `code: 'offline'` only when the
 * request got no answer at all (the one case in which the page may start from a saved copy); any answer from the
 * server, such as 403, 429 or 5xx, rejects with `code: 'session_check_failed'` and the HTTP `status` instead.
 */
export async function loadSession() {
  let response;
  try {
    response = await fetch(SESSION_URL, { credentials: 'same-origin' });
  } catch (cause) {
    throw Object.assign(new Error('The webmail server is not reachable.'), { code: 'offline', cause });
  }
  if (response.status === 401) {
    current = null;
    return null;
  }
  if (!response.ok) throw Object.assign(new Error(`Session check failed (${response.status})`), { code: 'session_check_failed', status: response.status });
  current = await response.json();
  return current;
}

/** @returns {{username: string, displayName: string, csrfToken: string, mailcowUiUrl: string} | null} */
export function getSession() {
  return current;
}

export function csrfToken() {
  return current?.csrfToken ?? '';
}

export function redirectToLogin() {
  current = null;
  window.location.replace(LOGIN_PAGE);
}

const beforeLogout = new Set();

/** Registers work that must finish before sign-out goes to the server, such as erasing data kept in this browser. */
export function onBeforeLogout(hook) {
  beforeLogout.add(hook);
}

/** Starts the page with a saved sign-in answer when the server cannot be reached (offline reading); it carries no CSRF token. */
export function useOfflineSession(saved) {
  current = saved;
}

export async function logout() {
  await Promise.allSettled([...beforeLogout].map((hook) => hook()));
  try {
    await fetch(LOGOUT_URL, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-CSRF-Token': csrfToken() },
    });
  } finally {
    redirectToLogin();
  }
}
