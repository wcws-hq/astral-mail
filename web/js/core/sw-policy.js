/**
 * What the service worker may keep, and how. These are plain functions so that the rules can be tested without a
 * browser (test/web/sw-policy.test.js); sw.js only applies them.
 *
 * The one rule that matters most: nothing under /api/ is ever touched, let alone stored. Mail, sessions and settings come
 * from the network every time. Offline reading of mail is a separate, opt-in, encrypted store (core/offline-cache.js).
 */

export const CACHE_PREFIX = 'astral-shell-';

/**
 * A build's own files (scripts, styles, the worker, the vendored sanitiser and font) are served under /b/<build id>/ and
 * nowhere else (server/app.ts), so a file's address says which deployment it belongs to.
 */
const BUILD_PATH = /^\/b\/([A-Za-z0-9_-]{1,64})(\/.*)$/;

/** The build id in the address of one of a build's files (the worker's own, or a module's), or '' when it has none. */
export function buildOf(pathname) {
  return BUILD_PATH.exec(String(pathname))?.[1] ?? '';
}

/** The smallest set that lets the page start offline. Everything else the page loads is added as it is used (see warmableUrls). */
export function precacheUrls(build) {
  return ['/', `/b/${build}/css/theme.css`, `/b/${build}/js/app.js`, '/img/favicon.svg', '/manifest.webmanifest'];
}

/** With a saved copy at hand, how long a slow network gets before the saved copy is used instead. */
export const NETWORK_TIMEOUT_MS = 4_000;

/** Most addresses one warm-up request may name. */
export const MAX_WARM_URLS = 400;

const CODE_PREFIXES = ['/js/', '/css/'];
const VENDOR_PREFIX = '/vendor/';
const MANIFEST = '/manifest.webmanifest';
const STATIC_PREFIXES = ['/img/', '/icons/', '/audio/'];
const SHELL_PATH = '/';

/** The cache that belongs to one deployment. */
export function cacheNameFor(build) {
  const safe = /^[A-Za-z0-9_-]{1,64}$/.test(String(build ?? '')) ? String(build) : 'dev';
  return `${CACHE_PREFIX}${safe}`;
}

/** Caches this worker made for other deployments, which are deleted when a new one takes over. */
export function staleCaches(names, current) {
  return names.filter((name) => name.startsWith(CACHE_PREFIX) && name !== current);
}

/**
 * How to answer a request:
 *   'bypass'  the worker does not touch it (the browser goes to the network as if no worker existed)
 *   'shell'   the page itself: network first, the saved copy of "/" when the network is gone
 *   'code'    a build's scripts and styles, and the manifest: network first, saved copy as the fallback
 *   'static'  fonts, images, icons, sounds: the saved copy at once, refreshed from the network in the background
 *
 * Scripts and styles only exist under a build's prefix; the same names at the top level are not the app's and are left alone.
 *
 * @param {{method: string, url: string, mode?: string, origin: string, hasRange?: boolean}} request
 */
export function classifyRequest({ method, url, mode = 'cors', origin, hasRange = false }) {
  if (method !== 'GET' || hasRange) return 'bypass';
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return 'bypass';
  }
  if (parsed.origin !== origin) return 'bypass';
  const { pathname } = parsed;
  if (pathname === '/api' || pathname.startsWith('/api/')) return 'bypass';
  if (pathname === '/login' || pathname === '/login.html' || pathname.startsWith('/login/')) return 'bypass';
  if (mode === 'navigate') return pathname === SHELL_PATH ? 'shell' : 'bypass';
  const file = BUILD_PATH.exec(pathname)?.[2];
  if (file !== undefined) {
    if (CODE_PREFIXES.some((prefix) => file.startsWith(prefix))) return 'code';
    // Anything else under the prefix is the worker's own file, which the browser fetches itself.
    return file.startsWith(VENDOR_PREFIX) ? 'static' : 'bypass';
  }
  if (pathname === MANIFEST) return 'code';
  if (STATIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return 'static';
  return 'bypass';
}

/** Only complete, same-origin answers to successful requests are kept, and never one the server said must not be stored. */
export function isCacheableResponse({ status, type, cacheControl = '' }) {
  if (status !== 200 || type === 'opaque' || type === 'error') return false;
  return !/\bno-store\b|\bprivate\b/i.test(cacheControl);
}

/**
 * From the addresses a page says it loaded, the ones worth keeping for offline start: same origin, and of a kind the
 * worker would serve from its saved copies. Anything under /api/ or outside the app is dropped.
 */
export function warmableUrls(urls, origin) {
  const wanted = new Set();
  for (const url of urls.slice(0, MAX_WARM_URLS * 2)) {
    if (typeof url !== 'string') continue;
    const kind = classifyRequest({ method: 'GET', url, origin });
    if (kind !== 'code' && kind !== 'static') continue;
    const parsed = new URL(url);
    wanted.add(parsed.pathname + parsed.search);
    if (wanted.size >= MAX_WARM_URLS) break;
  }
  return [...wanted];
}
