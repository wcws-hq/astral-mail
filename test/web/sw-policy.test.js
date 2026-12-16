import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CACHE_PREFIX, MAX_WARM_URLS, NETWORK_TIMEOUT_MS, buildOf, cacheNameFor, classifyRequest, isCacheableResponse, precacheUrls, staleCaches, warmableUrls } from '../../web/js/core/sw-policy.js';

const ORIGIN = 'https://mail.example.test';
/** Where a build's own files live: /b/<build id>/ (server/app.ts). */
const BUILD = '0123456789abcdef';
const B = `/b/${BUILD}`;
const classify = (path, extra = {}) => classifyRequest({ method: 'GET', url: `${ORIGIN}${path}`, origin: ORIGIN, ...extra });

describe('classifyRequest', () => {
  it('never touches anything under /api/, however the request is made', () => {
    const paths = [
      '/api',
      '/api/',
      '/api/sogo/me/Mail/0/folderINBOX/12/view',
      '/api/auth/session',
      '/api/auth/login',
      '/api/security/sessions',
      '/api/scheduled',
      '/api/passkeys',
      '/api/app-version',
      '/api/x.js',
      '/api/../js/app.js',
      '/api/sogo/me/Mail/0/folderINBOX/12/1/photo.png',
      '/api/icons/icon-192.png',
      '/api/js/app.js',
    ];
    for (const path of paths) {
      for (const mode of ['navigate', 'cors', 'no-cors', 'same-origin']) {
        const kind = classify(path, { mode });
        // "/api/../js/app.js" is normalised by the URL parser to /js/app.js, which is a different (cacheable) path.
        if (new URL(`${ORIGIN}${path}`).pathname.startsWith('/api')) assert.equal(kind, 'bypass', `${mode} ${path}`);
      }
    }
  });

  it('leaves everything that is not a plain GET to the browser', () => {
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']) {
      assert.equal(classifyRequest({ method, url: `${ORIGIN}${B}/js/app.js`, origin: ORIGIN }), 'bypass', method);
    }
    assert.equal(classify('/audio/tone-1.mp3', { hasRange: true }), 'bypass', 'partial content is never kept');
  });

  it('leaves other sites alone, even for paths that look like ours', () => {
    assert.equal(classifyRequest({ method: 'GET', url: `https://evil.example${B}/js/app.js`, origin: ORIGIN }), 'bypass');
    assert.equal(classifyRequest({ method: 'GET', url: `http://mail.example.test${B}/js/app.js`, origin: ORIGIN }), 'bypass');
    assert.equal(classifyRequest({ method: 'GET', url: 'not a url', origin: ORIGIN }), 'bypass');
  });

  it('leaves the worker, the sign-in page and unknown paths alone', () => {
    for (const path of [`${B}/sw.js`, '/sw.js', '/login', '/login.html', '/login/x', '/healthz', '/readyz', '/robots.txt', '/some/other/thing', `${B}/Js/app.js`, `${B}//js/app.js`, `${B}/img/favicon.svg`, `${B}/`, B]) {
      assert.equal(classify(path), 'bypass', path);
      assert.equal(classify(path, { mode: 'navigate' }), 'bypass', `navigate ${path}`);
    }
  });

  it('does not take scripts, styles or vendored files outside a build prefix for the app\'s own', () => {
    for (const path of ['/js/app.js', '/css/theme.css', '/vendor/dompurify/purify.es.mjs', '/index.html', '/b/js/app.js', '/b/../js/app.js', '/b/bad%20id/js/app.js', `/x${B}/js/app.js`]) {
      assert.equal(classify(path), 'bypass', path);
    }
  });

  it('answers page loads from the network first, with the saved page as the fallback', () => {
    assert.equal(classify('/', { mode: 'navigate' }), 'shell');
    assert.equal(classify('/index.html', { mode: 'navigate' }), 'bypass', 'that address only redirects to the page');
    assert.equal(classify(`${B}/js/app.js`, { mode: 'navigate' }), 'bypass', 'only the app page itself is a shell');
  });

  it('treats a build\'s scripts and styles, and the manifest, as code, fetched from the network first', () => {
    for (const path of [`${B}/js/app.js`, `${B}/js/core/api.js`, `${B}/js/views/mail/index.js`, `${B}/css/theme.css`, '/manifest.webmanifest']) {
      assert.equal(classify(path), 'code', path);
    }
    assert.equal(classify(`${B}/js/app.js?x=1`), 'code');
    assert.equal(classify('/b/another-build_1/js/app.js'), 'code', 'whichever build the address names');
  });

  it('treats fonts, images, icons and sounds as static, kept and refreshed in the background', () => {
    for (const path of ['/img/favicon.svg', '/icons/icon-192.png', '/audio/tone-1.mp3', `${B}/vendor/fonts/inter/inter-latin-wght-normal.woff2`, `${B}/vendor/dompurify/purify.es.mjs`]) {
      assert.equal(classify(path), 'static', path);
    }
  });
});

