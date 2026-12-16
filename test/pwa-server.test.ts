import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../server/app.ts';
import { computeBuildId } from '../server/build-id.ts';
import { SessionStore } from '../server/sessions.ts';
import { SogoClient } from '../server/sogo.ts';
import { LoginThrottle } from '../server/throttle.ts';
import { startUpstream, testConfig, type Upstream } from './helpers.ts';

const WEB_ROOT = path.resolve('web');

interface Manifest {
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  id: string;
  display: string;
  theme_color: string;
  background_color: string;
  icons: { src: string; sizes: string; type: string; purpose: string }[];
}

describe('app shell files served to browsers', () => {
  let app: FastifyInstance;
  let upstream: Upstream;
  before(async () => {
    upstream = await startUpstream();
    const config = testConfig(upstream.url, { COOKIE_SECURE: 'true', NODE_ENV: 'test' });
    app = await buildApp({
      config,
      sessions: new SessionStore({ idleMs: config.sessionIdleMs, maxMs: config.sessionMaxMs }),
      throttle: new LoginThrottle(config.login),
      sogo: new SogoClient(config.mailcowOrigin, config.upstreamTimeoutMs),
      scheduler: undefined,
      passkeys: undefined,
      webRoot: WEB_ROOT,
      vendorRoots: {},
      logger: false,
    });
    await app.ready();
  });
  after(async () => {
    await app.close();
    await upstream.close();
  });

  const csp = async (url: string): Promise<Map<string, string[]>> => {
    const response = await app.inject({ method: 'GET', url });
    const header = String(response.headers['content-security-policy']);
    return new Map(header.split(';').map((part) => {
      const [name = '', ...values] = part.trim().split(/\s+/);
      return [name, values];
    }));
  };

  it('keeps the policy strict and allows only its own worker and manifest', async () => {
    const policy = await csp('/');
    assert.deepEqual(policy.get('worker-src'), ["'self'"]);
    assert.deepEqual(policy.get('manifest-src'), ["'self'"]);
    assert.deepEqual(policy.get('script-src'), ["'self'"]);
    assert.deepEqual(policy.get('default-src'), ["'self'"]);
    assert.deepEqual(policy.get('connect-src'), ["'self'"]);
    assert.deepEqual(policy.get('object-src'), ["'none'"]);
    for (const [name, values] of policy) {
      if (name === 'style-src' || name === 'img-src') continue;
      assert.ok(!values.includes('*') && !values.includes("'unsafe-inline'") && !values.includes("'unsafe-eval'"), name);
    }
    const worker = await csp(`/b/${await computeBuildId(WEB_ROOT)}/sw.js`);
    assert.deepEqual(worker.get('worker-src'), ["'self'"], 'the worker file carries the same policy');
  });

  it('serves the worker as JavaScript under its build\'s prefix, allowed to control the whole site', async () => {
    const response = await app.inject({ method: 'GET', url: `/b/${await computeBuildId(WEB_ROOT)}/sw.js` });
    assert.equal(response.statusCode, 200);
    assert.match(String(response.headers['content-type']), /^(?:text|application)\/javascript/);
    assert.equal(response.headers['service-worker-allowed'], '/');
    assert.ok(response.body.includes("self.addEventListener(type, handler)"));
    assert.match(response.body, /from '\.\/js\/core\/sw-policy\.js'/, 'its import stays inside the prefix');
  });

  it('serves other files without the worker header', async () => {
    const response = await app.inject({ method: 'GET', url: `/b/${await computeBuildId(WEB_ROOT)}/js/app.js` });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['service-worker-allowed'], undefined);
  });

  it('serves the manifest with its own media type', async () => {
    const response = await app.inject({ method: 'GET', url: '/manifest.webmanifest' });
    assert.equal(response.statusCode, 200);
    assert.match(String(response.headers['content-type']), /^application\/manifest\+json/);
    assert.equal(response.headers['cache-control'], 'no-cache');
  });

  it('serves a manifest that meets the install criteria, with icons that exist at their stated sizes', async () => {
    const manifest = JSON.parse(await readFile(path.join(WEB_ROOT, 'manifest.webmanifest'), 'utf8')) as Manifest;
    assert.equal(manifest.name, 'Astral Mail');
    assert.equal(manifest.start_url, '/');
    assert.equal(manifest.scope, '/');
    assert.equal(manifest.id, '/');
    assert.equal(manifest.display, 'standalone');
    assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/i);
    assert.match(manifest.background_color, /^#[0-9a-f]{6}$/i);
    assert.ok(manifest.short_name.length <= 12);
    const purposes = manifest.icons.map((icon) => `${icon.sizes}:${icon.purpose}`);
    assert.ok(purposes.includes('192x192:any'));
    assert.ok(purposes.includes('512x512:any'));
    assert.ok(purposes.includes('512x512:maskable'));
    for (const icon of manifest.icons) {
      const response = await app.inject({ method: 'GET', url: icon.src });
      assert.equal(response.statusCode, 200, icon.src);
      assert.equal(response.headers['content-type'], icon.type, icon.src);
      if (icon.type === 'image/png') {
        const [width, height] = [response.rawPayload.readUInt32BE(16), response.rawPayload.readUInt32BE(20)];
        assert.equal(`${width}x${height}`, icon.sizes, icon.src);
      }
    }
  });

  it('links the manifest and a touch icon from the app page, and nothing is written inline', async () => {
    const html = await readFile(path.join(WEB_ROOT, 'index.html'), 'utf8');
    assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest">/);
    assert.match(html, /<link rel="apple-touch-icon" href="\/icons\/apple-touch-icon\.png">/);
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/.test(html), 'no inline scripts: the strict policy would block them');
  });

  it('answers which deployment is live, without a session', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/app-version' });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['cache-control'], 'no-store');
    const { build } = response.json<{ build: string }>();
    assert.match(build, /^[0-9a-f]{16}$/);
    assert.equal(build, await computeBuildId(WEB_ROOT));
  });

  it('never lets API answers be cached', async () => {
    for (const url of ['/api/app-version', '/api/auth/session', '/api/security/signins', '/api/nothing-here']) {
      const response = await app.inject({ method: 'GET', url });
      assert.equal(response.headers['cache-control'], 'no-store', url);
    }
  });
});

