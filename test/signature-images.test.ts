import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { csrfToken } from '../server/csrf.ts';
import { ConfigError, loadConfig } from '../server/config.ts';
import { checkUpload, MAX_IMAGE_BYTES, MAX_IMAGES_PER_USER } from '../server/signature-images.ts';
import { GOOD_USER, SECRET, startApp, type TestApp } from './helpers.ts';

const valid = { MAILCOW_URL: 'https://mail.example.test', SESSION_SECRET: SECRET };
const OTHER_USER = 'mallory@example.test';
const NAME = /^[0-9a-f]{32}\.png$/;
const SIGNATURE_NAMES = ['linkedin', 'facebook', 'instagram', 'x', 'tiktok', 'youtube'];
const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_HEAD = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const GIF_HEAD = Buffer.from('GIF89a');
const WEBP_HEAD = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0, 0, 0]), Buffer.from('WEBP')]);

/** Bytes that start like the format and differ by `seed`. */
const image = (head: Buffer, seed: string): Buffer => Buffer.concat([head, Buffer.from(`-${seed}-body`)]);

describe('signature image configuration', () => {
  it('is off by default', () => {
    assert.deepEqual(loadConfig(valid).signatureImages, { enabled: false });
    assert.deepEqual(loadConfig({ ...valid, SIGNATURE_IMAGE_PATH: '' }).signatureImages, { enabled: false });
  });

  it('is on when a directory is given', () => {
    assert.deepEqual(loadConfig({ ...valid, SIGNATURE_IMAGE_PATH: '/data/signature-images' }).signatureImages, { enabled: true, directory: '/data/signature-images' });
  });

  it('refuses a directory that is only blanks', () => {
    assert.throws(() => loadConfig({ ...valid, SIGNATURE_IMAGE_PATH: '   ' }), (error: unknown) => error instanceof ConfigError && /SIGNATURE_IMAGE_PATH/.test(error.message));
  });

  it('takes the address pictures are fetched from out of PUBLIC_URL, when it is https', () => {
    assert.equal(loadConfig(valid).publicOrigin, undefined);
    assert.equal(loadConfig({ ...valid, PUBLIC_URL: 'https://mail.example.test/webmail/?x=1#top' }).publicOrigin, 'https://mail.example.test', 'the origin only, nothing after it');
    assert.equal(loadConfig({ ...valid, PUBLIC_URL: 'https://mail.example.test:8443' }).publicOrigin, 'https://mail.example.test:8443');
    assert.equal(loadConfig({ ...valid, PUBLIC_URL: 'http://localhost:3917' }).publicOrigin, undefined, 'mail programs cannot be relied on to load plain http pictures');
  });

  it('puts that address in the session for the page', async () => {
    const test = await startApp({ PUBLIC_URL: 'https://mail.example.test/' });
    try {
      const created = test.sessions.create({ username: GOOD_USER, displayName: 'Probe', cookies: new Map() });
      const response = await test.app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie: `wm_sid=${created.id}` } });
      assert.equal(response.json<{ publicOrigin: string | null }>().publicOrigin, 'https://mail.example.test');
    } finally {
      await test.close();
    }
  });
});

