/**
 * One-click unsubscribe. Two routes, both signed-in and CSRF-protected like every other change:
 *
 *   POST /api/unsubscribe/inspect  { segments }  what the message offers (one-click, mailto, web page)
 *   POST /api/unsubscribe/perform  { segments }  the server sends the RFC 8058 POST on the person's behalf
 *
 * `segments` name one message of the signed-in user (account, folder segments, uid, as the browser addresses it under
 * Mail/). The server reads that message's headers from SOGo with the user's own session (the viewsource action, derived
 * from UI/MailerUI/product.plist and UIxMailSourceView.m) and takes the URL from there. The browser never supplies a URL
 * for the server to fetch, so this cannot be used to make the server request an address of someone's choosing.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Session } from './sessions.ts';
import type { SogoClient } from './sogo.ts';
import { resolveSogoPath } from './sogo-path.ts';
import { readUnsubscribe, type UnsubscribeOffer } from './unsubscribe-header.ts';
import { postOneClick, type PostOutcome } from './unsubscribe-net.ts';
import { WindowLimiter } from './window-limiter.ts';

export interface UnsubscribeRouteDeps {
  readonly app: FastifyInstance;
  readonly sogo: Pick<SogoClient, 'request'>;
  readonly authorize: (req: FastifyRequest, reply: FastifyReply) => Session | undefined;
  readonly apiError: (code: string, message: string, requestId: string) => { error: string; message: string; requestId: string };
  /** Ends the session and answers 401, for when SOGo no longer accepts it. */
  readonly endSession: (req: FastifyRequest, reply: FastifyReply, session: Session) => FastifyReply;
  /** The outbound request; replaced in tests. */
  readonly post?: (url: string) => Promise<PostOutcome>;
  readonly now?: () => number;
}

const ROUTE_LIMIT = { max: 120, timeWindow: '1 minute' } as const;
const WINDOW_MS = 10 * 60_000;
const MAX_INSPECTIONS = 300;
const MAX_PERFORMS = 15;
const MAX_PARALLEL_PER_USER = 2;
const MAX_PARALLEL_TOTAL = 8;
/** The header block ends long before this; reading stops at the blank line or here, whichever comes first. */
const MAX_SOURCE_CHARS = 256 * 1024;
const MAX_FOLDER_DEPTH = 8;
const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const HTTP_NOT_FOUND = 404;
const HTTP_REDIRECT_MIN = 300;
const HTTP_REDIRECT_MAX = 399;

/** The body of every route that names one message of the signed-in user: account, folder segments, uid. */
export const messageSegmentsSchema = z.strictObject({ segments: z.array(z.string().min(1).max(260)).min(3).max(MAX_FOLDER_DEPTH + 2) });
const ACCOUNT = /^\d{1,3}$/;
const FOLDER = /^folder.{1,200}$/s;
const UID = /^\d{1,12}$/;
const HTML_ENTITIES: Readonly<Record<string, string>> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&#x27;': "'", '&apos;': "'" };

/** The upstream path of `action` (viewsource unless told otherwise) on the message the browser named, or undefined when it is not exactly one message. */
export function messageSourcePath(segments: readonly string[], ownUid: string, action = 'viewsource'): string | undefined {
  const [account, ...rest] = segments;
  const uid = rest.pop();
  if (account === undefined || uid === undefined || !ACCOUNT.test(account) || !UID.test(uid)) return undefined;
  if (rest.length < 1 || rest.length > MAX_FOLDER_DEPTH || !rest.every((segment) => FOLDER.test(segment))) return undefined;
  const raw = ['me', 'Mail', account, ...rest, uid, action].map((segment) => encodeURIComponent(segment)).join('/');
  const resolved = resolveSogoPath(raw, ownUid);
  return resolved.ok ? resolved.path : undefined;
}