describe('a build\'s files have addresses of their own', () => {
  const start = async (env: Record<string, string>, upstreamUrl: string): Promise<FastifyInstance> => {
    const config = testConfig(upstreamUrl, env);
    const app = await buildApp({
      config,
      sessions: new SessionStore({ idleMs: config.sessionIdleMs, maxMs: config.sessionMaxMs }),
      throttle: new LoginThrottle(config.login),
      sogo: new SogoClient(config.mailcowOrigin, config.upstreamTimeoutMs),
      scheduler: undefined,
      passkeys: undefined,
      webRoot: WEB_ROOT,
      vendorRoots: {},
      logger: false,
    });
    await app.ready();
    return app;
  };
  let app: FastifyInstance;
  let live: FastifyInstance;
  let build: string;
  before(async () => {
    app = await start({ NODE_ENV: 'test' }, 'http://127.0.0.1:9');
    live = await start({ NODE_ENV: 'production', COOKIE_SECURE: 'true' }, 'https://mail.example.test');
    build = await computeBuildId(WEB_ROOT);
  });
  after(async () => {
    await app.close();
    await live.close();
  });

  it('sends both pages with their script and stylesheet under /b/<build id>/, never kept by a cache', async () => {
    for (const [url, entry] of [['/', 'js/app.js'], ['/login', 'js/login.js']] as const) {
      const page = await app.inject({ method: 'GET', url });
      assert.equal(page.statusCode, 200, url);
      assert.equal(page.headers['cache-control'], 'no-cache', url);
      assert.match(String(page.headers['content-type']), /^text\/html/);
      assert.ok(page.body.includes(`<script type="module" src="/b/${build}/${entry}"></script>`), url);
      assert.ok(page.body.includes(`<link rel="stylesheet" href="/b/${build}/css/theme.css">`), url);
      assert.doesNotMatch(page.body, /(?:src|href)="\/(?:js|css)\//, `${url} names no script or style outside the prefix`);
      for (const [, address = ''] of page.body.matchAll(/(?:src|href)="(\/b\/[^"]+)"/g)) {
        assert.equal((await app.inject({ method: 'GET', url: address })).statusCode, 200, address);
      }
    }
    for (const [old, target] of [['/index.html', '/'], ['/login.html', '/login']] as const) {
      const moved = await app.inject({ method: 'GET', url: old });
      assert.deepEqual([moved.statusCode, moved.headers.location], [301, target]);
    }
  });

  it('serves scripts, styles and the worker under the prefix only: the old addresses are gone', async () => {
    for (const file of ['/js/app.js', '/js/core/api.js', '/css/theme.css', '/css/mail.css', '/sw.js']) {
      assert.equal((await app.inject({ method: 'GET', url: `/b/${build}${file}` })).statusCode, 200, file);
      assert.equal((await app.inject({ method: 'GET', url: file })).statusCode, 404, `${file} without the prefix`);
    }
    for (const url of [`/b/${build}/index.html`, `/b/${build}/login.html`, `/b/${build}/manifest.webmanifest`, `/b/${build}/img/favicon.svg`, `/b/${build}/`, `/b/${build}`, '/b/']) {
      assert.equal((await app.inject({ method: 'GET', url })).statusCode, 404, url);
    }
    assert.equal((await app.inject({ method: 'GET', url: '/img/favicon.svg' })).statusCode, 200, 'pictures keep their plain address');
  });

  it('answers 404, never to be kept, for a file of another build or a file that does not exist', async () => {
    for (const url of ['/b/0000000000000000/js/app.js', `/b/${build.toUpperCase()}x/js/app.js`, `/b/${build}/js/no-such-file.js`, `/b/${build}/js/..%2f..%2fpackage.json`, `/b/${build}/js/../../package.json`]) {
      const response = await live.inject({ method: 'GET', url });
      assert.equal(response.statusCode, 404, url);
      assert.equal(response.headers['cache-control'], 'no-store', url);
    }
  });

  it('lets browsers and a CDN keep a build\'s files for good in production, and revalidates them elsewhere', async () => {
    for (const file of ['/js/app.js', '/css/theme.css', '/sw.js']) {
      assert.equal((await live.inject({ method: 'GET', url: `/b/${build}${file}` })).headers['cache-control'], 'public, max-age=31536000, immutable', file);
      assert.equal((await app.inject({ method: 'GET', url: `/b/${build}${file}` })).headers['cache-control'], 'no-cache', file);
    }
    assert.equal((await live.inject({ method: 'GET', url: '/' })).headers['cache-control'], 'no-cache', 'the page is what points at the build');
    assert.equal((await live.inject({ method: 'GET', url: '/login' })).headers['cache-control'], 'no-cache');
    assert.equal((await live.inject({ method: 'GET', url: '/manifest.webmanifest' })).headers['cache-control'], 'no-cache');
  });

  it('has no absolute address of a script, style or vendored file anywhere in the web files, so every import stays inside the prefix', async () => {
    const files = (await readdir(WEB_ROOT, { recursive: true })).filter((file) => /\.(?:js|css|html)$/.test(file));
    assert.ok(files.length > 100);
    const absolute = /(?:\bfrom\s*|\bimport\s*\(?\s*|url\(\s*)['"]\/(?:js|css|vendor|b)\//;
    for (const file of files) {
      const text = await readFile(path.join(WEB_ROOT, file), 'utf8');
      assert.doesNotMatch(text, absolute, file);
      assert.doesNotMatch(text, /['"`]\/sw\.js/, file);
    }
  });
});

describe('computeBuildId', () => {
  it('changes when a file changes and when one is added, and not otherwise', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'build-id-'));
    await writeFile(path.join(dir, 'a.js'), 'one');
    const first = await computeBuildId(dir);
    assert.equal(await computeBuildId(dir), first);
    await writeFile(path.join(dir, 'a.js'), 'two');
    const second = await computeBuildId(dir);
    assert.notEqual(second, first);
    await writeFile(path.join(dir, 'b.js'), 'x');
    assert.notEqual(await computeBuildId(dir), second);
  });
});

describe('vendored files', () => {
  const vendorBuild = async (): Promise<{ vendor: string; app: FastifyInstance; upstream: Upstream }> => {
    const vendor = await mkdtemp(path.join(os.tmpdir(), 'vendor-'));
    await writeFile(path.join(vendor, 'purify.es.mjs'), 'export default 1;');
    await writeFile(path.join(vendor, 'inter.woff2'), 'font');
    const upstream = await startUpstream();
    const config = testConfig(upstream.url, { COOKIE_SECURE: 'true', NODE_ENV: 'test' });
    const app = await buildApp({
      config,
      sessions: new SessionStore({ idleMs: config.sessionIdleMs, maxMs: config.sessionMaxMs }),
      throttle: new LoginThrottle(config.login),
      sogo: new SogoClient(config.mailcowOrigin, config.upstreamTimeoutMs),
      scheduler: undefined,
      passkeys: undefined,
      webRoot: WEB_ROOT,
      vendorRoots: { '/vendor/lib/': vendor },
      logger: false,
    });
    await app.ready();
    return { vendor, app, upstream };
  };

  it('serves the sanitiser and the font under the build\'s prefix only', async () => {
    const { vendor, app, upstream } = await vendorBuild();
    try {
      const build = await computeBuildId(WEB_ROOT, [vendor]);
      for (const file of ['purify.es.mjs', 'inter.woff2']) {
        const versioned = await app.inject({ method: 'GET', url: `/b/${build}/vendor/lib/${file}` });
        assert.equal(versioned.statusCode, 200, file);
        assert.equal(versioned.headers['cache-control'], 'no-cache', 'revalidated outside production, kept for good in production like the rest of a build');
        assert.equal((await app.inject({ method: 'GET', url: `/vendor/lib/${file}` })).statusCode, 404, `${file} without the prefix`);
        assert.equal((await app.inject({ method: 'GET', url: `/b/0000000000000000/vendor/lib/${file}` })).statusCode, 404, `${file} of another build`);
      }
    } finally {
      await app.close();
      await upstream.close();
    }
  });

  it('changes the build id, and so the worker cache, when a vendored script is updated', async () => {
    const { vendor, app, upstream } = await vendorBuild();
    try {
      const before = await computeBuildId(WEB_ROOT, [vendor]);
      assert.notEqual(before, await computeBuildId(WEB_ROOT), 'the vendored files count');
      assert.equal((await app.inject({ method: 'GET', url: '/api/app-version' })).json<{ build: string }>().build, before);
      await writeFile(path.join(vendor, 'purify.es.mjs'), 'export default 2;');
      assert.notEqual(await computeBuildId(WEB_ROOT, [vendor]), before);
      await writeFile(path.join(vendor, 'purify.es.mjs'), 'export default 1;');
      await writeFile(path.join(vendor, 'inter.woff2'), 'font, changed');
      assert.notEqual(await computeBuildId(WEB_ROOT, [vendor]), before, 'a changed font changes it too');
    } finally {
      await app.close();
      await upstream.close();
    }
  });
});
