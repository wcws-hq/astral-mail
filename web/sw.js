/**
 * Astral Mail service worker (a module worker, registered by core/pwa.js as /b/<build id>/sw.js for the whole site).
 *
 * It keeps the app shell (page, scripts, styles, fonts, icons, sounds) so the app can start without a network, and
 * nothing else. It never sees mail: anything under /api/ is left to the browser (see core/sw-policy.js, which also holds
 * the caching rules and is covered by tests). Saved mail for offline reading is a separate, opt-in, encrypted store
 * in the page (core/offline-cache.js).
 *
 * Each deployment gets its own cache, named after the build id in the worker's address, and a build's scripts and
 * styles have addresses of their own (/b/<build id>/...), so the saved copy of one deployment never answers for another.
 * Code is fetched from the network first; the saved copy is only the fallback.
 *
 * Adding Web Push later: write `onPush` (and `onNotificationClick`) below and add them to HANDLERS. That is the only place
 * that registers events.
 */
import { NETWORK_TIMEOUT_MS, buildOf, cacheNameFor, classifyRequest, isCacheableResponse, precacheUrls, staleCaches, warmableUrls } from './js/core/sw-policy.js';

const BUILD = buildOf(new URL(self.location.href).pathname);
const CACHE = cacheNameFor(BUILD);

const cacheable = (response) => isCacheableResponse({ status: response.status, type: response.type, cacheControl: response.headers.get('cache-control') ?? '' });

async function keep(cache, key, response) {
  if (cacheable(response)) await cache.put(key, response.clone());
  return response;
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('timeout'));
    }, ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Network first. With a saved copy at hand a slow network is given a few seconds, then the saved copy answers. */
async function networkFirst(request, key) {
  const cache = await caches.open(CACHE);
  const saved = await cache.match(key);
  try {
    const response = await (saved ? withTimeout(fetch(request), NETWORK_TIMEOUT_MS) : fetch(request));
    return await keep(cache, key, response);
  } catch (error) {
    if (saved) return saved;
    throw error;
  }
}

/** The saved copy at once, and a fresh one fetched for next time. */
async function staleWhileRevalidate(request) {
  const cache = await caches.open(CACHE);
  const saved = await cache.match(request);
  const fresh = fetch(request).then((response) => keep(cache, request, response));
  if (saved) {
    fresh.catch(() => undefined);
    return saved;
  }
  return fresh;
}

function onInstall(event) {
  // The first worker takes over at once. A later one waits until the person chooses to reload (see core/pwa.js).
  if (!self.registration.active) void self.skipWaiting();
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(precacheUrls(BUILD).map((url) => new Request(url, { cache: 'reload' })))));
}

function onActivate(event) {
  event.waitUntil(
    (async () => {
      for (const name of staleCaches(await caches.keys(), CACHE)) await caches.delete(name);
      await self.clients.claim();
    })(),
  );
}

function onFetch(event) {
  const { request } = event;
  const kind = classifyRequest({ method: request.method, url: request.url, mode: request.mode, origin: self.location.origin, hasRange: request.headers.has('range') });
  if (kind === 'bypass') return;
  if (kind === 'static') event.respondWith(staleWhileRevalidate(request));
  else event.respondWith(networkFirst(request, kind === 'shell' ? '/' : request));
}

/** Pages send what they loaded; the worker saves what it does not have yet, so the app starts offline from the first visit. */
async function warm(urls) {
  const cache = await caches.open(CACHE);
  for (const url of warmableUrls(urls, self.location.origin)) {
    if (await cache.match(url)) continue;
    try {
      await keep(cache, url, await fetch(url));
    } catch {
      // not reachable now: it is saved when it is next used
    }
  }
}

function onMessage(event) {
  const message = event.data;
  if (message?.type === 'skip-waiting') void self.skipWaiting();
  else if (message?.type === 'warm' && Array.isArray(message.urls)) event.waitUntil(warm(message.urls));
}

const HANDLERS = { install: onInstall, activate: onActivate, fetch: onFetch, message: onMessage };
for (const [type, handler] of Object.entries(HANDLERS)) self.addEventListener(type, handler);
