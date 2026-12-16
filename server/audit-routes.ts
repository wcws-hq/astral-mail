import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { describeClient, type ClientInfo, type SignInEvent, type SignInLog } from './audit.ts';
import type { Session, SessionStore } from './sessions.ts';
import type { SogoClient } from './sogo.ts';

export interface SecurityRouteDeps {
  readonly app: FastifyInstance;
  readonly audit: SignInLog;
  readonly sessions: SessionStore;
  readonly sogo: SogoClient;
  readonly sessionSecret: string;
  /** Answers 401/403 itself and returns undefined when there is no valid signed-in session with CSRF. */
  readonly authorize: (req: FastifyRequest, reply: FastifyReply) => Session | undefined;
  readonly clearSessionCookie: (reply: FastifyReply) => void;
  /** Called with a session that was ended on purpose, and the client that ended it. The phone app's phones registered through that session are removed here. */
  readonly onSessionEnded?: (target: Session, client: ClientInfo) => Promise<void>;
  readonly apiError: (code: string, message: string, requestId: string) => { error: string; message: string; requestId: string };
}

const READ_LIMIT = { max: 120, timeWindow: '1 minute' } as const;
const WRITE_LIMIT = { max: 30, timeWindow: '1 minute' } as const;
const LABEL_CHARS = 22;
const LABEL_PATTERN = new RegExp(`^[A-Za-z0-9_-]{${LABEL_CHARS}}$`);
const labelParams = z.object({ label: z.string().regex(LABEL_PATTERN) });

/**
 * What the browser sees instead of a session id: a one-way label, different from the CSRF token and from the id, so the
 * list can point at a session without ever handing out something that could be used as the cookie.
 */
export function sessionLabel(secret: string, sessionId: string): string {
  return createHmac('sha256', secret).update(`astral-mail/session-label/${sessionId}`).digest('base64url').slice(0, LABEL_CHARS);
}

function labelsMatch(expected: string, given: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The new-browser notice for a session: the newest unfamiliar sign-in that is not this session's own and that it has not dismissed. */
export function signInAlert(audit: SignInLog, session: Session): { at: number; browser: string; os: string; ip: string; method: SignInEvent['method'] } | null {
  const event = audit.latestUnfamiliar(session.username);
  if (!event || event.id === session.signInEventId || event.id === session.alertSeenId) return null;
  return { at: event.at, browser: event.browser, os: event.os, ip: event.ip, method: event.method };
}

/**
 * The security centre's data: recent sign-ins, the signed-in user's sessions and how to end them. Every route needs a
 * session and, for changes, the CSRF token; each only ever sees the signed-in user's own sessions and log.
 */
export function registerSecurityRoutes(deps: SecurityRouteDeps): void {
  const { app, audit, sessions, sogo, sessionSecret, authorize, apiError } = deps;

  const labelled = (session: Session): string => sessionLabel(sessionSecret, session.id);

  /** Ends another session of the same user: mailcow is told to log that session out, then it is dropped here. */
  const endSession = async (target: Session, client: ClientInfo): Promise<void> => {
    sessions.destroy(target.id);
    await Promise.all([sogo.logout(target), deps.onSessionEnded?.(target, client)]);
  };

  app.get('/api/security/signins', { config: { rateLimit: READ_LIMIT } }, (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    return {
      persistent: audit.persistent,
      events: audit.list(session.username).map((event) => ({
        at: event.at,
        method: event.method,
        result: event.result,
        ip: event.ip,
        browser: event.browser,
        os: event.os,
        count: event.count,
        newBrowser: event.newBrowser,
        thisSession: event.id === session.signInEventId,
      })),
      alert: signInAlert(audit, session),
      actions: audit.actions(session.username).map((action) => ({ at: action.at, kind: action.kind, ip: action.ip, browser: action.browser, os: action.os })),
    };
  });

  app.post('/api/security/alert/dismiss', { config: { rateLimit: WRITE_LIMIT } }, (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    session.alertSeenId = audit.latestUnfamiliar(session.username)?.id;
    return reply.code(204).send();
  });

  app.get('/api/security/sessions', { config: { rateLimit: READ_LIMIT } }, (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    return {
      sessions: sessions.forUser(session.username).map((own) => ({
        label: labelled(own),
        createdAt: own.createdAt,
        lastSeenAt: own.lastSeenAt,
        browser: own.client.browser,
        os: own.client.os,
        ip: own.client.ip,
        current: own.id === session.id,
      })),
    };
  });

  app.delete('/api/security/sessions/:label', { config: { rateLimit: WRITE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const params = labelParams.safeParse(req.params);
    const target = params.success ? sessions.forUser(session.username).find((own) => labelsMatch(labelled(own), params.data.label)) : undefined;
    if (!target) return reply.code(404).send(apiError('not_found', 'That session no longer exists.', req.id));
    await endSession(target, describeClient(req.headers['user-agent'], req.ip));
    const ended = target.id === session.id;
    if (ended) deps.clearSessionCookie(reply);
    return { ended: 1, current: ended };
  });

  app.post('/api/security/sessions/revoke-others', { config: { rateLimit: WRITE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const others = sessions.forUser(session.username).filter((own) => own.id !== session.id);
    await Promise.all(others.map((own) => endSession(own, describeClient(req.headers['user-agent'], req.ip))));
    return { ended: others.length, current: false };
  });
}
