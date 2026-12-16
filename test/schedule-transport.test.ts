import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { afterEach, describe, it } from 'node:test';
import { ImapFlowFiler, ImapFailure } from '../server/schedule-imap.ts';
import { classifySmtpError, NodemailerTransport, SmtpFailure, type OutgoingMessage, type SmtpFailureKind } from '../server/schedule-smtp.ts';
import { startFakeImap, startFakeSmtp, type FakeImap, type FakeSmtp, type FakeSmtpOptions } from '../dev/fake-mail.ts';

const USER = 'alice@example.test';
const PASSWORD = 'app password "with" \\ odd chars';
const RAW = Buffer.from('From: alice@example.test\r\nTo: bob@example.test\r\nSubject: Hello\r\n\r\nLine one\r\n.Starts with a dot\r\nLast line\r\n');

const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

async function smtp(options: Partial<FakeSmtpOptions> = {}): Promise<FakeSmtp> {
  const server = await startFakeSmtp({ users: { [USER]: PASSWORD }, ...options });
  stops.push(() => server.close());
  return server;
}

function transport(port: number, security: 'none' | 'starttls' | 'implicit' = 'none'): NodemailerTransport {
  return new NodemailerTransport({ host: '127.0.0.1', port, security, rejectUnauthorized: true, connectTimeoutMs: 1500, idleTimeoutMs: 1500 });
}

const message = (overrides: Partial<OutgoingMessage> = {}): OutgoingMessage => ({
  user: USER,
  password: PASSWORD,
  from: 'alice@example.test',
  recipients: ['bob@example.test'],
  raw: RAW,
  ...overrides,
});

async function failure(promise: Promise<unknown>): Promise<SmtpFailure> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof SmtpFailure, `unexpected error ${String(error)}`);
    return error;
  }
  throw new assert.AssertionError({ message: 'expected a failure' });
}