describe('signature image hosting', () => {
  let root: string;
  let directory: string;
  let test: TestApp;
  let client = 0;

  before(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'signature-images-'));
    directory = path.join(root, 'nested', 'images');
    test = await startApp({ SIGNATURE_IMAGE_PATH: directory });
    await mkdir(path.join(test.webRoot, 'img', 'signature'), { recursive: true });
    await writeFile(path.join(test.webRoot, 'img', 'signature', 'sq-x.png'), image(PNG_HEAD, 'icon'));
  });
  after(async () => {
    await test.close();
    await rm(root, { recursive: true, force: true });
  });

  const signedIn = (username = GOOD_USER): { cookie: string; csrf: string } => {
    const created = test.sessions.create({ username, displayName: 'Probe', cookies: new Map() });
    return { cookie: `wm_sid=${created.id}`, csrf: csrfToken(SECRET, created.id) };
  };

  /** Each upload comes from an address of its own, so the per-client rate limit never answers instead of the route. */
  const upload = (who: { cookie: string; csrf: string } | undefined, body: Buffer, type = 'image/png') => {
    client += 1;
    return test.app.inject({
      method: 'POST',
      url: '/api/signature-images',
      remoteAddress: `198.51.${100 + (client >> 8)}.${client & 255}`,
      headers: { 'content-type': type, ...(who ? { cookie: who.cookie, 'x-csrf-token': who.csrf } : {}) },
      payload: body,
    });
  };

  const files = async (): Promise<string[]> => (await readdir(directory)).filter((name) => NAME.test(name) || /\.(?:jpg|gif|webp)$/.test(name));

  it('creates the directory owner-only and reports the feature in the session', async () => {
    assert.equal((await stat(directory)).mode & 0o777, 0o700);
    const who = signedIn();
    const response = await test.app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie: who.cookie } });
    assert.equal(response.json<{ signatureImages: boolean }>().signatureImages, true);
  });

  it('stores an upload and serves identical bytes to anyone, with the public headers and no cookie', async () => {
    const bytes = image(PNG_HEAD, 'logo');
    const response = await upload(signedIn(), bytes);
    assert.equal(response.statusCode, 200, response.body);
    const { path: served } = response.json<{ path: string }>();
    assert.match(served, /^\/sig\/i\/[0-9a-f]{32}\.png$/);

    const fetched = await test.app.inject({ method: 'GET', url: served });
    assert.equal(fetched.statusCode, 200);
    assert.ok(fetched.rawPayload.equals(bytes));
    assert.equal(fetched.headers['content-type'], 'image/png');
    assert.equal(fetched.headers['x-content-type-options'], 'nosniff');
    assert.equal(fetched.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.equal(fetched.headers['content-security-policy'], "default-src 'none'; sandbox");
    assert.equal(fetched.headers['cross-origin-resource-policy'], 'cross-origin');
    assert.equal(fetched.headers['set-cookie'], undefined);
  });

  it('uses the right extension and content type for JPEG, GIF and WebP', async () => {
    const who = signedIn();
    for (const [head, type, extension] of [[JPEG_HEAD, 'image/jpeg', 'jpg'], [GIF_HEAD, 'image/gif', 'gif'], [WEBP_HEAD, 'image/webp', 'webp']] as const) {
      const bytes = image(head, 'kinds');
      const response = await upload(who, bytes, type);
      assert.equal(response.statusCode, 200, response.body);
      const { path: served } = response.json<{ path: string }>();
      assert.ok(served.endsWith(`.${extension}`));
      const fetched = await test.app.inject({ method: 'GET', url: served });
      assert.equal(fetched.headers['content-type'], type);
      assert.ok(fetched.rawPayload.equals(bytes));
    }
  });

  it('answers the same upload twice with the same name and keeps one file', async () => {
    const who = signedIn();
    const bytes = image(PNG_HEAD, 'twice');
    const before = (await files()).length;
    const first = await upload(who, bytes);
    const second = await upload(who, bytes);
    assert.equal(first.statusCode, 200);
    assert.deepEqual(second.json(), first.json());
    assert.equal((await files()).length, before + 1);
  });

  it('gives another person their own name for the same bytes, and leaves the first person alone', async () => {
    const bytes = image(PNG_HEAD, 'shared');
    const mine = (await upload(signedIn(), bytes)).json<{ path: string }>().path;
    const theirs = (await upload(signedIn(OTHER_USER), bytes)).json<{ path: string }>().path;
    assert.notEqual(theirs, mine);
    assert.ok((await test.app.inject({ method: 'GET', url: mine })).rawPayload.equals(bytes));
    assert.ok((await test.app.inject({ method: 'GET', url: theirs })).rawPayload.equals(bytes));
  });

  it('needs a session and the CSRF token', async () => {
    const bytes = image(PNG_HEAD, 'auth');
    const before = (await files()).length;
    const anonymous = await upload(undefined, bytes);
    assert.equal(anonymous.statusCode, 401);
    const who = signedIn();
    const noToken = await upload({ cookie: who.cookie, csrf: 'A'.repeat(who.csrf.length) }, bytes);
    assert.equal(noToken.statusCode, 403);
    assert.equal((await files()).length, before);
  });

  it('refuses bytes that do not match the declared type, and anything that is not one of the four formats', async () => {
    const who = signedIn();
    const before = (await files()).length;
    for (const [body, type] of [
      [image(JPEG_HEAD, 'a'), 'image/png'],
      [image(PNG_HEAD, 'b'), 'image/gif'],
      [image(GIF_HEAD, 'c'), 'image/jpeg'],
      [image(WEBP_HEAD, 'd'), 'image/png'],
      [image(PNG_HEAD, 'e'), 'image/webp'],
      [Buffer.from('RIFF\x24\0\0\0WAVEfmt '), 'image/webp'],
      [Buffer.from('GIF89'), 'image/gif'],
      [Buffer.from('%PDF-1.7 not a picture'), 'image/png'],
      [image(PNG_HEAD, 'type'), 'application/json'],
      [image(PNG_HEAD, 'type'), 'text/plain'],
    ] as const) {
      const response = await upload(who, body, type);
      assert.equal(response.statusCode, 400, `${type}: ${response.body}`);
      assert.equal(response.json<{ error: string }>().error, 'invalid_image');
    }
    assert.equal((await upload(who, Buffer.alloc(0))).statusCode, 400);
    assert.equal((await files()).length, before);
  });

  it('refuses SVG however it is dressed up, and says why', async () => {
    const who = signedIn();
    const before = (await files()).length;
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>';
    for (const [body, type] of [
      [svg, 'image/svg+xml'],
      [svg, 'image/png'],
      [svg, 'image/jpeg'],
      [`<?xml version="1.0" encoding="UTF-8"?>\n${svg}`, 'image/svg+xml'],
      [`\uFEFF  \n${svg}`, 'image/png'],
      [`<!-- made by hand -->${svg}`, 'image/png'],
      [`<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">${svg}`, 'image/gif'],
      ['not even markup', 'image/svg+xml'],
    ] as const) {
      const response = await upload(who, Buffer.from(body), type);
      assert.equal(response.statusCode, 400, `${type}: ${body.slice(0, 40)}`);
      assert.equal(response.json<{ error: string }>().error, 'svg_refused');
      assert.match(response.json<{ message: string }>().message, /SVG pictures are not accepted/);
    }
    assert.equal((await files()).length, before, 'nothing was written');
  });

  it('refuses an image over 400 KiB and takes one of exactly that size', async () => {
    const who = signedIn();
    const exact = Buffer.concat([PNG_HEAD, Buffer.alloc(MAX_IMAGE_BYTES - PNG_HEAD.length, 7)]);
    assert.equal((await upload(who, exact)).statusCode, 200);
    const tooBig = Buffer.concat([PNG_HEAD, Buffer.alloc(MAX_IMAGE_BYTES, 7)]);
    const response = await upload(who, tooBig);
    assert.equal(response.statusCode, 413);
    assert.ok(!('path' in response.json<object>()));
  });

  it('stops a person at the per-account limit, still takes an image they already have, and does not count against others', async () => {
    const who = signedIn('limited@example.test');
    for (let index = 0; index < MAX_IMAGES_PER_USER; index += 1) {
      assert.equal((await upload(who, image(PNG_HEAD, `cap-${index}`))).statusCode, 200, `image ${index}`);
    }
    const before = (await files()).length;
    const over = await upload(who, image(PNG_HEAD, 'cap-over'));
    assert.equal(over.statusCode, 409);
    assert.equal(over.json<{ error: string }>().error, 'limit_reached');
    assert.match(over.json<{ message: string }>().message, /limit/);
    assert.equal((await files()).length, before, 'nothing was written');
    assert.equal((await upload(who, image(PNG_HEAD, 'cap-0'))).statusCode, 200, 'an image they already have is not a new one');
    assert.equal((await upload(signedIn(OTHER_USER), image(PNG_HEAD, 'cap-over'))).statusCode, 200);
  });

  it('lists a person\'s own pictures, newest first, with the limit, and nobody else\'s', async () => {
    const mine = signedIn('lister@example.test');
    const first = (await upload(mine, image(PNG_HEAD, 'list-1'))).json<{ path: string }>().path;
    const second = (await upload(mine, image(JPEG_HEAD, 'list-2'), 'image/jpeg')).json<{ path: string }>().path;
    await utimes(path.join(directory, first.slice('/sig/i/'.length)), new Date('2026-01-01T00:00:00Z'), new Date('2026-01-01T00:00:00Z'));
    await upload(signedIn(OTHER_USER), image(PNG_HEAD, 'list-other'));

    const response = await test.app.inject({ method: 'GET', url: '/api/signature-images', headers: { cookie: mine.cookie } });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['cache-control'], 'no-store');
    const body = response.json<{ images: { name: string; path: string; size: number; uploadedAt: string }[]; limit: number; maxBytes: number }>();
    assert.deepEqual(body.images.map((entry) => entry.path), [second, first]);
    assert.equal(body.images[0]?.size, image(JPEG_HEAD, 'list-2').length);
    assert.equal(body.images[1]?.uploadedAt, '2026-01-01T00:00:00.000Z');
    assert.equal(body.limit, MAX_IMAGES_PER_USER);
    assert.equal(body.maxBytes, MAX_IMAGE_BYTES);
    assert.equal((await test.app.inject({ method: 'GET', url: '/api/signature-images' })).statusCode, 401);
  });

  it('deletes a picture for good, frees its place under the limit, and only for its owner', async () => {
    const owner = signedIn('deleter@example.test');
    const stranger = signedIn(OTHER_USER);
    const served = (await upload(owner, image(PNG_HEAD, 'delete-me'))).json<{ path: string }>().path;
    const name = served.slice('/sig/i/'.length);
    const remove = (who: { cookie: string; csrf: string } | undefined, target: string) =>
      test.app.inject({ method: 'DELETE', url: `/api/signature-images/${target}`, headers: who ? { cookie: who.cookie, 'x-csrf-token': who.csrf } : {} });

    assert.equal((await remove(undefined, name)).statusCode, 401);
    assert.equal((await remove({ cookie: owner.cookie, csrf: 'A'.repeat(owner.csrf.length) }, name)).statusCode, 403);
    assert.equal((await remove(stranger, name)).statusCode, 404, 'someone else cannot delete it');
    assert.equal((await test.app.inject({ method: 'GET', url: served })).statusCode, 200, 'and it is still there');

    assert.equal((await remove(owner, name)).statusCode, 204);
    assert.equal((await test.app.inject({ method: 'GET', url: served })).statusCode, 404, 'the public address stops working');
    assert.ok(!(await files()).includes(name));
    assert.equal((await remove(owner, name)).statusCode, 404, 'a second delete finds nothing');
    for (const target of ['..%2Fowners', 'owners', name.toUpperCase(), `${name}x`]) {
      assert.equal((await remove(owner, target)).statusCode, 404, target);
    }
    const listed = await test.app.inject({ method: 'GET', url: '/api/signature-images', headers: { cookie: owner.cookie } });
    assert.deepEqual(listed.json<{ images: unknown[] }>().images, []);
  });

  it('lets a person at the limit upload again once they delete one', async () => {
    const who = signedIn('refill@example.test');
    const paths: string[] = [];
    for (let index = 0; index < MAX_IMAGES_PER_USER; index += 1) {
      paths.push((await upload(who, image(PNG_HEAD, `refill-${index}`))).json<{ path: string }>().path);
    }
    assert.equal((await upload(who, image(PNG_HEAD, 'refill-extra'))).statusCode, 409);
    const removed = await test.app.inject({ method: 'DELETE', url: `/api/signature-images/${(paths[0] ?? '').slice('/sig/i/'.length)}`, headers: { cookie: who.cookie, 'x-csrf-token': who.csrf } });
    assert.equal(removed.statusCode, 204);
    assert.equal((await upload(who, image(PNG_HEAD, 'refill-extra'))).statusCode, 200);
  });

  it('does not let a file an administrator removed by hand use up a place', async () => {
    const who = signedIn('swept@example.test');
    const served = (await upload(who, image(PNG_HEAD, 'swept'))).json<{ path: string }>().path;
    await rm(path.join(directory, served.slice('/sig/i/'.length)));
    const listed = await test.app.inject({ method: 'GET', url: '/api/signature-images', headers: { cookie: who.cookie } });
    assert.deepEqual(listed.json<{ images: unknown[] }>().images, []);
  });

  it('leaves no temporary files behind', async () => {
    assert.deepEqual((await readdir(directory)).filter((name) => name.endsWith('.tmp')), []);
  });

  it('answers 404, with no details, for names that are not stored files', async () => {
    const stored = (await upload(signedIn(), image(PNG_HEAD, 'exists'))).json<{ path: string }>().path;
    const name = stored.slice('/sig/i/'.length);
    for (const url of [
      `/sig/i/${'0'.repeat(32)}.png`,
      `/sig/i/${name.replace('.png', '.jpg')}`,
      `/sig/i/${name.toUpperCase()}`,
      `/sig/i/${name}x`,
      `/sig/i/${name.slice(1)}`,
      '/sig/i/..%2F..%2Fetc%2Fpasswd',
      '/sig/i/%2e%2e%2f%2e%2e%2fetc%2fpasswd',
      '/sig/i/owners',
      `/sig/i/..%2F${name}`,
      '/sig/i/',
    ]) {
      const response = await test.app.inject({ method: 'GET', url });
      assert.equal(response.statusCode, 404, url);
      assert.equal(response.body, 'Not found', url);
      assert.equal(response.headers['set-cookie'], undefined);
    }
  });

  it('serves a fixed icon with the public headers and refuses every other name', async () => {
    const response = await test.app.inject({ method: 'GET', url: '/sig/icons/sq-x.png' });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['content-type'], 'image/png');
    assert.ok(response.rawPayload.equals(image(PNG_HEAD, 'icon')));
    assert.equal(response.headers['cross-origin-resource-policy'], 'cross-origin');
    assert.equal(response.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.equal(response.headers['content-security-policy'], "default-src 'none'; sandbox");
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
    assert.equal(response.headers['set-cookie'], undefined);
    for (const url of ['/sig/icons/sq-myspace.png', '/sig/icons/ci-x.png', '/sig/icons/sq-x.jpg', '/sig/icons/..%2Findex.html', '/sig/icons/SQ-X.png', '/sig/icons/sq-x.png.bak']) {
      assert.equal((await test.app.inject({ method: 'GET', url })).statusCode, 404, url);
    }
  });

  it('keeps its upload parsers to its own route', async () => {
    const who = signedIn();
    const response = await test.app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: who.cookie, 'x-csrf-token': who.csrf, 'content-type': 'image/png' },
      payload: image(PNG_HEAD, 'elsewhere'),
    });
    assert.equal(response.statusCode, 415);
  });
});

