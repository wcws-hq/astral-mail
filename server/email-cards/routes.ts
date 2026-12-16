/**
 * Email cards, two routes, both signed in and (for the POST) CSRF-protected like every other change:
 *
 *   POST /api/cards        { segments }     the cards found in one message of the signed-in user
 *   GET  /api/cards/image  ?u=...&s=...     one image of a card, fetched by this server
 *
 * `segments` name the message the way the browser addresses it under Mail/ (account, folder segments, uid). The server
 * reads that message's source from SOGo with the user's own session (the `export` action of UIxMailActions.m, which returns
 * the source unescaped; `viewsource` HTML-escapes it) and answers only with the normalized card model, never with markup.
 * The browser supplies no address for the server to fetch: image addresses are the ones the server itself found in the
 * message and signed (image-sign.ts).
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Session } from '../sessions.ts';
import type { SogoClient } from '../sogo.ts';
import { messageSegmentsSchema, messageSourcePath } from '../unsubscribe.ts';
import { WindowLimiter } from '../window-limiter.ts';
import { UserCache } from './cache.ts';
import { fetchImage as fetchImageOnce } from './image-fetch.ts';
import type { ImageOutcome } from './image-fetch.ts';
import { verifyImageToken } from './image-sign.ts';
import { MAX_SOURCE_BYTES } from './mime.ts';
import type { Card } from './model.ts';
import { CardReader } from './reader.ts';

export interface CardRouteDeps {
  readonly app: FastifyInstance;
  readonly sogo: Pick<SogoClient, 'request'>;
  readonly authorize: (req: FastifyRequest, reply: FastifyReply) => Session | undefined;
  readonly apiError: (code: string, message: string, requestId: string) => { error: string; message: string; requestId: string };
  /** Ends the session and answers 401, for when SOGo no longer accepts it. */
  readonly endSession: (req: FastifyRequest, reply: FastifyReply, session: Session) => FastifyReply;
  /** The session secret the image signatures are derived from. */
  readonly secret: string;
  /** The outbound image request; replaced in tests. */
  readonly fetchImage?: (url: string) => Promise<ImageOutcome>;
  readonly now?: () => number;
  readonly cache?: UserCache<readonly Card[]>;
  /** What reads a message's cards off the main thread; one for the whole process unless a test brings its own. */
  readonly reader?: Pick<CardReader, 'read'>;
}

/** One reading thread for the process, started by the first message that needs it. */
const sharedReader = new CardReader();

const ROUTE_LIMIT = { max: 240, timeWindow: '1 minute' } as const;
const WINDOW_MS = 60_000;
const MAX_CARD_REQUESTS = 240;
const MAX_IMAGE_REQUESTS = 400;
const MAX_PARALLEL_PER_USER = 3;
const MAX_PARALLEL_TOTAL = 8;
/** Messages one person may have that could not be read in time or in memory, before their card requests pause for the window. */
const MAX_UNREADABLE = 5;
const UNREADABLE_WINDOW_MS = 10 * 60_000;
const MAX_IMAGES_PER_USER = 4;
const MAX_IMAGES_TOTAL = 16;
const IMAGE_CSP = "default-src 'none'; sandbox";
const IMAGE_CACHE = 'private, max-age=86400';
const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const HTTP_NOT_FOUND = 404;
const HTTP_REDIRECT_MIN = 300;
const HTTP_REDIRECT_MAX = 399;

const imageQuery = z.strictObject({ u: z.string().min(1).max(3000), s: z.string().length(43) });

type SourceResult =
  | { readonly kind: 'ok'; readonly source: Uint8Array }
  | { readonly kind: 'session_ended' }
  | { readonly kind: 'missing' }
  | { readonly kind: 'unavailable' };

/** The message source, read up to MAX_SOURCE_BYTES (a larger message is read as far as that and no further). */
async function readSource(sogo: Pick<SogoClient, 'request'>, session: Session, path: string): Promise<SourceResult> {
  let response: Response;
  try {
    response = await sogo.request(session, { method: 'GET', path, headers: { accept: '*/*' } });
  } catch {
    return { kind: 'unavailable' };
  }
  if (response.status === HTTP_UNAUTHORIZED || (response.status >= HTTP_REDIRECT_MIN && response.status <= HTTP_REDIRECT_MAX)) {
    void response.body?.cancel();
    return { kind: 'session_ended' };
  }
  if (response.status === HTTP_NOT_FOUND) {
    void response.body?.cancel();
    return { kind: 'missing' };
  }
  if (response.status !== HTTP_OK || !response.body) {
    void response.body?.cancel();
    return { kind: 'unavailable' };
  }
  const reader = response.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < MAX_SOURCE_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
  } catch {
    return { kind: 'unavailable' };
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  return { kind: 'ok', source: Buffer.concat(chunks).subarray(0, MAX_SOURCE_BYTES) };
}

/** Counts how many are running per user and in total; take() refuses past the limits and the caller must release(). */
class Slots {
  private readonly perUser = new Map<string, number>();
  private total = 0;
  private readonly userMax: number;
  private readonly totalMax: number;

  public constructor(userMax: number, totalMax: number) {
    this.userMax = userMax;
    this.totalMax = totalMax;
  }

