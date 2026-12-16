/**
 * Whether this page can reach the webmail server right now. It is offline when the browser says so, or after a request
 * failed without any answer from the server (no connection, server down), until something works again. The Offline
 * banner, the read-only mode and the saved-mail fallback (core/offline-reads.js) all follow this one state.
 */

const PROBE_URL = '/healthz';
const PROBE_MS = 5_000;

let networkFailed = false;
let started = false;
let probeTimer = 0;
const listeners = new Set();

export const OFFLINE_MESSAGE = 'You are offline. This needs a connection.';

export function isOffline() {
  return globalThis.navigator?.onLine === false || networkFailed;
}

function emit() {
  for (const listener of listeners) listener(isOffline());
}

/** Reports how a request to the server went: `reached` is false only when no answer came at all. */
export function noteNetworkResult(reached) {
  const before = isOffline();
  networkFailed = !reached;
  if (before !== isOffline()) emit();
  if (networkFailed) scheduleProbe();
}

/** Calls `listener(offline)` whenever the state changes. Returns a function that stops it. */
export function onConnectivityChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function scheduleProbe() {
  if (probeTimer || !started) return;
  probeTimer = window.setTimeout(async () => {
    probeTimer = 0;
    try {
      await fetch(PROBE_URL, { cache: 'no-store', credentials: 'omit' });
      noteNetworkResult(true);
    } catch {
      noteNetworkResult(false);
    }
  }, PROBE_MS);
}

/** Starts following the browser's online and offline events. Safe to call more than once. */
export function startConnectivity() {
  if (started) return;
  started = true;
  window.addEventListener('offline', emit);
  window.addEventListener('online', () => {
    networkFailed = false;
    emit();
  });
  if (isOffline()) scheduleProbe();
}
