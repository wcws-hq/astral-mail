import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { csrfToken } from '../server/csrf.ts';
import type { Session } from '../server/sessions.ts';
import type { PostOutcome } from '../server/unsubscribe-net.ts';
import { messageSourcePath, registerUnsubscribeRoutes } from '../server/unsubscribe.ts';
import { GOOD_USER, SECRET, signIn, startApp, type TestApp } from './helpers.ts';

const SEGMENTS = ['0', 'folderINBOX', '12'];
const SOURCE_PATH = '/SOGo/so/alice%40example.test/Mail/0/folderINBOX/12/viewsource';

const source = (headers: string[]): string => `From: News &lt;news@sender.example&gt;\r\n${headers.join('\r\n')}\r\nSubject: Weekly\r\n\r\nBody\r\n`;
const ONE_CLICK = source(['List-Unsubscribe: &lt;https://sender.example/u/1?a=1&amp;b=2&gt;, &lt;mailto:unsub@sender.example?subject=stop&gt;', 'List-Unsubscribe-Post: List-Unsubscribe=One-Click']);

describe('message addresses', () => {
  it('maps exactly one message to its viewsource path and nothing else', () => {
    assert.equal(messageSourcePath(SEGMENTS, GOOD_USER), SOURCE_PATH);
    assert.equal(messageSourcePath(['1', 'folderProjects', 'folderMy_SP_Team', '7'], GOOD_USER), '/SOGo/so/alice%40example.test/Mail/1/folderProjects/folderMy_SP_Team/7/viewsource');
  });

  it('refuses anything that is not account, folder segments and a numeric uid', () => {
    const bad: string[][] = [
      [], ['0'], ['0', '12'], ['0', 'INBOX', '12'], ['abc', 'folderINBOX', '12'], ['0', 'folderINBOX', 'x'], ['0', 'folderINBOX', '12/../../Calendar'],
      ['0', 'folderINBOX', '..', '12'], ['0', 'folderINBOX', '12', 'viewsource'], ['0', 'folderINBOX', '12', '2'], ['0', ...Array<string>(9).fill('folderA'), '12'],
      ['0', 'folder', '12'], ['0', `folder${'a'.repeat(300)}`, '12'], ['0', 'folderINBOX', '1234567890123'],
    ];
    for (const segments of bad) assert.equal(messageSourcePath(segments, GOOD_USER), undefined, JSON.stringify(segments));
  });
});