  public take(user: string): boolean {
    if ((this.perUser.get(user) ?? 0) >= this.userMax || this.total >= this.totalMax) return false;
    this.perUser.set(user, (this.perUser.get(user) ?? 0) + 1);
    this.total += 1;
    return true;
  }

  public release(user: string): void {
    const left = (this.perUser.get(user) ?? 1) - 1;
    if (left <= 0) this.perUser.delete(user);
    else this.perUser.set(user, left);
    this.total -= 1;
  }
}

type CardsOutcome = { readonly kind: 'cards'; readonly cards: readonly Card[] } | Exclude<SourceResult, { kind: 'ok' }>;

export function registerCardRoutes(deps: CardRouteDeps): void {
  const { app, sogo, authorize, apiError, secret } = deps;
  const now = deps.now ?? Date.now;
  const cache = deps.cache ?? new UserCache<readonly Card[]>({ now });
  const reader = deps.reader ?? sharedReader;
  const getImage = deps.fetchImage ?? ((url: string) => fetchImageOnce(url));
  const cardRequests = new WindowLimiter(MAX_CARD_REQUESTS, WINDOW_MS, now);
  const imageRequests = new WindowLimiter(MAX_IMAGE_REQUESTS, WINDOW_MS, now);
  const unreadable = new WindowLimiter(MAX_UNREADABLE, UNREADABLE_WINDOW_MS, now);
  const parsing = new Slots(MAX_PARALLEL_PER_USER, MAX_PARALLEL_TOTAL);
  const imaging = new Slots(MAX_IMAGES_PER_USER, MAX_IMAGES_TOTAL);
  /** One read per user and message at a time: a second request for the same message waits for the first. */
  const inFlight = new Map<string, Promise<CardsOutcome>>();

  async function load(session: Session, path: string, address: string): Promise<CardsOutcome> {
    const source = await readSource(sogo, session, path);
    if (source.kind !== 'ok') return source;
    const read = await reader.read({ source: source.source, selfEmail: session.username, secret, now: now() });
    // A message that could not be read in time has no cards, and is remembered like any other so it is not tried again.
    if (read === undefined) unreadable.take(session.username.toLowerCase());
    const cards = read ?? [];
    cache.set(session.username, address, cards);
    return { kind: 'cards', cards };
  }

  app.post('/api/cards', { config: { rateLimit: ROUTE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const user = session.username.toLowerCase();
    if (!cardRequests.take(user)) return reply.code(429).send(apiError('rate_limited', 'Too many requests. Try again in a minute.', req.id));
    const parsed = messageSegmentsSchema.safeParse(req.body);
    const path = parsed.success ? messageSourcePath(parsed.data.segments, session.username, 'export') : undefined;
    if (!parsed.success || path === undefined) return reply.code(400).send(apiError('invalid_request', 'That message cannot be read.', req.id));
    const address = parsed.data.segments.join('\u0001');

    const cached = cache.get(session.username, address);
    if (cached) return { cards: cached };

    const flightKey = `${user}\u0000${address}`;
    let flight = inFlight.get(flightKey);
    if (!flight) {
      // Someone whose messages keep exhausting the reader waits, so the one thread stays free for everyone else.
      if (unreadable.spent(user) || !parsing.take(user)) return reply.code(429).send(apiError('rate_limited', 'Too many requests. Try again in a minute.', req.id));
      flight = load(session, path, address).finally(() => {
        inFlight.delete(flightKey);
        parsing.release(user);
      });
      inFlight.set(flightKey, flight);
    }
    const outcome = await flight;
    switch (outcome.kind) {
      case 'cards':
        return { cards: outcome.cards };
      case 'session_ended':
        return deps.endSession(req, reply, session);
      case 'missing':
        return reply.code(404).send(apiError('not_found', 'That message was not found.', req.id));
      case 'unavailable':
        return reply.code(502).send(apiError('upstream_unavailable', 'The mail server did not respond.', req.id));
    }
  });

  app.get('/api/cards/image', { config: { rateLimit: ROUTE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const user = session.username.toLowerCase();
    if (!imageRequests.take(user)) return reply.code(429).send(apiError('rate_limited', 'Too many requests. Try again in a minute.', req.id));
    const query = imageQuery.safeParse(req.query);
    const url = query.success ? verifyImageToken(secret, session.username, query.data.u, query.data.s) : undefined;
    if (url === undefined) return reply.code(404).send(apiError('not_found', 'Not found.', req.id));
    if (!imaging.take(user)) return reply.code(429).send(apiError('rate_limited', 'Too many requests. Try again in a minute.', req.id));
    let outcome: ImageOutcome;
    try {
      outcome = await getImage(url);
    } finally {
      imaging.release(user);
    }
    if (!outcome.ok) {
      req.log.info({ reason: outcome.reason }, 'card image was not fetched');
      return reply.code(502).send(apiError('image_unavailable', 'That image could not be loaded.', req.id));
    }
    return reply
      .code(HTTP_OK)
      .header('content-type', outcome.type)
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', IMAGE_CSP)
      .header('cross-origin-resource-policy', 'same-origin')
      .header('referrer-policy', 'no-referrer')
      .header('cache-control', IMAGE_CACHE)
      .send(outcome.body);
  });
}
