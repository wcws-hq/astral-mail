import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { after, before, describe, it } from 'node:test';
import { isPublicAddress, limitConcurrency, parseV6, postOneClick, validateTarget, type FetchOptions } from '../server/unsubscribe-net.ts';

describe('address guard', () => {
  it('refuses every private, loopback, link-local, shared, multicast, reserved and metadata IPv4 address', () => {
    const blocked = [
      '0.0.0.0', '0.1.2.3', '10.0.0.1', '10.255.255.255', '127.0.0.1', '127.255.255.254', '169.254.0.1', '169.254.169.254',
      '172.16.0.1', '172.31.255.255', '192.168.0.1', '192.168.255.255', '100.64.0.1', '100.100.100.200', '100.127.255.255',
      '192.0.0.1', '192.0.2.5', '192.88.99.1', '198.18.0.1', '198.19.255.255', '198.51.100.7', '203.0.113.9', '224.0.0.1',
      '239.255.255.255', '240.0.0.1', '255.255.255.255', '168.63.129.16',
    ];
    for (const address of blocked) assert.equal(isPublicAddress(address), false, address);
  });

  it('allows ordinary public IPv4 addresses, including those next to a blocked range', () => {
    for (const address of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '172.15.255.255', '172.32.0.1', '100.63.255.255', '100.128.0.1', '169.253.1.1', '11.0.0.1', '126.255.255.255', '128.0.0.1', '198.17.255.255', '198.20.0.1']) {
      assert.equal(isPublicAddress(address), true, address);
    }
  });

  it('refuses IPv6 loopback, unspecified, link-local, unique-local, site-local and multicast addresses in any written form', () => {
    const blocked = ['::1', '::', '0:0:0:0:0:0:0:1', '0000:0000:0000:0000:0000:0000:0000:0001', '[::1]', 'fe80::1', 'febf::1', 'fec0::1', 'fc00::1', 'fd12:3456:789a::1', 'ff02::1', 'ff00::', '::127.0.0.1', '::10.0.0.1'];
    for (const address of blocked) assert.equal(isPublicAddress(address), false, address);
  });

  it('refuses IPv4-mapped, NAT64, 6to4, Teredo and documentation addresses, even when the embedded IPv4 address is public', () => {
    const blocked = ['::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '::ffff:a00:1', '::ffff:8.8.8.8', '0:0:0:0:0:ffff:808:808', '64:ff9b::7f00:1', '64:ff9b::8.8.8.8', '2002:7f00:1::1', '2002:0808:0808::1', '2001::1', '2001:0:0:0:0:0:0:1', '2001:db8::1', '2001:2::1', '3fff::1', '100::1'];
    for (const address of blocked) assert.equal(isPublicAddress(address), false, address);
  });

  it('allows public global unicast IPv6 addresses', () => {
    for (const address of ['2606:4700:4700::1111', '2001:4860:4860::8888', '2a00:1450:4001:81b::200e', '2620:0:ccc::2', '[2606:4700:4700::1111]']) {
      assert.equal(isPublicAddress(address), true, address);
    }
  });

  it('fails closed on anything that is not an address', () => {
    for (const text of ['', ' ', 'localhost', 'example.com', '1.2.3', '1.2.3.4.5', '256.1.1.1', '08.8.8.8', '0x7f.0.0.1', '2130706433', '1.2.3.4/8', '::1::2', ':::', '12345::1', 'fe80::1%eth0', 'g::1', '1:2:3:4:5:6:7:8:9', '1:2:3:4:5:6:7']) {
      assert.equal(isPublicAddress(text), false, JSON.stringify(text));
    }
  });

  it('parses IPv6 text into eight groups', () => {
    assert.deepEqual(parseV6('::1'), [0, 0, 0, 0, 0, 0, 0, 1]);
    assert.deepEqual(parseV6('2001:db8::ff00:42:8329'), [0x2001, 0xdb8, 0, 0, 0, 0xff00, 0x42, 0x8329]);
    assert.deepEqual(parseV6('::ffff:1.2.3.4'), [0, 0, 0, 0, 0, 0xffff, 0x102, 0x304]);
    assert.equal(parseV6('1.2.3.4'), undefined);
  });
});