describe('SMTP submission', () => {
  it('logs in and delivers the message exactly as given, with the right envelope', async () => {
    const server = await smtp();
    const result = await transport(server.port).send(message({ recipients: ['bob@example.test', 'cara@example.test'] }));
    assert.deepEqual(result, { refused: [] });
    assert.equal(server.deliveries.length, 1);
    const [delivery] = server.deliveries;
    assert.equal(delivery?.user, USER);
    assert.equal(delivery?.from, 'alice@example.test');
    assert.deepEqual(delivery?.recipients, ['bob@example.test', 'cara@example.test']);
    assert.equal(delivery?.data, RAW.toString().replace(/\r\n$/, ''), 'the body arrives unchanged, dot lines included');
  });

  it('only checks the login when verifying: nothing is sent', async () => {
    const server = await smtp();
    await transport(server.port).verify(USER, PASSWORD);
    assert.deepEqual(server.authAttempts, [`${USER}:accepted`]);
    assert.equal(server.deliveries.length, 0);
    const wrong = await failure(transport(server.port).verify(USER, 'not it'));
    assert.equal(wrong.kind, 'auth');
    assert.equal(wrong.code, 535);
    assert.equal(server.deliveries.length, 0);
  });

  it('reports a refused app password as auth and sends nothing', async () => {
    const server = await smtp();
    const failed = await failure(transport(server.port).send(message({ password: 'revoked' })));
    assert.equal(failed.kind, 'auth');
    assert.doesNotMatch(failed.message, /revoked/);
    assert.equal(server.deliveries.length, 0);
  });

  it('classifies what went wrong', async () => {
    const cases: { name: string; options: Partial<FakeSmtpOptions>; kind: SmtpFailureKind; code?: number }[] = [
      { name: 'greylisting', options: { onRecipient: () => '450 4.7.1 greylisted, try later' }, kind: 'unreachable', code: 450 },
      { name: 'unknown recipient', options: { onRecipient: () => '550 5.1.1 no such user' }, kind: 'rejected', code: 550 },
      { name: 'refused after the transfer', options: { onData: () => '554 5.7.1 spam detected' }, kind: 'rejected', code: 554 },
      { name: 'temporary refusal after the transfer', options: { onData: () => '451 4.3.0 try later' }, kind: 'rejected', code: 451 },
      { name: 'connection lost after the transfer', options: { onData: () => 'drop' }, kind: 'unsure' },
      { name: 'connection lost as the transfer starts', options: { dropAtData: true }, kind: 'unsure' },
    ];
    for (const { name, options, kind, code } of cases) {
      const server = await smtp(options);
      const failed = await failure(transport(server.port).send(message()));
      assert.equal(failed.kind, kind, name);
      if (code !== undefined) assert.equal(failed.code, code, name);
      assert.equal(server.deliveries.length, 0, name);
    }
  });

  it('treats a refused connection and silence as safe to retry', async () => {
    const closed = net.createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const { port } = closed.address() as net.AddressInfo;
    await new Promise<void>((resolve) => {
      closed.close(() => {
        resolve();
      });
    });
    assert.equal((await failure(transport(port).send(message()))).kind, 'unreachable');

    const mute = net.createServer(() => undefined);
    await new Promise<void>((resolve) => mute.listen(0, '127.0.0.1', resolve));
    stops.push(
      () =>
        new Promise<void>((resolve) => {
          mute.close(() => {
            resolve();
          });
        }),
    );
    const quiet = new NodemailerTransport({ host: '127.0.0.1', port: (mute.address() as net.AddressInfo).port, security: 'none', rejectUnauthorized: true, connectTimeoutMs: 200 });
    const started = Date.now();
    assert.equal((await failure(quiet.send(message()))).kind, 'unreachable');
    assert.ok(Date.now() - started < 3000, 'gave up quickly');
  });

  it('reports the recipients the server refused when it took the message for the others', async () => {
    const server = await smtp({ onRecipient: (address) => (address.startsWith('cara@') ? '550 5.1.1 no such user' : undefined) });
    const result = await transport(server.port).send(message({ recipients: ['bob@example.test', 'cara@example.test'] }));
    assert.deepEqual(result.refused, ['cara@example.test']);
    assert.deepEqual(server.deliveries[0]?.recipients, ['bob@example.test']);
  });

  it('never sends the password over a connection that is not encrypted', async () => {
    for (const advertise of [false, true]) {
      const server = await smtp({ advertiseStartTls: advertise });
      const failed = await failure(transport(server.port, 'starttls').send(message()));
      assert.equal(failed.kind, 'rejected', `advertised: ${advertise}`);
      assert.deepEqual(server.authAttempts, [], 'no login was attempted');
      assert.equal(server.deliveries.length, 0);
    }
  });

  it('does not talk plain SMTP to a port that expects TLS from the first byte', async () => {
    const server = await smtp();
    const failed = await failure(transport(server.port, 'implicit').send(message()));
    assert.notEqual(failed.kind, 'unsure');
    assert.deepEqual(server.authAttempts, []);
  });
});

describe('classifySmtpError', () => {
  it('only calls a failure unsure once the message was being transferred', () => {
    const lost = { code: 'ECONNECTION', command: 'CONN' };
    assert.equal(classifySmtpError(lost, false).kind, 'unreachable');
    assert.equal(classifySmtpError(lost, true).kind, 'unsure');
    assert.equal(classifySmtpError(new Error('boom'), false).kind, 'unreachable');
    assert.equal(classifySmtpError('weird', true).kind, 'unsure');
    assert.equal(classifySmtpError(undefined, true).kind, 'unsure');
  });

  it('keeps server text to one clean line', () => {
    const failed = classifySmtpError({ code: 'EENVELOPE', responseCode: 550, response: '550-5.1.1 No such user\u0007 <x@example.test>\n550 second line' }, false);
    assert.equal(failed.kind, 'rejected');
    // eslint-disable-next-line no-control-regex -- the point of the test is that control characters are gone
    assert.doesNotMatch(failed.message, /\n|\u0007|second line/);
    assert.match(failed.message, /5\.1\.1 No such user/);
    assert.ok(classifySmtpError({ responseCode: 550, response: 'x'.repeat(5000) }, false).message.length < 300);
  });

  it('treats a TLS problem as final and an auth problem as auth', () => {
    assert.equal(classifySmtpError({ code: 'ETLS', command: 'STARTTLS', responseCode: 502 }, false).kind, 'rejected');
    assert.equal(classifySmtpError({ code: 'EAUTH', command: 'AUTH PLAIN', responseCode: 535 }, false).kind, 'auth');
    assert.equal(classifySmtpError({ code: 'EAUTH', responseCode: 454 }, false).kind, 'auth');
  });
});

