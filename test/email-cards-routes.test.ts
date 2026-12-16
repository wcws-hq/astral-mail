import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { csrfToken } from '../server/csrf.ts';
import { UserCache } from '../server/email-cards/cache.ts';
import type { ImageOutcome } from '../server/email-cards/image-fetch.ts';
import { imageProxyPath, verifyImageToken } from '../server/email-cards/image-sign.ts';
import type { Card } from '../server/email-cards/model.ts';
import { registerCardRoutes } from '../server/email-cards/routes.ts';
import type { Session } from '../server/sessions.ts';
import { messageSourcePath } from '../server/unsubscribe.ts';
import { GOOD_USER, NAMELESS_USER, SECRET, signIn, startApp, type TestApp } from './helpers.ts';
import { loadFixture } from './fixtures/email-cards/load.ts';

const SEGMENTS = ['0', 'folderINBOX', '12'];
const NOW = Date.parse('2026-11-14T12:00:00Z');
const EXPORT_PATH = (user: string): string => `/SOGo/so/${encodeURIComponent(user)}/Mail/0/folderINBOX/12/export`;
const ORDER = loadFixture('order-jsonld.eml', NOW);
const INVITE = loadFixture('invite-request.eml', NOW);
const cardsIn = (body: string): Card[] => (JSON.parse(body) as { cards: Card[] }).cards;

describe('message addresses for the export action', () => {
  it('maps exactly one message to its export path and refuses everything else, like the unsubscribe routes', () => {
    assert.equal(messageSourcePath(SEGMENTS, GOOD_USER, 'export'), EXPORT_PATH(GOOD_USER));
    for (const segments of [[], ['0'], ['0', 'INBOX', '12'], ['x', 'folderINBOX', '12'], ['0', 'folderINBOX', '12/../x'], ['0', 'folderINBOX', '..', '12'], ['0', 'folderINBOX', '12', 'export']]) {
      assert.equal(messageSourcePath(segments, GOOD_USER, 'export'), undefined, JSON.stringify(segments));
    }
  });
});

