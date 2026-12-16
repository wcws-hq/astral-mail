/**
 * Installable app and offline behaviour of the page: registers the service worker (/b/<build id>/sw.js, for the whole
 * site), offers a reload when a newer deployment is live, remembers the browser's install prompt for the Offline settings
 * card, shows the Offline banner and keeps composing out of reach while there is no connection.
 *
 * Mail data is not handled here. The service worker keeps only the app's own files; saved mail is core/offline-reads.js.
 */
import { isOffline, onConnectivityChange, startConnectivity } from './connectivity.js';
import { offlineEnabled } from './offline-reads.js';
import { parseHash } from './router.js';
import { getSession } from './session.js';
import { buildOf } from './sw-policy.js';
import { toast } from './ui.js';

const VERSION_URL = '/api/app-version';
const VERSION_CHECK_MS = 15 * 60_000;
const HOME_ROUTE = '#/mail/INBOX';
/** The deployment this page runs: the build id in this file's own address (/b/<build id>/js/core/pwa.js). */
const RUNNING_BUILD = buildOf(new URL(import.meta.url).pathname);

let registration = null;
let loadedBuild = '';
let announcedBuild = '';
let installEvent = null;
const installListeners = new Set();

// The browser may offer installation before the page has finished starting, so listen from the moment this file loads.
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installEvent = event;
  for (const listener of installListeners) listener();
});
window.addEventListener('appinstalled', () => {
  installEvent = null;
  for (const listener of installListeners) listener();
});

export const serviceWorkerSupported = () => 'serviceWorker' in navigator && window.isSecureContext;

/** True when the page runs as an installed app rather than in a browser tab. */
export const isInstalled = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

export const canInstall = () => installEvent !== null;

/** Calls `listener` when the browser starts or stops offering installation. Returns a function that stops it. */
export function onInstallChange(listener) {
  installListeners.add(listener);
  return () => installListeners.delete(listener);
}

/** Shows the browser's own install dialog. Resolves to true when the person accepted. */
export async function promptInstall() {
  if (!installEvent) return false;
  const prompt = installEvent;
  installEvent = null;
  await prompt.prompt();
  const { outcome } = await prompt.userChoice;
  for (const listener of installListeners) listener();
  return outcome === 'accepted';
}

// ---------- Updates ----------

function showReloadBar(onReload) {
  if (document.querySelector('.update-bar')) return;
  const bar = document.createElement('div');
  bar.className = 'update-bar';
  bar.setAttribute('role', 'status');
  bar.innerHTML = '<span>A new version of Astral Mail is ready.</span><button type="button" class="btn small primary" data-reload>Reload</button><button type="button" class="btn small ghost" data-later>Later</button>';
  bar.querySelector('[data-reload]').addEventListener('click', () => {
    bar.querySelector('[data-reload]').disabled = true;
    onReload();
  });
  bar.querySelector('[data-later]').addEventListener('click', () => {
    bar.remove();
  });
  document.body.append(bar);
}

/** A new worker has installed and waits: reloading makes it take over, and then the page reloads under it. */
function offerWorker(worker) {
  showReloadBar(() => {
    navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true });
    worker.postMessage({ type: 'skip-waiting' });
  });
}

function trackUpdates(current) {
  const watch = (worker) => {
    worker.addEventListener('statechange', () => {
      if (worker.state === 'installed' && navigator.serviceWorker.controller) offerWorker(worker);
    });
  };
  if (current.waiting && navigator.serviceWorker.controller) offerWorker(current.waiting);
  current.addEventListener('updatefound', () => {
    if (current.installing) watch(current.installing);
  });
}

/** A build's worker has an address of its own, under that build's prefix; the server lets it control the whole site. */
async function register(build) {
  const result = await navigator.serviceWorker.register(`/b/${encodeURIComponent(build)}/sw.js`, { type: 'module', scope: '/' });
  trackUpdates(result);
  return result;
}

