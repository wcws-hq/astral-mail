import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fetchImage, MAX_IMAGE_BYTES, sniffImage } from '../server/email-cards/image-fetch.ts';
import type { FetchOptions } from '../server/unsubscribe-net.ts';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 7)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 1)]);
const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(32, 2)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(24, 3)]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

describe('sniffing an image by its first bytes', () => {
  it('knows PNG, JPEG, GIF and WebP and nothing else', () => {
    assert.equal(sniffImage(PNG), 'image/png');
    assert.equal(sniffImage(JPEG), 'image/jpeg');
    assert.equal(sniffImage(GIF), 'image/gif');
    assert.equal(sniffImage(WEBP), 'image/webp');
    for (const bytes of [SVG, Buffer.from('<html>'), Buffer.from('%PDF-1.4'), Buffer.from('RIFF....WAVE'), Buffer.alloc(0), Buffer.from([0x89, 0x50]), Buffer.from('BM....')]) assert.equal(sniffImage(bytes), undefined);
  });
});

describe('the image request refuses what the server must not contact, before any connection', () => {
  const refused = [
    'http://cdn.example/a.png', 'ftp://cdn.example/a.png', 'file:///etc/passwd', 'javascript:alert(1)', 'data:image/png;base64,AAAA', 'https://user:pw@cdn.example/a.png',
    'https://cdn.example:8443/a.png', 'https://127.0.0.1/a.png', 'https://[::1]/a.png', 'https://169.254.169.254/latest/meta-data/', 'https://8.8.8.8/a.png', 'https://2130706433/a.png',
    'https://0x7f.0.0.1/a.png', 'https://localhost/a.png', 'https://intranet/a.png', 'https://printer.local/a.png', 'https://db.internal/a.png', 'not a url', '', `https://cdn.example/${'a'.repeat(3000)}`,
  ];
  it('refuses every address the unsubscribe request refuses', async () => {
    for (const url of refused) assert.deepEqual(await fetchImage(url), { ok: false, reason: 'invalid' }, url);
  });

  it('refuses a name that resolves to a private address or a mix that includes one', async () => {
    for (const answer of [['127.0.0.1'], ['10.0.0.5'], ['169.254.169.254'], ['::1'], ['::ffff:127.0.0.1'], ['8.8.8.8', '192.168.1.1'], ['192.168.1.1', '8.8.8.8']]) {
      assert.deepEqual(await fetchImage('https://cdn.example/a.png', { resolve: () => Promise.resolve(answer) }), { ok: false, reason: 'blocked' }, answer.join(' '));
    }
  });

  it('reports a name that does not resolve', async () => {
    assert.deepEqual(await fetchImage('https://cdn.example/a.png', { resolve: () => Promise.reject(new Error('nxdomain')) }), { ok: false, reason: 'dns' });
    assert.deepEqual(await fetchImage('https://cdn.example/a.png', { resolve: () => Promise.resolve([]) }), { ok: false, reason: 'dns' });
  });
});