describe('POST /api/cards through the real app', () => {
  let test: TestApp;
  let alice: { cookie: string; csrf: string };
  let plain: { cookie: string; csrf: string };
  const sources = new Map<string, { status: number; body: string }>();

  before(async () => {
    test = await startApp({}, { hook: ({ path }) => (path.endsWith('/export') ? { status: sources.get(path)?.status ?? 404, type: 'message/rfc822', body: sources.get(path)?.body ?? '' } : undefined) });
    alice = await signIn(test);
    plain = await signIn(test, NAMELESS_USER);
  });
  after(async () => {
    await test.close();
  });

  const post = (payload: unknown, auth: { cookie?: string; csrf?: string } | undefined = alice) =>
    test.app.inject({ method: 'POST', url: '/api/cards', headers: { ...(auth?.cookie ? { cookie: auth.cookie } : {}), ...(auth?.csrf ? { 'x-csrf-token': auth.csrf } : {}) }, payload: payload as object });
  const exportCalls = (): number => test.upstream.seen.filter((entry) => entry.path.endsWith('/export')).length;

  it('needs a session and the CSRF token, and a forged token is refused', async () => {
    assert.equal((await post({ segments: SEGMENTS }, {})).statusCode, 401);
    assert.equal((await post({ segments: SEGMENTS }, { cookie: alice.cookie })).statusCode, 403);
    assert.equal((await post({ segments: SEGMENTS }, { cookie: alice.cookie, csrf: csrfToken(SECRET, 'another-session') })).statusCode, 403);
    const crossSite = await test.app.inject({ method: 'POST', url: '/api/cards', headers: { cookie: alice.cookie, 'x-csrf-token': alice.csrf, 'sec-fetch-site': 'cross-site' }, payload: { segments: SEGMENTS } });
    assert.equal(crossSite.statusCode, 403);
  });

  it('refuses a path that is not exactly one message of the user, and any extra field', async () => {
    const bad: unknown[] = [{}, { segments: [] }, { segments: ['0', 'INBOX', '12'] }, { segments: ['0', 'folderINBOX', '12/../../Calendar'] }, { segments: ['../x', 'folderINBOX', '12'] }, { segments: SEGMENTS, url: 'https://evil.example/' }, { segments: 'x' }, { segments: ['0', ...Array<string>(9).fill('folderA'), '12'] }];
    const before = exportCalls();
    for (const payload of bad) assert.equal((await post(payload)).statusCode, 400, JSON.stringify(payload));
    assert.equal(exportCalls(), before, 'nothing was fetched from SOGo');
  });

  it('reads the message through the caller\'s own SOGo session and answers only the card model', async () => {
    sources.set(EXPORT_PATH(GOOD_USER), { status: 200, body: ORDER });
    const before = test.upstream.seen.length;
    const response = await post({ segments: SEGMENTS });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['cache-control'], 'no-store');
    const cards = cardsIn(response.body);
    assert.equal(cards.length, 1);
    assert.equal(cards[0]?.type, 'order');
    assert.equal(cards[0]?.title, 'Northwind Store');
    assert.match(cards[0]?.image ?? '', /^\/api\/cards\/image\?u=[\w-]+&s=[\w-]{43}$/, 'the image is the signed proxy path, not the sender address');
    assert.doesNotMatch(response.body, /cdn\.northwind\.example/, 'the sender image address never reaches the browser');
    assert.doesNotMatch(response.body, /<script|<html|ld\+json/i, 'no raw markup leaves the server');
    const request = test.upstream.seen.slice(before).find((entry) => entry.path.endsWith('/export'));
    assert.equal(request?.path, EXPORT_PATH(GOOD_USER));
    assert.match(request?.cookie ?? '', /MCSESSID=/);
  });

  it('keeps the cards per user: a second user never gets the first user\'s cards, and each is cached separately', async () => {
    sources.set(EXPORT_PATH(GOOD_USER), { status: 200, body: ORDER });
    sources.set(EXPORT_PATH(NAMELESS_USER), { status: 200, body: INVITE });
    const first = cardsIn((await post({ segments: SEGMENTS })).body);
    const second = cardsIn((await post({ segments: SEGMENTS }, plain)).body);
    assert.deepEqual(first.map((card) => card.type), ['order']);
    assert.deepEqual(second.map((card) => card.type), ['calendar']);
    const calls = exportCalls();
    assert.deepEqual(cardsIn((await post({ segments: SEGMENTS })).body).map((card) => card.type), ['order']);
    assert.deepEqual(cardsIn((await post({ segments: SEGMENTS }, plain)).body).map((card) => card.type), ['calendar']);
    assert.equal(exportCalls(), calls, 'both answers came from the cache');
  });

  it('marks the signed-in user among the attendees using that user\'s own address', async () => {
    sources.set(EXPORT_PATH(GOOD_USER).replace('/12/', '/14/'), { status: 200, body: INVITE.replaceAll('demo@example.test', GOOD_USER) });
    const mine = cardsIn((await post({ segments: ['0', 'folderINBOX', '14'] })).body)[0];
    const attendees = (mine?.data as { attendees: { email: string; self: boolean }[] }).attendees;
    assert.deepEqual(attendees.filter((person) => person.self).map((person) => person.email), [GOOD_USER]);
  });

  it('answers an empty list for a message without markup, and remembers it', async () => {
    sources.set(EXPORT_PATH(GOOD_USER).replace('/12/', '/15/'), { status: 200, body: 'From: a@b.example\r\nSubject: hi\r\n\r\nhello' });
    const first = await post({ segments: ['0', 'folderINBOX', '15'] });
    assert.deepEqual(first.json(), { cards: [] });
    const calls = exportCalls();
    await post({ segments: ['0', 'folderINBOX', '15'] });
    assert.equal(exportCalls(), calls);
  });

  it('reads only the first 8 MB of a huge message and still answers', async () => {
    const filler = `\r\n${'x'.repeat(10 * 1024 * 1024)}`;
    sources.set(EXPORT_PATH(GOOD_USER).replace('/12/', '/16/'), { status: 200, body: `${ORDER}${filler}` });
    const response = await post({ segments: ['0', 'folderINBOX', '16'] });
    assert.equal(response.statusCode, 200);
    assert.equal(cardsIn(response.body).length, 1);
  });

  it('reports a missing message and an unavailable mail server in plain words, and does not cache a failure', async () => {
    const path = EXPORT_PATH(GOOD_USER).replace('/12/', '/17/');
    assert.equal((await post({ segments: ['0', 'folderINBOX', '17'] })).statusCode, 404);
    sources.set(path, { status: 500, body: '' });
    const failed = await post({ segments: ['0', 'folderINBOX', '17'] });
    assert.equal(failed.statusCode, 502);
    assert.equal(failed.json<{ message: string }>().message, 'The mail server did not respond.');
    sources.set(path, { status: 200, body: ORDER });
    assert.equal((await post({ segments: ['0', 'folderINBOX', '17'] })).statusCode, 200);
  });

  it('ends the session when SOGo no longer accepts it', async () => {
    const other = await signIn(test);
    sources.set(EXPORT_PATH(GOOD_USER).replace('/12/', '/18/'), { status: 401, body: '' });
    const response = await post({ segments: ['0', 'folderINBOX', '18'] }, other);
    assert.equal(response.statusCode, 401);
    assert.equal(response.json<{ error: string }>().error, 'session_expired');
    assert.equal((await post({ segments: SEGMENTS }, other)).statusCode, 401);
  });

  it('never fetches an image itself for a card, and the proxy refuses an unsigned or foreign address', async () => {
    const image = (query: string, auth: { cookie: string } = alice) => test.app.inject({ method: 'GET', url: `/api/cards/image?${query}`, headers: { cookie: auth.cookie } });
    const url = 'https://cdn.northwind.example/a.png';
    const good = imageProxyPath(SECRET, GOOD_USER, url);
    const query = good.slice(good.indexOf('?') + 1);
    assert.equal((await test.app.inject({ method: 'GET', url: good })).statusCode, 401, 'needs a session');
    assert.equal((await image('')).statusCode, 404);
    assert.equal((await image(`u=${Buffer.from(url).toString('base64url')}&s=${'A'.repeat(43)}`)).statusCode, 404, 'a bad signature');
    assert.equal((await image(query, plain)).statusCode, 404, 'a signature made for another user is worthless');
    const forged = imageProxyPath(SECRET, GOOD_USER, 'https://127.0.0.1/a.png');
    const refused = await image(forged.slice(forged.indexOf('?') + 1));
    assert.equal(refused.statusCode, 502, 'a signed address the server must not contact is refused before any connection');
    assert.equal(refused.json<{ message: string }>().message, 'That image could not be loaded.');
    assert.equal((await image(`${query}&x=1`)).statusCode, 404, 'unknown query fields');
  });
});