describe('IMAP sent copy', () => {
  async function imap(options: { dropAtAppend?: boolean } = {}): Promise<FakeImap> {
    const server = await startFakeImap({ users: { [USER]: PASSWORD }, folders: ['INBOX', 'Sent', 'Sent Items'], ...options });
    stops.push(() => server.close());
    return server;
  }
  const filer = (port: number, security: 'none' | 'starttls' = 'none') => new ImapFlowFiler({ host: '127.0.0.1', port, security, rejectUnauthorized: true, connectTimeoutMs: 1500, idleTimeoutMs: 1500 });

  it('files the message in the named folder, marked as read', async () => {
    const server = await imap();
    await filer(server.port).append({ user: USER, password: PASSWORD, folder: 'Sent Items', raw: RAW, date: new Date() });
    assert.equal(server.appends.length, 1);
    assert.equal(server.appends[0]?.user, USER);
    assert.equal(server.appends[0]?.folder, 'Sent Items');
    assert.equal(server.appends[0]?.flags, '\\Seen');
    assert.equal(server.appends[0]?.raw, RAW.toString());
  });

  it('verifies the login without filing anything', async () => {
    const server = await imap();
    await filer(server.port).verify(USER, PASSWORD);
    assert.deepEqual(server.authAttempts, [`${USER}:accepted`]);
    assert.equal(server.appends.length, 0);
    await assert.rejects(filer(server.port).verify(USER, 'wrong'), (error: unknown) => error instanceof ImapFailure && error.kind === 'auth');
  });

  it('reports a missing folder and a lost connection as plain failures', async () => {
    const server = await imap();
    await assert.rejects(filer(server.port).append({ user: USER, password: PASSWORD, folder: 'Nope', raw: RAW, date: new Date() }), (error: unknown) => error instanceof ImapFailure && error.kind === 'failed');
    const dropping = await imap({ dropAtAppend: true });
    await assert.rejects(filer(dropping.port).append({ user: USER, password: PASSWORD, folder: 'Sent', raw: RAW, date: new Date() }), ImapFailure);
    assert.equal(dropping.appends.length, 0);
  });

  it('never logs in over a connection that is not encrypted', async () => {
    const server = await imap();
    await assert.rejects(filer(server.port, 'starttls').verify(USER, PASSWORD), ImapFailure);
    assert.deepEqual(server.authAttempts, []);
  });

  it('does not put the password in its errors', async () => {
    const server = await imap();
    try {
      await filer(server.port).verify(USER, 'hunter2-wrong');
      assert.fail('should have failed');
    } catch (error) {
      assert.doesNotMatch(String(error), /hunter2/);
    }
  });
});

describe('TLS certificate checks', () => {
  async function certificate(): Promise<{ key: string; cert: string } | undefined> {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'schedule-tls-'));
    stops.push(() => rm(directory, { recursive: true, force: true }));
    try {
      execFileSync(
        'openssl',
        ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', 'key.pem', '-out', 'cert.pem'],
        { cwd: directory, stdio: 'ignore' },
      );
      return { key: await readFile(path.join(directory, 'key.pem'), 'utf8'), cert: await readFile(path.join(directory, 'cert.pem'), 'utf8') };
    } catch {
      return undefined;
    }
  }

  it('refuses a server certificate it cannot verify, before logging in, unless the development escape hatch is on', async (t) => {
    const pair = await certificate();
    if (!pair) {
      t.skip('openssl is not available');
      return;
    }
    const server = await smtp({ implicitTls: pair });
    const strict = new NodemailerTransport({ host: '127.0.0.1', port: server.port, security: 'implicit', rejectUnauthorized: true, connectTimeoutMs: 2000, idleTimeoutMs: 2000 });
    const failed = await failure(strict.send(message()));
    assert.notEqual(failed.kind, 'unsure');
    assert.deepEqual(server.authAttempts, [], 'the password never reached an unverified server');
    assert.equal(server.deliveries.length, 0);

    const lax = new NodemailerTransport({ host: '127.0.0.1', port: server.port, security: 'implicit', rejectUnauthorized: false, connectTimeoutMs: 2000, idleTimeoutMs: 2000 });
    assert.deepEqual(await lax.send(message()), { refused: [] });
    assert.equal(server.deliveries.length, 1);
  });
});