describe('the image request against a local HTTPS server', () => {
  let directory = '';
  let key = '';
  let cert = '';
  let skip = false;
  const servers: { close: (callback: () => void) => void; closeAllConnections?: () => void }[] = [];

  before(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'card-image-'));
    try {
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=img.example.test', '-addext', 'subjectAltName=DNS:img.example.test,DNS:next.example.test', '-keyout', 'key.pem', '-out', 'cert.pem'], { cwd: directory, stdio: 'ignore' });
      key = await readFile(path.join(directory, 'key.pem'), 'utf8');
      cert = await readFile(path.join(directory, 'cert.pem'), 'utf8');
    } catch {
      skip = true;
    }
  });
  after(async () => {
    for (const server of servers) {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => {
        server.close(resolve);
      });
    }
    await rm(directory, { recursive: true, force: true });
  });

  const skipped = (t: { skip: (reason: string) => void }): boolean => {
    if (skip) t.skip('openssl is not available');
    return skip;
  };

  interface Seen {
    readonly url: string;
    readonly headers: Record<string, string | string[] | undefined>;
  }
  type Reply = (status: number, headers?: Record<string, string | number>, body?: Buffer | string) => void;

  async function start(handler: (request: Seen, reply: Reply, index: number) => void): Promise<{ port: number; seen: Seen[] }> {
    const seen: Seen[] = [];
    const server = https.createServer({ key, cert }, (req, res) => {
      const entry: Seen = { url: req.url ?? '', headers: req.headers };
      seen.push(entry);
      handler(entry, (status, headers = {}, body = '') => res.writeHead(status, headers).end(body), seen.length - 1);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    return { port: (server.address() as AddressInfo).port, seen };
  }

  const local = (port: number, extra: Partial<FetchOptions> = {}, trusted = true): FetchOptions => ({
    resolve: () => Promise.resolve(['127.0.0.1']),
    allowAddress: (address) => address === '127.0.0.1',
    ports: [port],
    ...(trusted ? { ca: cert } : {}),
    totalTimeoutMs: 3000,
    idleTimeoutMs: 1500,
    ...extra,
  });
  const at = (port: number, file = 'a.png'): string => `https://img.example.test:${port}/${file}`;

  it('fetches an image with a fixed User-Agent and nothing that identifies the person', async (t) => {
    if (skipped(t)) return;
    const server = await start((_request, reply) => { reply(200, { 'content-type': 'image/png' }, PNG); });
    const outcome = await fetchImage(at(server.port, 'dir/a.png?size=2'), local(server.port));
    assert.deepEqual(outcome.ok && { type: outcome.type, size: outcome.body.length }, { type: 'image/png', size: PNG.length });
    const [request] = server.seen;
    assert.equal(request?.url, '/dir/a.png?size=2');
    assert.equal(request?.headers['user-agent'], 'AstralMail-CardImage/1.0');
    assert.equal(request?.headers['accept-encoding'], 'identity');
    for (const header of ['cookie', 'authorization', 'referer', 'origin', 'x-forwarded-for']) assert.equal(request?.headers[header], undefined, header);
  });

  it('accepts JPEG, GIF and WebP, and image/jpg as JPEG', async (t) => {
    if (skipped(t)) return;
    const files: [Buffer, string, string][] = [[JPEG, 'image/jpeg', 'image/jpeg'], [JPEG, 'image/jpg', 'image/jpeg'], [GIF, 'image/gif; charset=binary', 'image/gif'], [WEBP, 'IMAGE/WEBP', 'image/webp']];
    for (const [body, declared, expected] of files) {
      const server = await start((_request, reply) => { reply(200, { 'content-type': declared }, body); });
      const outcome = await fetchImage(at(server.port), local(server.port));
      assert.equal(outcome.ok && outcome.type, expected, declared);
    }
  });

  it('refuses SVG, HTML, an unlabelled body, and a label that the bytes do not match', async (t) => {
    if (skipped(t)) return;
    const cases: [string | undefined, Buffer][] = [['image/svg+xml', SVG], ['text/html', Buffer.from('<html>')], [undefined, PNG], ['application/octet-stream', PNG], ['image/png', SVG], ['image/png', JPEG], ['image/jpeg', Buffer.from('<script>')], ['image/gif', Buffer.alloc(0)]];
    for (const [type, body] of cases) {
      const server = await start((_request, reply) => { reply(200, type === undefined ? {} : { 'content-type': type }, body); });
      assert.deepEqual(await fetchImage(at(server.port), local(server.port)), { ok: false, reason: 'type' }, `${type ?? 'none'} ${body.subarray(0, 4).toString('hex')}`);
    }
  });

  it('refuses anything but a 200 answer', async (t) => {
    if (skipped(t)) return;
    const server = await start((_request, reply, index) => { reply([404, 500, 204, 403][index] ?? 200, { 'content-type': 'image/png' }, PNG); });
    for (let index = 0; index < 4; index += 1) assert.deepEqual(await fetchImage(at(server.port), local(server.port)), { ok: false, reason: 'status' });
  });

  it('stops at 2 MB: by the declared length, and by counting when the length is not declared', async (t) => {
    if (skipped(t)) return;
    const big = Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES + 10, 9)]);
    const declared = await start((_request, reply) => { reply(200, { 'content-type': 'image/png', 'content-length': big.length }, big); });
    assert.deepEqual(await fetchImage(at(declared.port), local(declared.port)), { ok: false, reason: 'too_large' });
    const streamed = await start((_request, reply) => { reply(200, { 'content-type': 'image/png', 'transfer-encoding': 'chunked' }, big); });
    assert.deepEqual(await fetchImage(at(streamed.port), local(streamed.port)), { ok: false, reason: 'too_large' });
    const exact = Buffer.concat([PNG, Buffer.alloc(MAX_IMAGE_BYTES - PNG.length, 1)]);
    const limit = await start((_request, reply) => { reply(200, { 'content-type': 'image/png' }, exact); });
    const outcome = await fetchImage(at(limit.port), local(limit.port));
    assert.equal(outcome.ok && outcome.body.length, MAX_IMAGE_BYTES);
  });

  it('gives up on a server that never answers', async (t) => {
    if (skipped(t)) return;
    const server = await start(() => undefined);
    const started = performance.now();
    assert.deepEqual(await fetchImage(at(server.port), local(server.port, { totalTimeoutMs: 400, idleTimeoutMs: 5000 })), { ok: false, reason: 'timeout' });
    assert.ok(performance.now() - started < 2500);
  });

  it('gives up on a server that stops halfway through the body', async (t) => {
    if (skipped(t)) return;
    const server = await start((_request, reply) => {
      reply(200, { 'content-type': 'image/png', 'content-length': 100000 }, PNG);
    });
    const outcome = await fetchImage(at(server.port), local(server.port, { totalTimeoutMs: 600, idleTimeoutMs: 300 }));
    assert.equal(outcome.ok, false);
  });

  it('follows at most two redirects and checks every one again', async (t) => {
    if (skipped(t)) return;
    const hops = await start((request, reply) => {
      const step = Number(request.url.slice(1)) || 0;
      if (step < 2) reply(302, { location: `/${step + 1}` });
      else reply(200, { 'content-type': 'image/png' }, PNG);
    });
    assert.equal((await fetchImage(`https://img.example.test:${hops.port}/0`, local(hops.port))).ok, true);
    const loop = await start((_request, reply) => { reply(301, { location: '/again' }); });
    assert.deepEqual(await fetchImage(at(loop.port), local(loop.port)), { ok: false, reason: 'too_many_redirects' });
    for (const target of ['http://img.example.test/a.png', 'https://127.0.0.1/a.png', 'https://localhost/a.png', 'https://169.254.169.254/latest/meta-data/', 'javascript:alert(1)']) {
      const redirecting = await start((_request, reply) => { reply(302, { location: target }); });
      assert.deepEqual(await fetchImage(at(redirecting.port), local(redirecting.port)), { ok: false, reason: 'blocked' }, target);
    }
  });

  it('re-resolves a redirect target and refuses it when it points at a private address', async (t) => {
    if (skipped(t)) return;
    let port = 0;
    const server = await start((_request, reply) => { reply(302, { location: `https://next.example.test:${port}/x` }); });
    port = server.port;
    const asked: string[] = [];
    const answers: Record<string, string[]> = { 'img.example.test': ['127.0.0.1'], 'next.example.test': ['10.0.0.9'] };
    const resolve = (host: string): Promise<string[]> => {
      asked.push(host);
      return Promise.resolve(answers[host] ?? []);
    };
    assert.deepEqual(await fetchImage(at(server.port), local(server.port, { resolve })), { ok: false, reason: 'blocked' });
    assert.deepEqual(asked, ['img.example.test', 'next.example.test']);
    assert.equal(server.seen.length, 1, 'the second address was never contacted');
  });

  it('connects to the address that was checked and asks DNS once (DNS rebinding)', async (t) => {
    if (skipped(t)) return;
    const server = await start((_request, reply) => { reply(200, { 'content-type': 'image/png' }, PNG); });
    let calls = 0;
    const outcome = await fetchImage(at(server.port), local(server.port, { resolve: () => Promise.resolve((calls += 1) === 1 ? ['127.0.0.1'] : ['10.0.0.5']) }));
    assert.equal(outcome.ok, true);
    assert.equal(calls, 1);
  });

  it('checks the certificate', async (t) => {
    if (skipped(t)) return;
    const server = await start((_request, reply) => { reply(200, { 'content-type': 'image/png' }, PNG); });
    assert.deepEqual(await fetchImage(at(server.port), local(server.port, {}, false)), { ok: false, reason: 'tls' });
    assert.equal(server.seen.length, 0);
  });
});