describe('signature icons shipped with the app', () => {
  it('are 96 by 96 PNGs, one square and one circle per network', async () => {
    for (const network of SIGNATURE_NAMES) {
      for (const shape of ['sq', 'ci']) {
        const bytes = await readFile(path.join('web', 'img', 'signature', `${shape}-${network}.png`));
        assert.ok(bytes.subarray(0, 8).equals(PNG_HEAD), `${shape}-${network}`);
        assert.equal(bytes.readUInt32BE(16), 96);
        assert.equal(bytes.readUInt32BE(20), 96);
      }
    }
  });
});

describe('signature checks without a server', () => {
  it('accepts the four formats by their first bytes and only when the declared type agrees', () => {
    for (const [head, type] of [[PNG_HEAD, 'image/png'], [JPEG_HEAD, 'image/jpeg'], [GIF_HEAD, 'image/gif'], [WEBP_HEAD, 'image/webp']] as const) {
      assert.deepEqual(checkUpload(image(head, 'ok'), type), { ok: true, type });
      assert.deepEqual(checkUpload(image(head, 'ok'), type.toUpperCase()), { ok: true, type }, 'the declared type is not case sensitive');
    }
    assert.deepEqual(checkUpload(image(PNG_HEAD, 'x'), 'image/jpeg'), { ok: false, reason: 'invalid' });
    assert.deepEqual(checkUpload(image(PNG_HEAD, 'x'), undefined), { ok: false, reason: 'invalid' });
    assert.deepEqual(checkUpload(undefined, 'image/png'), { ok: false, reason: 'invalid' });
    assert.deepEqual(checkUpload('<svg/>', 'image/svg+xml'), { ok: false, reason: 'invalid' }, 'only a buffer is checked');
  });

  it('names an SVG as one, by its type or by how it starts', () => {
    assert.deepEqual(checkUpload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/png'), { ok: false, reason: 'svg' });
    assert.deepEqual(checkUpload(Buffer.from('<?xml version="1.0"?><SVG/>'), 'image/png'), { ok: false, reason: 'svg' });
    assert.deepEqual(checkUpload(Buffer.from('anything'), 'image/svg+xml'), { ok: false, reason: 'svg' });
    assert.deepEqual(checkUpload(Buffer.from('<html><svg/></html>'), 'image/png'), { ok: false, reason: 'invalid' });
  });
});

describe('signature image hosting when it is off', () => {
  let test: TestApp;
  before(async () => {
    test = await startApp();
    await mkdir(path.join(test.webRoot, 'img', 'signature'), { recursive: true });
    await writeFile(path.join(test.webRoot, 'img', 'signature', 'sq-x.png'), image(PNG_HEAD, 'icon'));
  });
  after(async () => {
    await test.close();
  });

  it('has no upload routes and says so in the session', async () => {
    const created = test.sessions.create({ username: GOOD_USER, displayName: 'Probe', cookies: new Map() });
    const cookie = `wm_sid=${created.id}`;
    const session = await test.app.inject({ method: 'GET', url: '/api/auth/session', headers: { cookie } });
    assert.equal(session.json<{ signatureImages: boolean }>().signatureImages, false);
    const post = await test.app.inject({
      method: 'POST',
      url: '/api/signature-images',
      headers: { cookie, 'x-csrf-token': csrfToken(SECRET, created.id), 'content-type': 'image/png' },
      payload: image(PNG_HEAD, 'off'),
    });
    assert.equal(post.statusCode, 404);
    assert.equal((await test.app.inject({ method: 'GET', url: '/api/signature-images', headers: { cookie } })).statusCode, 404);
    assert.equal((await test.app.inject({ method: 'GET', url: `/sig/i/${'0'.repeat(32)}.png` })).statusCode, 404);
  });

  it('still serves the social icons to anyone: they are files of the app and need no storage', async () => {
    const response = await test.app.inject({ method: 'GET', url: '/sig/icons/sq-x.png' });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['content-type'], 'image/png');
    assert.equal(response.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.equal(response.headers['cross-origin-resource-policy'], 'cross-origin');
    assert.equal(response.headers['set-cookie'], undefined);
  });
});