/** SOGo escapes the source for HTML (UIxMailSourceView); one pass back, so "&amp;lt;" stays "&lt;". */
function unescapeSource(text: string): string {
  return text.replace(/&(?:amp|lt|gt|quot|apos|#39|#x27);/g, (entity) => HTML_ENTITIES[entity] ?? entity);
}

type SourceResult = { readonly kind: 'ok'; readonly source: string } | { readonly kind: 'session_ended' } | { readonly kind: 'missing' } | { readonly kind: 'unavailable' };

/** Reads the start of the message source: up to the blank line after the headers, or a fixed size, and stops there. */
async function readHeaders(sogo: Pick<SogoClient, 'request'>, session: Session, path: string): Promise<SourceResult> {
  let response: Response;
  try {
    response = await sogo.request(session, { method: 'GET', path, headers: { accept: 'text/plain' } });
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
  const decoder = new TextDecoder();
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      if (/\r?\n\r?\n/.test(text) || text.length >= MAX_SOURCE_CHARS) break;
    }
  } catch {
    return { kind: 'unavailable' };
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  return { kind: 'ok', source: unescapeSource(text) };
}

export function registerUnsubscribeRoutes(deps: UnsubscribeRouteDeps): void {
  const { app, sogo, authorize, apiError } = deps;
  const post = deps.post ?? ((url: string) => postOneClick(url));
  const now = deps.now ?? Date.now;
  const inspections = new WindowLimiter(MAX_INSPECTIONS, WINDOW_MS, now);
  const performs = new WindowLimiter(MAX_PERFORMS, WINDOW_MS, now);
  const running = new Map<string, number>();
  let runningTotal = 0;

  /** What the message the request names offers, or the reply that already answered the request. */
  async function offerFor(req: FastifyRequest, reply: FastifyReply, session: Session): Promise<{ offer: UnsubscribeOffer | undefined } | FastifyReply> {
    const parsed = messageSegmentsSchema.safeParse(req.body);
    const path = parsed.success ? messageSourcePath(parsed.data.segments, session.username) : undefined;
    if (path === undefined) return reply.code(400).send(apiError('invalid_request', 'That message cannot be checked.', req.id));
    const source = await readHeaders(sogo, session, path);
    if (source.kind === 'session_ended') return deps.endSession(req, reply, session);
    if (source.kind === 'missing') return reply.code(404).send(apiError('not_found', 'That message was not found.', req.id));
    if (source.kind === 'unavailable') return reply.code(502).send(apiError('upstream_unavailable', 'The mail server did not respond.', req.id));
    return { offer: readUnsubscribe(source.source) };
  }

  app.post('/api/unsubscribe/inspect', { config: { rateLimit: ROUTE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    if (!inspections.take(session.username.toLowerCase())) {
      return reply.code(429).send(apiError('rate_limited', 'Too many requests. Try again in a few minutes.', req.id));
    }
    const found = await offerFor(req, reply, session);
    if ('offer' in found) return { unsubscribe: found.offer?.options ?? null };
    return found;
  });

  async function runPerform(req: FastifyRequest, reply: FastifyReply, session: Session): Promise<FastifyReply | { done: true }> {
    const found = await offerFor(req, reply, session);
    if (!('offer' in found)) return found;
    const url = found.offer?.oneClickUrl;
    if (url === undefined) return reply.code(409).send(apiError('no_one_click', 'This message does not offer one-click unsubscribe.', req.id));
    const outcome = await post(url);
    if (outcome.ok) return { done: true };
    req.log.info({ reason: outcome.reason, status: outcome.status }, 'one-click unsubscribe did not go through');
    return reply.code(502).send(apiError('unsubscribe_failed', 'The sender did not accept the unsubscribe request.', req.id));
  }

  app.post('/api/unsubscribe/perform', { config: { rateLimit: ROUTE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const user = session.username.toLowerCase();
    if (!performs.take(user)) {
      return reply.code(429).send(apiError('rate_limited', 'Too many requests. Try again in a few minutes.', req.id));
    }
    if ((running.get(user) ?? 0) >= MAX_PARALLEL_PER_USER || runningTotal >= MAX_PARALLEL_TOTAL) {
      return reply.code(429).send(apiError('rate_limited', 'Too many requests. Try again in a few minutes.', req.id));
    }
    running.set(user, (running.get(user) ?? 0) + 1);
    runningTotal += 1;
    try {
      return await runPerform(req, reply, session);
    } finally {
      const left = (running.get(user) ?? 1) - 1;
      if (left <= 0) running.delete(user);
      else running.set(user, left);
      runningTotal -= 1;
    }
  });
}
