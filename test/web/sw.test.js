import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { before, beforeEach, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { cacheNameFor, precacheUrls } from '../../web/js/core/sw-policy.js';

/**
 * Runs the real web/sw.js against fake worker globals (self, caches, fetch), so the rules are tested where they are
 * applied: nothing under /api/ is answered or stored by the worker, and code is fetched from the network first.
 */
const ORIGIN = 'https://mail.example.test';
/** The worker and the code it serves live under their build's own prefix (server/app.ts). */
const B = '/b/build1';
const CACHE = cacheNameFor('build1');

class FakeCache {
  entries = new Map();
  match = async (key) => this.entries.get(keyOf(key))?.clone();
  put = async (key, response) => {
    this.entries.set(keyOf(key), response);
  };
  addAll = async (requests) => {
    for (const request of requests) this.entries.set(keyOf(request), new Response(`precached ${keyOf(request)}`));
  };
}

function keyOf(key) {
  const url = typeof key === 'string' ? new URL(key, ORIGIN) : new URL(key.url);
  return url.pathname + url.search;
}

const handlers = {};
let stores;
let network;
let fetched;
let skipped;
let claimed;

async function load() {
  const source = (await readFile(path.resolve('web/sw.js'), 'utf8')).replace("'./js/core/sw-policy.js'", JSON.stringify(pathToFileURL(path.resolve('web/js/core/sw-policy.js')).href));
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sw-test-'));
  const file = path.join(dir, 'sw.mjs');
  await writeFile(file, source);
  globalThis.self = {
    location: { href: `${ORIGIN}${B}/sw.js`, origin: ORIGIN },
    registration: { active: null },
    addEventListener: (type, handler) => {
      handlers[type] = handler;
    },
    skipWaiting: async () => {
      skipped += 1;
    },
    clients: {
      claim: async () => {
        claimed += 1;
      },
    },
  };
  globalThis.caches = {
    open: async (name) => {
      if (!stores.has(name)) stores.set(name, new FakeCache());
      return stores.get(name);
    },
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
  };
  // A worker resolves relative addresses against its own location; Node's Request wants them absolute.
  const NodeRequest = globalThis.Request;
  globalThis.Request = class extends NodeRequest {
    constructor(input, init) {
      super(typeof input === 'string' ? new URL(input, ORIGIN).href : input, init);
    }
  };
  globalThis.fetch = async (request) => {
    const url = typeof request === 'string' ? request : request.url;
    fetched.push(new URL(url, ORIGIN).pathname);
    return network(new URL(url, ORIGIN));
  };
  await import(pathToFileURL(file).href);
}

function request(pathAndQuery, { method = 'GET', mode = 'cors', headers = {} } = {}) {
  const url = `${ORIGIN}${pathAndQuery}`;
  return { url, method, mode, headers: new Headers(headers) };
}

/** Delivers a fetch event; resolves to the response the worker gave, or undefined when it left the request to the browser. */
async function dispatch(req) {
  let answer;
  handlers.fetch({
    request: req,
    respondWith: (promise) => {
      answer = promise;
    },
  });
  return answer;
}

const ok = (body, headers = {}) => new Response(body, { status: 200, headers });

describe('service worker', () => {
  before(load);
  beforeEach(() => {
    stores = new Map();
    fetched = [];
    skipped = 0;
    claimed = 0;
    network = (url) => ok(`network ${url.pathname}`, { 'cache-control': 'no-cache' });
    globalThis.self.registration.active = null;
  });

  it('registers one handler per event, all in one place', () => {
    assert.deepEqual(Object.keys(handlers).sort(), ['activate', 'fetch', 'install', 'message']);
  });

  it('does not answer, fetch or store anything under /api/', async () => {
    const paths = ['/api/sogo/me/Mail/0/folderINBOX/12/view', '/api/auth/session', '/api/security/sessions', '/api/app-version', '/api/scheduled', '/api/passkeys'];
    for (const mode of ['navigate', 'cors', 'no-cors']) {
      for (const api of paths) {
        assert.equal(await dispatch(request(api, { mode })), undefined, `${mode} ${api}`);
      }
    }
    for (const method of ['POST', 'PUT', 'DELETE']) assert.equal(await dispatch(request('/api/sogo/me/Mail/0/folderINBOX/batchDelete', { method })), undefined);
    assert.deepEqual(fetched, [], 'the worker made no network request of its own');
    assert.equal(stores.size, 0, 'and opened no cache for them');
  });

  it('does not answer other sites, unsafe methods, partial content or the sign-in page', async () => {
    assert.equal(await dispatch({ url: `https://evil.example${B}/js/app.js`, method: 'GET', mode: 'cors', headers: new Headers() }), undefined);
    assert.equal(await dispatch(request(`${B}/js/app.js`, { method: 'POST' })), undefined);
    assert.equal(await dispatch(request('/audio/tone-1.mp3', { headers: { range: 'bytes=0-' } })), undefined);
    assert.equal(await dispatch(request('/login', { mode: 'navigate' })), undefined);
    assert.equal(await dispatch(request(`${B}/sw.js`)), undefined);
    assert.equal(await dispatch(request('/js/app.js')), undefined, 'a script outside a build prefix is not the app\'s');
    assert.equal(stores.size, 0);
  });

  it('takes code from the network and saves it, then falls back to the saved copy offline', async () => {
    const first = await (await dispatch(request(`${B}/js/app.js`))).text();
    assert.equal(first, `network ${B}/js/app.js`);
    assert.ok(stores.get(CACHE).entries.has(`${B}/js/app.js`));
    network = () => {
      throw new TypeError('Failed to fetch');
    };
    assert.equal(await (await dispatch(request(`${B}/js/app.js`))).text(), `network ${B}/js/app.js`, 'served from the saved copy');
    await assert.rejects(dispatch(request(`${B}/js/never-opened.js`)), TypeError, 'nothing saved, nothing to serve');
  });

  it('prefers a fresh deployment over the saved copy while online', async () => {
    await dispatch(request(`${B}/js/app.js`));
    network = () => ok('newer code', { 'cache-control': 'no-cache' });
    assert.equal(await (await dispatch(request(`${B}/js/app.js`))).text(), 'newer code');
    network = () => {
      throw new TypeError('offline');
    };
    assert.equal(await (await dispatch(request(`${B}/js/app.js`))).text(), 'newer code', 'the saved copy was replaced');
  });

  it('serves the saved page for a navigation to / when offline, under one key', async () => {
    await dispatch(request('/', { mode: 'navigate' }));
    await dispatch(request('/?utm=x', { mode: 'navigate' }));
    assert.deepEqual([...stores.get(CACHE).entries.keys()], ['/']);
    network = () => {
      throw new TypeError('offline');
    };
    assert.equal(await (await dispatch(request('/', { mode: 'navigate' }))).text(), 'network /');
  });

  it('does not save answers that are errors, partial, or marked not to be stored', async () => {
    network = () => new Response('nope', { status: 500 });
    await dispatch(request(`${B}/js/a.js`));
    network = () => new Response('part', { status: 206 });
    await dispatch(request(`${B}/js/b.js`));
    network = () => ok('secret', { 'cache-control': 'no-store' });
    await dispatch(request(`${B}/js/c.js`));
    network = () => ok('private', { 'cache-control': 'private, max-age=60' });
    await dispatch(request(`${B}/js/d.js`));
    assert.equal(stores.get(CACHE).entries.size, 0);
  });

  it('answers static files from the saved copy at once and refreshes it for next time', async () => {
    await dispatch(request('/icons/icon-192.png'));
    network = () => ok('fresh icon');
    assert.equal(await (await dispatch(request('/icons/icon-192.png'))).text(), 'network /icons/icon-192.png', 'the saved copy answers');
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(await (await dispatch(request('/icons/icon-192.png'))).text(), 'fresh icon', 'and the refresh was kept');
  });

  it('precaches the app shell when it installs, and takes over at once only the first time', async () => {
    let waited;
    handlers.install({ waitUntil: (promise) => (waited = promise) });
    await waited;
    const precached = [...stores.get(CACHE).entries.keys()].sort();
    assert.deepEqual(precached, precacheUrls('build1').map((url) => keyOf(url)).sort());
    assert.ok(precached.includes(`${B}/js/app.js`), 'the code of the worker\'s own build');
    assert.equal(skipped, 1, 'the first worker has nothing to wait for');
    globalThis.self.registration.active = {};
    handlers.install({ waitUntil: (promise) => (waited = promise) });
    await waited;
    assert.equal(skipped, 1, 'a later one waits until the person chooses to reload');
  });

  it('deletes the caches of other deployments and claims pages when it activates', async () => {
    await caches.open(cacheNameFor('old'));
    await caches.open('someone-elses-cache');
    await caches.open(CACHE);
    let waited;
    handlers.activate({ waitUntil: (promise) => (waited = promise) });
    await waited;
    assert.deepEqual([...stores.keys()].sort(), ['someone-elses-cache', CACHE].sort());
    assert.equal(claimed, 1);
  });

  it('skips waiting only when the page asks, and warms only app files', async () => {
    handlers.message({ data: { type: 'unknown' }, waitUntil: () => undefined });
    assert.equal(skipped, 0);
    handlers.message({ data: { type: 'skip-waiting' }, waitUntil: () => undefined });
    assert.equal(skipped, 1);
    let waited;
    handlers.message({
      data: { type: 'warm', urls: [`${ORIGIN}${B}/js/core/api.js`, `${ORIGIN}/api/sogo/me/Mail/0/view`, `${ORIGIN}/api/auth/session`, `https://evil.example${B}/js/x.js`] },
      waitUntil: (promise) => (waited = promise),
    });
    await waited;
    assert.deepEqual(fetched, [`${B}/js/core/api.js`]);
    assert.deepEqual([...stores.get(CACHE).entries.keys()], [`${B}/js/core/api.js`]);
  });

  it('survives a warm request when the network is down', async () => {
    network = () => {
      throw new TypeError('offline');
    };
    let waited;
    handlers.message({ data: { type: 'warm', urls: [`${ORIGIN}${B}/js/core/api.js`] }, waitUntil: (promise) => (waited = promise) });
    await waited;
    assert.equal(stores.get(CACHE).entries.size, 0);
  });
});