describe('target validation', () => {
  it('accepts a plain https URL with a public-looking host name', () => {
    assert.equal(validateTarget('https://sender.example/unsubscribe?u=1')?.port, 443);
    assert.equal(validateTarget('https://sender.example:443/u')?.port, 443);
  });

  it('refuses anything but https on the default port, with no credentials and no IP literals', () => {
    const refused = [
      'http://sender.example/u', 'ftp://sender.example/u', 'file:///etc/passwd', 'javascript:alert(1)', 'https://user@sender.example/u', 'https://user:pw@sender.example/u',
      'https://sender.example:8443/u', 'https://sender.example:80/u', 'https://127.0.0.1/u', 'https://[::1]/u', 'https://[2606:4700:4700::1111]/u', 'https://8.8.8.8/u',
      'https://2130706433/u', 'https://0x7f.0.0.1/u', 'https://017700000001/u', 'https://127.1/u', 'https://localhost/u', 'https://intranet/u', 'https://printer.local/u',
      'https://app.localhost/u', 'https://db.internal/u', 'https://router.home.arpa/u', 'not a url', '', `https://sender.example/${'a'.repeat(3000)}`,
    ];
    for (const url of refused) assert.equal(validateTarget(url), undefined, url);
  });

  it('allows other ports only when the caller says so (tests)', () => {
    assert.equal(validateTarget('https://sender.example:8443/u', [8443])?.port, 8443);
    assert.equal(validateTarget('https://sender.example/u', [8443]), undefined);
  });
});

interface Seen {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}