describe('inspect through the real app', () => {
  let test: TestApp;
  let auth: { cookie: string; csrf: string };
  let current = ONE_CLICK;
  let status = 200;
  before(async () => {
    test = await startApp({}, { hook: ({ path }) => (path.endsWith('/viewsource') ? { status, type: 'text/plain; charset=utf-8', body: current } : undefined) });
    auth = await signIn(test);
  });
  after(async () => {
    await test.close();
  });

  const post = (url: string, payload: unknown, headers: Record<string, string> = { cookie: auth.cookie, 'x-csrf-token': auth.csrf }) => test.app.inject({ method: 'POST', url, headers, payload: payload as object });

  it('needs a session and the CSRF token', async () => {
    assert.equal((await post('/api/unsubscribe/inspect', { segments: SEGMENTS }, {})).statusCode, 401);
    assert.equal((await post('/api/unsubscribe/inspect', { segments: SEGMENTS }, { cookie: auth.cookie })).statusCode, 403);
    assert.equal((await post('/api/unsubscribe/perform', { segments: SEGMENTS }, {})).statusCode, 401);
    assert.equal((await post('/api/unsubscribe/perform', { segments: SEGMENTS }, { cookie: auth.cookie })).statusCode, 403);
    const forged = { cookie: auth.cookie, 'x-csrf-token': csrfToken(SECRET, 'another-session') };
    assert.equal((await post('/api/unsubscribe/inspect', { segments: SEGMENTS }, forged)).statusCode, 403);
  });

  it('reads the message from SOGo with the caller\'s session and reports what it offers, without the one-click address', async () => {
    current = ONE_CLICK;
    const before = test.upstream.seen.length;
    const response = await post('/api/unsubscribe/inspect', { segments: SEGMENTS });
    assert.equal(response.statusCode, 200);
    const { unsubscribe } = response.json<{ unsubscribe: { oneClick: { host: string }; mailto: { to: string[]; subject: string }; web: { url: string } } }>();
    assert.deepEqual(unsubscribe.oneClick, { host: 'sender.example' });
    assert.deepEqual(unsubscribe.mailto.to, ['unsub@sender.example']);
    assert.equal(unsubscribe.mailto.subject, 'stop');
    assert.equal(unsubscribe.web.url, 'https://sender.example/u/1?a=1&b=2', 'HTML escaping from SOGo is undone once');
    const request = test.upstream.seen.slice(before).find((entry) => entry.path.endsWith('/viewsource'));
    assert.equal(request?.path, SOURCE_PATH);
    assert.match(request?.cookie ?? '', /MCSESSID=/);
    assert.equal(response.headers['cache-control'], 'no-store');
  });

  it('answers null for a message without a usable header, and does not mistake a body line for a header', async () => {
    current = source([]).replace('Body', 'List-Unsubscribe: &lt;https://evil.example/u&gt;');
    assert.deepEqual((await post('/api/unsubscribe/inspect', { segments: SEGMENTS })).json(), { unsubscribe: null });
  });

  it('only reads the start of a huge message', async () => {
    current = `${ONE_CLICK.replace('\r\nBody\r\n', '\r\n')}${'x'.repeat(6 * 1024 * 1024)}`;
    const response = await post('/api/unsubscribe/inspect', { segments: SEGMENTS });
    assert.equal(response.statusCode, 200);
    assert.ok(response.json<{ unsubscribe: unknown }>().unsubscribe);
  });

  it('rejects malformed bodies and addresses outside one message', async () => {
    for (const payload of [{}, { segments: [] }, { segments: ['0', 'INBOX', '1'] }, { segments: SEGMENTS, url: 'https://evil.example/' }, { url: 'https://evil.example/' }, { segments: 'x' }]) {
      const response = await post('/api/unsubscribe/inspect', payload);
      assert.equal(response.statusCode, 400, JSON.stringify(payload));
    }
  });

  it('reports a missing message and an unavailable mail server in plain words', async () => {
    status = 404;
    assert.equal((await post('/api/unsubscribe/inspect', { segments: SEGMENTS })).statusCode, 404);
    status = 500;
    const failed = await post('/api/unsubscribe/inspect', { segments: SEGMENTS });
    assert.equal(failed.statusCode, 502);
    assert.equal(failed.json<{ message: string }>().message, 'The mail server did not respond.');
    status = 200;
  });

  it('refuses to unsubscribe when the message has no one-click method', async () => {
    current = source(['List-Unsubscribe: &lt;https://sender.example/u/1&gt;']);
    const response = await post('/api/unsubscribe/perform', { segments: SEGMENTS });
    assert.equal(response.statusCode, 409);
    assert.equal(response.json<{ error: string }>().error, 'no_one_click');
  });

  it('fails without a network request when the header points at an address the server must not contact', async () => {
    current = source(['List-Unsubscribe: &lt;https://127.0.0.1/u&gt;', 'List-Unsubscribe-Post: List-Unsubscribe=One-Click']);
    assert.equal((await post('/api/unsubscribe/perform', { segments: SEGMENTS })).statusCode, 409);
    current = source(['List-Unsubscribe: &lt;https://sender.example:8443/u&gt;', 'List-Unsubscribe-Post: List-Unsubscribe=One-Click']);
    assert.equal((await post('/api/unsubscribe/perform', { segments: SEGMENTS })).statusCode, 409);
  });

  it('ends the session when SOGo no longer accepts it', async () => {
    const other = await signIn(test);
    status = 401;
    const response = await post('/api/unsubscribe/inspect', { segments: SEGMENTS }, { cookie: other.cookie, 'x-csrf-token': other.csrf });
    assert.equal(response.statusCode, 401);
    assert.equal(response.json<{ error: string }>().error, 'session_expired');
    status = 200;
    assert.equal((await post('/api/unsubscribe/inspect', { segments: SEGMENTS }, { cookie: other.cookie, 'x-csrf-token': other.csrf })).statusCode, 401);
  });
});