describe('buildOf', () => {
  it('reads the build id from the address of one of a build\'s files, and nothing from any other address', () => {
    assert.equal(buildOf(`${B}/sw.js`), BUILD);
    assert.equal(buildOf(`${B}/js/core/pwa.js`), BUILD);
    for (const path of ['/sw.js', '/js/core/pwa.js', '/b/', '/b//sw.js', B, '/b/../../etc/passwd', `/b/${'a'.repeat(65)}/sw.js`, '/b/bad id/sw.js', '', undefined]) {
      assert.equal(buildOf(path), '', String(path));
    }
  });
});

describe('isCacheableResponse', () => {
  it('keeps only complete, successful, same-origin answers that may be stored', () => {
    assert.equal(isCacheableResponse({ status: 200, type: 'basic', cacheControl: 'no-cache' }), true);
    assert.equal(isCacheableResponse({ status: 200, type: 'basic', cacheControl: 'public, max-age=31536000, immutable' }), true);
    assert.equal(isCacheableResponse({ status: 200, type: 'basic' }), true);
    for (const status of [201, 204, 206, 301, 304, 400, 401, 403, 404, 500, 502]) {
      assert.equal(isCacheableResponse({ status, type: 'basic' }), false, String(status));
    }
    assert.equal(isCacheableResponse({ status: 200, type: 'opaque' }), false);
    assert.equal(isCacheableResponse({ status: 200, type: 'error' }), false);
    assert.equal(isCacheableResponse({ status: 200, type: 'basic', cacheControl: 'no-store' }), false);
    assert.equal(isCacheableResponse({ status: 200, type: 'basic', cacheControl: 'private, no-store' }), false);
    assert.equal(isCacheableResponse({ status: 200, type: 'basic', cacheControl: 'private' }), false);
  });
});

describe('cache names', () => {
  it('names the cache after the deployment and falls back to dev for anything odd', () => {
    assert.equal(cacheNameFor('0123456789abcdef'), `${CACHE_PREFIX}0123456789abcdef`);
    assert.equal(cacheNameFor(null), `${CACHE_PREFIX}dev`);
    assert.equal(cacheNameFor(''), `${CACHE_PREFIX}dev`);
    assert.equal(cacheNameFor('../../etc'), `${CACHE_PREFIX}dev`);
    assert.equal(cacheNameFor('a'.repeat(100)), `${CACHE_PREFIX}dev`);
  });

  it('deletes only this worker\'s caches of other deployments', () => {
    const current = cacheNameFor('new');
    const names = [cacheNameFor('old'), current, cacheNameFor('older'), 'something-else', 'workbox-precache'];
    assert.deepEqual(staleCaches(names, current), [cacheNameFor('old'), cacheNameFor('older')]);
  });
});

describe('what is saved up front and on request', () => {
  it('gives a slow network a few seconds, not forever', () => {
    assert.ok(NETWORK_TIMEOUT_MS >= 1_000 && NETWORK_TIMEOUT_MS <= 10_000);
  });

  it('precaches only app files, the code among them from the build\'s own prefix', () => {
    const urls = precacheUrls(BUILD);
    for (const url of urls) assert.notEqual(classify(url, { mode: url === '/' ? 'navigate' : 'cors' }), 'bypass', url);
    assert.ok(urls.every((url) => !url.startsWith('/api')));
    assert.ok(urls.includes(`${B}/js/app.js`) && urls.includes(`${B}/css/theme.css`));
    assert.ok(urls.every((url) => !/^\/(?:js|css)\//.test(url)), 'no script or style outside the prefix');
  });

  it('warms only addresses of the kinds it would serve, from this origin', () => {
    const urls = [
      `${ORIGIN}${B}/js/app.js`,
      `${ORIGIN}${B}/css/theme.css?v=1`,
      `${ORIGIN}/api/sogo/me/Mail/0/view`,
      `${ORIGIN}/api/auth/session`,
      `${ORIGIN}/img/favicon.svg`,
      `https://evil.example${B}/js/x.js`,
      `${ORIGIN}/login`,
      `${ORIGIN}${B}/sw.js`,
      `${ORIGIN}/js/app.js`,
      42,
      null,
      'nonsense',
    ];
    assert.deepEqual(warmableUrls(urls, ORIGIN), [`${B}/js/app.js`, `${B}/css/theme.css?v=1`, '/img/favicon.svg']);
  });

  it('caps how much one request may ask for', () => {
    const urls = Array.from({ length: MAX_WARM_URLS * 3 }, (_unused, index) => `${ORIGIN}${B}/js/m${index}.js`);
    assert.equal(warmableUrls(urls, ORIGIN).length, MAX_WARM_URLS);
  });
});