describe('the routes on their own, with the outbound image request replaced', () => {
  let apps: FastifyInstance[] = [];
  const calls: string[] = [];

  async function build(options: { image?: (url: string) => Promise<ImageOutcome>; body?: string; now?: () => number; cache?: UserCache<readonly Card[]> } = {}): Promise<FastifyInstance> {
    const app = Fastify();
    const authorize = (req: FastifyRequest, reply: FastifyReply): Session | undefined => {
      const user = req.headers['x-user'];
      if (typeof user !== 'string') {
        void reply.code(401).send({ error: 'unauthenticated' });
        return undefined;
      }
      return { username: user, displayName: user, cookies: new Map() } as unknown as Session;
    };
    registerCardRoutes({
      app,
      sogo: { request: () => Promise.resolve(new Response(options.body ?? ORDER, { status: 200 })) },
      authorize,
      apiError: (error, message, requestId) => ({ error, message, requestId }),
      endSession: (_req, reply) => reply.code(401).send({ error: 'session_expired' }),
      secret: SECRET,
      fetchImage: (url) => {
        calls.push(url);
        return (options.image ?? (() => Promise.resolve({ ok: true as const, type: 'image/png' as const, body: Buffer.from([0x89, 0x50, 0x4e, 0x47]) })))(url);
      },
      ...(options.now ? { now: options.now } : {}),
      ...(options.cache ? { cache: options.cache } : {}),
    });
    await app.ready();
    apps.push(app);
    return app;
  }
  after(async () => {
    for (const app of apps) await app.close();
    apps = [];
  });

  const URL_ = 'https://cdn.example/a.png';
  const imageUrl = (user: string, url = URL_): string => imageProxyPath(SECRET, user, url);
  const getImage = (app: FastifyInstance, path: string, user = GOOD_USER) => app.inject({ method: 'GET', url: path, headers: { 'x-user': user } });

  it('serves a fetched image with the hardening headers and no cookie', async () => {
    const app = await build();
    const response = await getImage(app, imageUrl(GOOD_USER));
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['content-type'], 'image/png');
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
    assert.equal(response.headers['content-security-policy'], "default-src 'none'; sandbox");
    assert.equal(response.headers['cache-control'], 'private, max-age=86400');
    assert.equal(response.headers['cross-origin-resource-policy'], 'same-origin');
    assert.equal(response.headers['referrer-policy'], 'no-referrer');
    assert.equal(response.headers['set-cookie'], undefined);
    assert.deepEqual(calls.at(-1), URL_);
  });

  it('fetches exactly the signed address and nothing from the query it was not signed for', async () => {
    const app = await build();
    calls.length = 0;
    const path = imageUrl(GOOD_USER);
    const tampered = path.replace(/u=[\w-]+/, `u=${Buffer.from('https://evil.example/x.png').toString('base64url')}`);
    assert.equal((await getImage(app, tampered)).statusCode, 404);
    assert.deepEqual(calls, []);
    assert.equal((await getImage(app, path, 'bob@example.test')).statusCode, 404, 'another user cannot use it');
    assert.deepEqual(calls, []);
  });

  it('answers every fetch failure with one generic message', async () => {
    for (const reason of ['blocked', 'dns', 'connect', 'timeout', 'status', 'tls', 'type', 'too_large', 'too_many_redirects', 'invalid'] as const) {
      const app = await build({ image: () => Promise.resolve({ ok: false, reason }) });
      const response = await getImage(app, imageUrl(GOOD_USER));
      assert.equal(response.statusCode, 502, reason);
      assert.equal(response.body.includes(reason), false, `${reason} must not leak`);
      assert.equal(response.body.includes('cdn.example'), false);
    }
  });

  it('limits how many images one person may load per minute, without counting other people', async () => {
    let clock = 1_000_000;
    const app = await build({ now: () => clock });
    for (let index = 0; index < 400; index += 1) assert.equal((await getImage(app, imageUrl(GOOD_USER))).statusCode, 200, String(index));
    assert.equal((await getImage(app, imageUrl(GOOD_USER))).statusCode, 429);
    assert.equal((await getImage(app, imageUrl('bob@example.test'), 'bob@example.test')).statusCode, 200);
    clock += 61_000;
    assert.equal((await getImage(app, imageUrl(GOOD_USER))).statusCode, 200);
  });

  it('limits how many images one person has in flight at once', async () => {
    const release: (() => void)[] = [];
    const app = await build({
      image: () =>
        new Promise((resolve) => {
          release.push(() => {
            resolve({ ok: true, type: 'image/png', body: Buffer.from([1]) });
          });
        }),
    });
    const pending = Array.from({ length: 4 }, () => getImage(app, imageUrl(GOOD_USER)));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal((await getImage(app, imageUrl(GOOD_USER))).statusCode, 429);
    for (const done of release) done();
    assert.ok((await Promise.all(pending)).every((response) => response.statusCode === 200));
  });

  it('limits how often one person may ask for cards, and never counts other people against them', async () => {
    let clock = 1_000_000;
    const app = await build({ now: () => clock });
    const ask = (user: string) => app.inject({ method: 'POST', url: '/api/cards', headers: { 'x-user': user }, payload: { segments: SEGMENTS } });
    for (let index = 0; index < 240; index += 1) assert.equal((await ask(GOOD_USER)).statusCode, 200, String(index));
    assert.equal((await ask(GOOD_USER)).statusCode, 429);
    assert.equal((await ask('bob@example.test')).statusCode, 200);
    clock += 61_000;
    assert.equal((await ask(GOOD_USER)).statusCode, 200);
  });

  it('shares one read between two requests for the same message', async () => {
    let reads = 0;
    let open = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const app = Fastify();
    registerCardRoutes({
      app,
      sogo: { request: async () => { reads += 1; await gate; return new Response(ORDER, { status: 200 }); } },
      authorize: () => ({ username: GOOD_USER, displayName: 'a', cookies: new Map() }) as unknown as Session,
      apiError: (error, message, requestId) => ({ error, message, requestId }),
      endSession: (_req, reply) => reply.code(401).send({ error: 'session_expired' }),
      secret: SECRET,
    });
    await app.ready();
    apps.push(app);
    const ask = () => app.inject({ method: 'POST', url: '/api/cards', payload: { segments: SEGMENTS } });
    const pending = [ask(), ask(), ask()];
    await new Promise((resolve) => setImmediate(resolve));
    open();
    const answers = await Promise.all(pending);
    assert.ok(answers.every((response) => response.statusCode === 200));
    assert.equal(reads, 1);
  });
});