describe('the one-click request against a local HTTPS server', () => {
  let directory = '';
  let key = '';
  let cert = '';
  let skip = false;
  const servers: { close: (callback: () => void) => void; closeAllConnections?: () => void }[] = [];

  before(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'unsub-net-'));
    try {
      execFileSync(
        'openssl',
        ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=unsub.example.test', '-addext', 'subjectAltName=DNS:unsub.example.test,DNS:next.example.test', '-keyout', 'key.pem', '-out', 'cert.pem'],
        { cwd: directory, stdio: 'ignore' },
      );
      key = await readFile(path.join(directory, 'key.pem'), 'utf8');
      cert = await readFile(path.join(directory, 'cert.pem'), 'utf8');
    } catch {
      skip = true;
    }
  });

  /** Skips the test (and says so) when openssl could not make a certificate. */
  const skipped = (t: { skip: (reason: string) => void }): boolean => {
    if (skip) t.skip('openssl is not available');
    return skip;
  };

  after(async () => {
    for (const server of servers) {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => {
        server.close(resolve);
      });
    }
    await rm(directory, { recursive: true, force: true });
  });

  type Handler = (request: Seen, respond: (status: number, headers?: Record<string, string>) => void, index: number) => void;

  async function start(handler: Handler): Promise<{ port: number; seen: Seen[] }> {
    const seen: Seen[] = [];
    const server = https.createServer({ key, cert }, (req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const entry: Seen = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
        seen.push(entry);
        handler(entry, (status, headers = {}) => res.writeHead(status, headers).end('ok'), seen.length - 1);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    return { port: (server.address() as AddressInfo).port, seen };
  }

  /** Resolves every test host name to the local server and lets 127.0.0.1 through, like nothing else would. */
  const local = (port: number, extra: Partial<FetchOptions> = {}, trusted = true): FetchOptions => ({
    resolve: () => Promise.resolve(['127.0.0.1']),
    allowAddress: (address) => address === '127.0.0.1',
    ports: [port],
    ...(trusted ? { ca: cert } : {}),
    totalTimeoutMs: 3000,
    idleTimeoutMs: 1500,
    ...extra,
  });

  it('sends the RFC 8058 POST with the fixed body and nothing that identifies the person', async (t) => {
    if (skipped(t)) return;
    const server = await start((_request, respond) => { respond(200); });
    const outcome = await postOneClick(`https://unsub.example.test:${server.port}/u/abc?x=1`, local(server.port));
    assert.deepEqual(outcome, { ok: true, status: 200 });
    assert.equal(server.seen.length, 1);
    const [request] = server.seen;
    assert.equal(request?.method, 'POST');
    assert.equal(request?.url, '/u/abc?x=1');
    assert.equal(request?.body, 'List-Unsubscribe=One-Click');
    assert.equal(request?.headers['content-type'], 'application/x-www-form-urlencoded');
    assert.equal(request?.headers['user-agent'], 'AstralMail-Unsubscribe/1.0');
    for (const header of ['cookie', 'authorization', 'referer', 'origin', 'x-forwarded-for']) assert.equal(request?.headers[header], undefined, header);
  });

  it('treats a 2xx answer as success and any other final answer as a failure', async (t) => {
    if (skipped(t)) return;
    const server = await start((_request, respond, index) => { respond([204, 404, 500, 403][index] ?? 200); });
    const options = local(server.port);
    const url = `https://unsub.example.test:${server.port}/u`;
    assert.deepEqual(await postOneClick(url, options), { ok: true, status: 204 });
    assert.deepEqual(await postOneClick(url, options), { ok: false, reason: 'status', status: 404 });
    assert.deepEqual(await postOneClick(url, options), { ok: false, reason: 'status', status: 500 });
    assert.deepEqual(await postOneClick(url, options), { ok: false, reason: 'status', status: 403 });
  });

  it('connects to the address that was checked, resolves once per request, and never asks DNS again (DNS rebinding)', async (t) => {
    if (skipped(t)) return;
    const server = await start((_request, respond) => { respond(200); });
    let calls = 0;
    // The first answer is allowed; any later answer would be a private address. The system resolver could not resolve
    // this name at all, so a connection can only succeed through the pinned address.
    const outcome = await postOneClick(`https://unsub.example.test:${server.port}/u`, local(server.port, { resolve: () => Promise.resolve((calls += 1) === 1 ? ['127.0.0.1'] : ['10.0.0.5']) }));
    assert.equal(outcome.ok, true);
    assert.equal(calls, 1);
    assert.equal(server.seen.length, 1);
  });

  it('refuses a name that resolves to a private address, or to a mix that includes one, before connecting', async (t) => {
    if (skipped(t)) return;
    const server = await start((_request, respond) => { respond(200); });
    const url = `https://unsub.example.test:${server.port}/u`;
    const base = { ports: [server.port], ca: cert, totalTimeoutMs: 3000 };
    for (const answer of [['127.0.0.1'], ['10.0.0.5'], ['169.254.169.254'], ['::1'], ['::ffff:127.0.0.1'], ['8.8.8.8', '127.0.0.1'], ['127.0.0.1', '8.8.8.8']]) {
      assert.deepEqual(await postOneClick(url, { ...base, resolve: () => Promise.resolve(answer) }), { ok: false, reason: 'blocked' }, answer.join(' '));
    }
    assert.equal(server.seen.length, 0, 'nothing reached the server');
  });

  it('fails cleanly when the name does not resolve', async () => {
    assert.deepEqual(await postOneClick('https://nothing.example.test/u', { resolve: () => Promise.reject(new Error('ENOTFOUND')) }), { ok: false, reason: 'dns' });
    assert.deepEqual(await postOneClick('https://nothing.example.test/u', { resolve: () => Promise.resolve([]) }), { ok: false, reason: 'dns' });
  });

  it('does not even resolve a URL that fails validation', async () => {
    let resolved = false;
    const resolve = () => {
      resolved = true;
      return Promise.resolve(['8.8.8.8']);
    };
    for (const url of ['http://sender.example/u', 'https://127.0.0.1/u', 'https://sender.example:8443/u', 'https://u:p@sender.example/u']) {
      assert.deepEqual(await postOneClick(url, { resolve }), { ok: false, reason: 'invalid' }, url);
    }
    assert.equal(resolved, false);
  });

  it('follows a redirect only after validating and resolving it again', async (t) => {
    if (skipped(t)) return;
    const server = await start((_request, respond, index) => {
      if (index === 0) respond(307, { location: `https://next.example.test:${server.port}/two` });
      else respond(200);
    });
    const resolved: string[] = [];
    const outcome = await postOneClick(`https://unsub.example.test:${server.port}/one`, local(server.port, { resolve: (host) => (resolved.push(host), Promise.resolve(['127.0.0.1'])) }));
    assert.equal(outcome.ok, true);
    assert.deepEqual(resolved, ['unsub.example.test', 'next.example.test']);
    assert.deepEqual(server.seen.map((entry) => `${entry.method} ${entry.url}`), ['POST /one', 'POST /two']);
    assert.equal(server.seen[1]?.body, 'List-Unsubscribe=One-Click', '307 keeps the method and the body');
  });

  it('turns the POST into a GET without a body after 301, 302 and 303', async (t) => {
    if (skipped(t)) return;
    for (const status of [301, 302, 303]) {
      const server = await start((_request, respond, index) => {
        if (index === 0) respond(status, { location: '/done' });
        else respond(200);
      });
      const outcome = await postOneClick(`https://unsub.example.test:${server.port}/start`, local(server.port));
      assert.equal(outcome.ok, true, String(status));
      assert.equal(server.seen[1]?.method, 'GET', String(status));
      assert.equal(server.seen[1]?.url, '/done');
      assert.equal(server.seen[1]?.body, '');
      assert.equal(server.seen[1]?.headers['content-type'], undefined);
    }
  });

  it('refuses a redirect to a private address, an IP literal or plain http, and stops after the first request', async (t) => {
    if (skipped(t)) return;
    const targets = (port: number): string[] => [`https://127.0.0.1:${port}/x`, `https://[::1]:${port}/x`, `http://next.example.test:${port}/x`, `https://internal.example.test:${port}/x`, 'https://169.254.169.254/latest/meta-data/', `https://user:pw@next.example.test:${port}/x`];
    for (const [index] of targets(0).entries()) {
      const server = await start((_request, respond) => { respond(302, { location: targets(server.port)[index] ?? '' }); });
      // The test host names resolve to loopback, which the test guard allows, except this one: it is "private".
      const options = local(server.port, { resolve: (host) => Promise.resolve(host === 'internal.example.test' ? ['10.0.0.5'] : ['127.0.0.1']), allowAddress: (address) => address === '127.0.0.1' });
      assert.deepEqual(await postOneClick(`https://unsub.example.test:${server.port}/start`, options), { ok: false, reason: 'blocked' }, targets(server.port)[index] ?? '');
      assert.equal(server.seen.length, 1, `redirect ${index} was followed`);
    }
  });

  it('follows at most two redirects', async (t) => {
    if (skipped(t)) return;
    const server = await start((_request, respond) => { respond(302, { location: `/again` }); });
    const outcome = await postOneClick(`https://unsub.example.test:${server.port}/start`, local(server.port));
    assert.deepEqual(outcome, { ok: false, reason: 'too_many_redirects', status: 302 });
    assert.equal(server.seen.length, 3);
  });

  it('gives up on a server that never answers, and on one that answers too slowly', async (t) => {
    if (skipped(t)) return;
    const silent = await start(() => undefined);
    const started = Date.now();
    assert.deepEqual(await postOneClick(`https://unsub.example.test:${silent.port}/u`, local(silent.port, { idleTimeoutMs: 300 })), { ok: false, reason: 'timeout' });
    assert.ok(Date.now() - started < 2500);

    // A server that keeps the connection alive with a trickle of header bytes beats the idle timeout, but not the total one.
    const dripping = tls.createServer({ key, cert }, (socket) => {
      socket.on('error', () => undefined);
      socket.write('HTTP/1.1 200 OK\r\n');
      const timer = setInterval(() => socket.write('X-Slow: 1\r\n'), 40);
      socket.on('close', () => { clearInterval(timer); });
    });
    await new Promise<void>((resolve) => dripping.listen(0, '127.0.0.1', resolve));
    servers.push(dripping);
    const port = (dripping.address() as AddressInfo).port;
    const slow = Date.now();
    assert.deepEqual(await postOneClick(`https://unsub.example.test:${port}/u`, local(port, { idleTimeoutMs: 2000, totalTimeoutMs: 500 })), { ok: false, reason: 'timeout' });
    assert.ok(Date.now() - slow < 2000);
  });

  it('refuses an oversized response header and never reads a response body', async (t) => {
    if (skipped(t)) return;
    const huge = tls.createServer({ key, cert }, (socket) => {
      socket.on('error', () => undefined);
      socket.write(`HTTP/1.1 200 OK\r\nX-Big: ${'a'.repeat(200_000)}\r\n\r\n`);
    });
    await new Promise<void>((resolve) => huge.listen(0, '127.0.0.1', resolve));
    servers.push(huge);
    const hugePort = (huge.address() as AddressInfo).port;
    assert.equal((await postOneClick(`https://unsub.example.test:${hugePort}/u`, local(hugePort))).ok, false);

    // An endless body: the answer is the status line, and the connection is dropped without reading it.
    let socketClosed = false;
    const endless = tls.createServer({ key, cert }, (socket) => {
      socket.on('error', () => undefined);
      socket.on('close', () => {
        socketClosed = true;
      });
      socket.write('HTTP/1.1 200 OK\r\nContent-Length: 999999999\r\n\r\n');
      const timer = setInterval(() => socket.write('x'.repeat(1024)), 5);
      socket.on('close', () => { clearInterval(timer); });
    });
    await new Promise<void>((resolve) => endless.listen(0, '127.0.0.1', resolve));
    servers.push(endless);
    const endlessPort = (endless.address() as AddressInfo).port;
    assert.equal((await postOneClick(`https://unsub.example.test:${endlessPort}/u`, local(endlessPort))).ok, true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(socketClosed, true);
  });

  it('verifies the certificate: an untrusted one, or one for another name, is refused', async (t) => {
    if (skipped(t)) return;
    const server = await start((_request, respond) => { respond(200); });
    assert.deepEqual(await postOneClick(`https://unsub.example.test:${server.port}/u`, local(server.port, {}, false)), { ok: false, reason: 'tls' });
    assert.deepEqual(await postOneClick(`https://wrong.example.test:${server.port}/u`, local(server.port)), { ok: false, reason: 'tls' });
    assert.equal(server.seen.length, 0, 'no request was sent over an unverified connection');
  });
});

describe('name lookups', () => {
  it('never run more at once than the limit, and a lookup that hangs keeps its slot until it ends', async () => {
    const gates: (() => void)[] = [];
    let running = 0;
    let peak = 0;
    const lookup = limitConcurrency((host: string) => {
      running += 1;
      peak = Math.max(peak, running);
      return new Promise<string>((resolve) => {
        gates.push(() => {
          running -= 1;
          resolve(host);
        });
      });
    }, 2);
    const results = ['a', 'b', 'c', 'd', 'e'].map((host) => lookup(host));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(gates.length, 2, 'only two started');
    for (let released = 0; released < 5; released += 1) {
      gates[released]?.();
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.deepEqual(await Promise.all(results), ['a', 'b', 'c', 'd', 'e']);
    assert.equal(peak, 2);
  });

  it('frees the slot when a lookup fails', async () => {
    const lookup = limitConcurrency((host: string) => (host === 'bad' ? Promise.reject(new Error('nope')) : Promise.resolve(host)), 1);
    await assert.rejects(lookup('bad'), /nope/);
    assert.equal(await lookup('good'), 'good');
  });
});