describe('perform with the outbound request replaced', () => {
  const sent: string[] = [];
  let apps: FastifyInstance[] = [];

  /** The routes on their own Fastify, with a fake session, SOGo and outbound request. */
  async function build(post: (url: string) => Promise<PostOutcome>, body = ONE_CLICK, now = () => 1_000_000): Promise<FastifyInstance> {
    const app = Fastify();
    const fakeSogo = { request: () => Promise.resolve(new Response(body, { status: 200 })) };
    const authorize = (req: FastifyRequest, reply: FastifyReply): Session | undefined => {
      const user = req.headers['x-user'];
      if (typeof user !== 'string') {
        void reply.code(401).send({ error: 'unauthenticated' });
        return undefined;
      }
      return { username: user, displayName: user, cookies: new Map() } as unknown as Session;
    };
    registerUnsubscribeRoutes({
      app,
      sogo: fakeSogo,
      authorize,
      apiError: (error, message, requestId) => ({ error, message, requestId }),
      endSession: (_req, reply) => reply.code(401).send({ error: 'session_expired' }),
      post: (url) => {
        sent.push(url);
        return post(url);
      },
      now,
    });
    await app.ready();
    apps.push(app);
    return app;
  }

  const perform = (app: FastifyInstance, user = GOOD_USER) => app.inject({ method: 'POST', url: '/api/unsubscribe/perform', headers: { 'x-user': user }, payload: { segments: SEGMENTS } });

  before(() => {
    sent.length = 0;
  });
  after(async () => {
    for (const app of apps) await app.close();
    apps = [];
  });

  it('posts to the URL taken from the message header, never to anything the browser supplies', async () => {
    sent.length = 0;
    const app = await build(() => Promise.resolve({ ok: true, status: 200 }));
    const response = await app.inject({ method: 'POST', url: '/api/unsubscribe/perform', headers: { 'x-user': GOOD_USER }, payload: { segments: SEGMENTS, url: 'https://evil.example/' } });
    assert.equal(response.statusCode, 400, 'an extra url field is refused');
    assert.deepEqual(sent, []);
    const ok = await perform(app);
    assert.deepEqual(ok.json(), { done: true });
    assert.deepEqual(sent, ['https://sender.example/u/1?a=1&b=2']);
  });

  it('answers a failed request with one generic message, whatever the reason', async () => {
    const reasons = ['blocked', 'dns', 'connect', 'timeout', 'status', 'tls', 'too_many_redirects', 'invalid'] as const;
    for (const reason of reasons) {
      const app = await build(() => Promise.resolve({ ok: false, reason }));
      const response = await perform(app);
      assert.equal(response.statusCode, 502, reason);
      const body = response.json<{ error: string; message: string }>();
      assert.equal(body.error, 'unsubscribe_failed');
      assert.equal(body.message, 'The sender did not accept the unsubscribe request.');
      assert.equal(response.body.includes(reason), false, `${reason} must not leak`);
      assert.equal(response.body.includes('sender.example'), false);
    }
  });

  it('limits how often one person can ask, and does not count other people against them', async () => {
    let clock = 1_000_000;
    const app = await build(() => Promise.resolve({ ok: true, status: 200 }), ONE_CLICK, () => clock);
    for (let index = 0; index < 15; index += 1) assert.equal((await perform(app)).statusCode, 200, String(index));
    assert.equal((await perform(app)).statusCode, 429);
    assert.equal((await perform(app, 'bob@example.test')).statusCode, 200);
    clock += 11 * 60_000;
    assert.equal((await perform(app)).statusCode, 200, 'the window has passed');
  });

  it('runs at most two requests at a time for one person, and eight overall', async () => {
    const releases: (() => void)[] = [];
    const app = await build(() => new Promise<PostOutcome>((resolve) => releases.push(() => { resolve({ ok: true, status: 200 }); })));
    const first = [perform(app), perform(app), perform(app)];
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(releases.length, 2);
    assert.equal((await first[2])?.statusCode, 429);
    for (const release of releases.splice(0)) release();
    assert.deepEqual((await Promise.all(first.slice(0, 2))).map((response) => response.statusCode), [200, 200]);

    const many = await build(() => new Promise<PostOutcome>((resolve) => releases.push(() => { resolve({ ok: true, status: 200 }); })));
    const users = Array.from({ length: 10 }, (_, index) => `user${index}@example.test`);
    const running = users.map((user) => perform(many, user));
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(releases.length, 8);
    const rejected = await Promise.all([running[8], running[9]]);
    assert.deepEqual(rejected.map((response) => response?.statusCode), [429, 429]);
    for (const release of releases.splice(0)) release();
    await Promise.all(running);
  });
});