describe('image signatures', () => {
  it('verify only for the user and address they were made for, and reject malformed input', () => {
    const path = imageProxyPath(SECRET, GOOD_USER, 'https://cdn.example/a.png');
    const params = new URLSearchParams(path.slice(path.indexOf('?') + 1));
    const u = params.get('u') ?? '';
    const s = params.get('s') ?? '';
    assert.equal(verifyImageToken(SECRET, GOOD_USER, u, s), 'https://cdn.example/a.png');
    assert.equal(verifyImageToken(SECRET, GOOD_USER.toUpperCase(), u, s), 'https://cdn.example/a.png', 'the user is compared without regard to case');
    assert.equal(verifyImageToken(SECRET, 'bob@example.test', u, s), undefined);
    assert.equal(verifyImageToken('another-secret-another-secret-another', GOOD_USER, u, s), undefined);
    assert.equal(verifyImageToken(SECRET, GOOD_USER, `${u}A`, s), undefined);
    assert.equal(verifyImageToken(SECRET, GOOD_USER, u, `${s.slice(0, 42)}A`), undefined);
    for (const [encoded, given] of [['', s], [u, ''], ['not base64!', s], [u, 'short'], ['A'.repeat(5000), s]] as const) assert.equal(verifyImageToken(SECRET, GOOD_USER, encoded, given), undefined);
  });
});