/** Asks which deployment is live; when it is not the one this page loaded, starts the update. */
async function checkVersion() {
  if (isOffline() || document.visibilityState !== 'visible') return;
  try {
    const response = await fetch(VERSION_URL, { cache: 'no-store', credentials: 'omit' });
    const { build } = await response.json();
    if (typeof build !== 'string' || build === '' || build === loadedBuild || build === announcedBuild) return;
    announcedBuild = build;
    if (registration) registration = await register(build);
    else showReloadBar(() => window.location.reload());
  } catch {
    // no answer now: the next check will do
  }
}

/**
 * Lets the worker save the files this page loaded without it, so the app starts offline after the very first visit.
 * A file that was still loading when the worker became ready is only known once it has arrived, so the page's loads are
 * followed and every one that started before the worker controlled the page is passed on. Later ones go through the
 * worker, which saves them itself.
 */
async function warmWorker() {
  const urls = [`${window.location.origin}/`];
  let worker = null;
  let handedOver = Infinity;
  const send = () => {
    if (worker && urls.length > 0) worker.postMessage({ type: 'warm', urls: urls.splice(0) });
  };
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) if (entry.startTime < handedOver) urls.push(entry.name);
    send();
  }).observe({ type: 'resource', buffered: true });
  const ready = await navigator.serviceWorker.ready;
  worker = ready.active;
  const controlled = () => {
    handedOver = Math.min(handedOver, performance.now());
  };
  if (navigator.serviceWorker.controller) controlled();
  else navigator.serviceWorker.addEventListener('controllerchange', controlled, { once: true });
  send();
}

// ---------- Offline banner and read-only mode ----------

function mountBanner() {
  const banner = document.createElement('div');
  banner.className = 'offline-banner';
  banner.setAttribute('role', 'status');
  banner.hidden = true;
  document.querySelector('.topbar')?.after(banner);
  let wasOffline = false;
  const paint = (offline) => {
    document.documentElement.toggleAttribute('data-offline', offline);
    banner.hidden = !offline;
    banner.textContent = offline
      ? offlineEnabled()
        ? 'You are offline. You can read the mail saved on this device. Changes and sending need a connection.'
        : 'You are offline. Mail that was not saved on this device cannot be opened, and changes and sending need a connection.'
      : '';
    if (wasOffline && !offline) {
      // A page that started from the saved sign-in answer has no CSRF token: reload to sign in again with the live session.
      if (getSession()?.offline === true) window.location.reload();
      else toast('Back online.');
    }
    wasOffline = offline;
  };
  onConnectivityChange(paint);
  paint(isOffline());
}

/** Compose needs the server (drafts, attachments, sending), so while offline the route is refused with a plain message. */
function guardCompose() {
  let lastHash = parseHash().area === 'compose' ? HOME_ROUTE : window.location.hash;
  if (isOffline() && parseHash().area === 'compose') {
    window.location.replace(HOME_ROUTE);
    toast('Compose needs a connection.', 'error');
  }
  // Registered before the router's own listener, so a refused route never reaches it.
  window.addEventListener('hashchange', (event) => {
    if (isOffline() && parseHash().area === 'compose') {
      event.stopImmediatePropagation();
      toast('Compose needs a connection.', 'error');
      window.location.hash = lastHash;
      return;
    }
    lastHash = window.location.hash;
  });
}

/** Starts everything above. Call once from app.js, before the router starts. */
export function initPwa() {
  // A page that started from the saved sign-in answer has no server to ask; it reloads when the connection is back.
  loadedBuild = getSession()?.offline === true ? '' : RUNNING_BUILD;
  startConnectivity();
  mountBanner();
  guardCompose();
  if (!serviceWorkerSupported() || loadedBuild === '') return;
  void register(loadedBuild)
    .then((result) => {
      registration = result;
      return warmWorker();
    })
    .catch(() => undefined);
  window.setInterval(() => void checkVersion(), VERSION_CHECK_MS);
  document.addEventListener('visibilitychange', () => void checkVersion());
}