describe('the per-user cache', () => {
  const cards: readonly Card[] = [];
  it('never answers one user with another user\'s entry', () => {
    const cache = new UserCache<readonly Card[]>();
    cache.set('alice@example.test', 'm1', cards);
    assert.equal(cache.get('alice@example.test', 'm1'), cards);
    assert.equal(cache.get('ALICE@example.test', 'm1'), cards, 'user names are case-insensitive');
    assert.equal(cache.get('bob@example.test', 'm1'), undefined);
    assert.equal(cache.get('alice@example.test', 'm2'), undefined);
    // a user name that contains the separator cannot collide with another user's key
    cache.set('a', 'b\u0000c', cards);
    assert.equal(cache.get('a\u0000b', 'c'), undefined);
  });

  it('expires entries after the time to live', () => {
    let clock = 0;
    const cache = new UserCache<readonly Card[]>({ ttlMs: 1000, now: () => clock });
    cache.set('u', 'm', cards);
    clock = 999;
    assert.equal(cache.get('u', 'm'), cards);
    clock = 1000;
    assert.equal(cache.get('u', 'm'), undefined);
    assert.equal(cache.size, 0);
  });

  it('is bounded per user and in total, dropping the least recently used first', () => {
    const cache = new UserCache<number>({ maxPerUser: 3, maxEntries: 5 });
    for (let index = 0; index < 5; index += 1) cache.set('u', `m${index}`, index);
    assert.equal(cache.get('u', 'm0'), undefined);
    assert.equal(cache.get('u', 'm1'), undefined);
    assert.equal(cache.get('u', 'm4'), 4);
    cache.get('u', 'm2');
    cache.set('u', 'm5', 5);
    assert.equal(cache.get('u', 'm3'), undefined, 'm3 was the least recently used');
    assert.equal(cache.get('u', 'm2'), 2);
    for (let index = 0; index < 5; index += 1) cache.set(`other${index}`, 'm', index);
    assert.ok(cache.size <= 5);
    assert.equal(cache.get('u', 'm0'), undefined);
  });

  it('keeps a heavy user from pushing out everyone else\'s entries beyond their own allowance', () => {
    const cache = new UserCache<number>({ maxPerUser: 2, maxEntries: 100 });
    cache.set('quiet', 'm', 1);
    for (let index = 0; index < 50; index += 1) cache.set('busy', `m${index}`, index);
    assert.equal(cache.get('quiet', 'm'), 1);
    assert.equal(cache.size, 3);
  });
});
