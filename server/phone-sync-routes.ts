import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requesterOf } from './app-password.ts';
import { MAX_PHONE_SYNC_PASSWORDS, type PhoneSync, type PhoneSyncFailure } from './phone-sync.ts';
import type { Session } from './sessions.ts';
import { clientKey } from './throttle.ts';

export interface PhoneSyncRouteDeps {
  readonly app: FastifyInstance;
  readonly phoneSync: PhoneSync;
  /** Answers 401/403 itself and returns undefined when there is no valid signed-in session with CSRF. */
  readonly authorize: (req: FastifyRequest, reply: FastifyReply) => Session | undefined;
  readonly apiError: (code: string, message: string, requestId: string) => { error: string; message: string; requestId: string };
}

const PROFILE_ROUTE = '/api/mobile/exchange-profile';
const FILE_NAME = 'astral-mail.mobileconfig';
const PROFILE_TYPE = 'application/x-apple-aspen-config';
/** Counted per client address (an IPv6 client per /64), on top of the per-account limit inside PhoneSync. */
const keyGenerator = (req: FastifyRequest): string => clientKey(req.ip);
const READ_LIMIT = { max: 60, timeWindow: '1 minute', keyGenerator } as const;
const CREATE_LIMIT = { max: 10, timeWindow: '1 hour', keyGenerator } as const;
const REVOKE_LIMIT = { max: 30, timeWindow: '1 minute', keyGenerator } as const;
/** Safari opens the one-time address; a few tries per minute from one address is all it ever needs. */
const DOWNLOAD_LIMIT = { max: 20, timeWindow: '1 minute', keyGenerator } as const;

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const idParams = z.strictObject({ id: z.string().regex(/^[1-9]\d{0,14}$/) });
/** The token is named id in the address so that it shares its place in the route tree with DELETE /:id: two names for one position make the route table unreadable. */
const tokenParams = z.strictObject({ id: z.string().regex(TOKEN_PATTERN) });
/** Creating takes no input: the mailbox is the signed-in one, and nothing else is chosen by the client. */
const createBody = z.strictObject({});

interface Failure {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

const FAILURES: Readonly<Record<PhoneSyncFailure, Failure>> = {
  key_refused: {
    status: 503,
    code: 'mailcow_key_refused',
    message: "This webmail's mailcow API key was not accepted, so it cannot set up calendar and contacts sync. An administrator needs to check the key and that its allowed addresses include this server.",
  },
  key_read_only: {
    status: 503,
    code: 'mailcow_key_read_only',
    message: 'The mailcow API key this webmail uses can only read. An administrator needs to give it read and write access.',
  },
  mailcow_unavailable: { status: 502, code: 'mailcow_unavailable', message: "The mail server's API did not answer properly. Try again in a moment." },
  mailcow_refused: {
    status: 502,
    code: 'mailcow_refused',
    message: 'mailcow did not create the app password. Its password rules or the settings of your account may not allow it.',
  },
  verification_failed: {
    status: 502,
    code: 'verification_failed',
    message: 'mailcow did not create the app password the way it was asked to (Exchange ActiveSync only), so it was removed again. Try again in a moment.',
  },
  limit: {
    status: 409,
    code: 'exchange_limit',
    message: `Your account already has ${MAX_PHONE_SYNC_PASSWORDS} phone sync passwords. Revoke one you no longer use, then try again.`,
  },
  rate_limited: { status: 429, code: 'too_many_requests', message: 'Too many phone sync passwords were created for this account in the last hour. Try again later.' },
};

/**
 * Calendar and contacts for an iPhone through Exchange ActiveSync. These routes exist only when MAILCOW_API_KEY is set.
 *
 * - `GET /api/mobile/exchange-profile`: what the profile uses and the person's own phone sync passwords.
 * - `POST /api/mobile/exchange-profile`: creates an EAS-only app password, builds the iOS profile and returns the path of a one-time address.
 * - `GET /api/mobile/exchange-profile/:id/astral-mail.mobileconfig` (the :id is the token): the profile itself. This is the only route here without a
 *   session, because Safari opens it and has none. The unguessable token (256 bits, two minutes, one use) is what authorises it.
 * - `DELETE /api/mobile/exchange-profile/:id`: revokes one of the person's own phone sync passwords in mailcow.
 *
 * The mailbox is always the signed-in one. No JSON answer, log line or audit entry contains the API key or an app password: the
 * password is only in the profile that the one-time address serves.
 */
export function registerPhoneSyncRoutes(deps: PhoneSyncRouteDeps): void {
  const { app, phoneSync, authorize, apiError } = deps;

  const refuse = (req: FastifyRequest, reply: FastifyReply, reason: PhoneSyncFailure, retryAfterSeconds: number | undefined): FastifyReply => {
    const failure = FAILURES[reason];
    if (retryAfterSeconds !== undefined) void reply.header('Retry-After', String(retryAfterSeconds));
    return reply.code(failure.status).send(apiError(failure.code, failure.message, req.id));
  };

  app.get(PROFILE_ROUTE, { config: { rateLimit: READ_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const listed = await phoneSync.list(session.username);
    if (!listed.ok) return refuse(req, reply, listed.reason, undefined);
    return { available: true, host: phoneSync.endpoint.host, ssl: phoneSync.endpoint.ssl, passwords: listed.passwords, max: MAX_PHONE_SYNC_PASSWORDS };
  });

  app.post(PROFILE_ROUTE, { config: { rateLimit: CREATE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    if (!createBody.safeParse(req.body ?? {}).success) return reply.code(400).send(apiError('invalid_request', 'This request takes no details.', req.id));
    const created = await phoneSync.create(requesterOf(req, session.username));
    if (!created.ok) return refuse(req, reply, created.reason, created.retryAfterSeconds);
    return reply.code(201).send({ path: `${PROFILE_ROUTE}/${created.token}/${FILE_NAME}`, expiresInSeconds: created.expiresInSeconds, password: created.password });
  });

  app.delete(`${PROFILE_ROUTE}/:id`, { config: { rateLimit: REVOKE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const params = idParams.safeParse(req.params);
    if (!params.success) return reply.code(404).send(apiError('not_found', 'That is not one of your phone sync passwords.', req.id));
    const revoked = await phoneSync.revoke(requesterOf(req, session.username), Number(params.data.id));
    if (revoked.ok) return reply.code(204).send();
    if (revoked.reason === 'not_found') return reply.code(404).send(apiError('not_found', 'That is not one of your phone sync passwords.', req.id));
    return refuse(req, reply, revoked.reason, undefined);
  });

  // No session: Safari opens this address from the app. A HEAD request would use up the one read, so it is not answered.
  app.get(`${PROFILE_ROUTE}/:id/${FILE_NAME}`, { exposeHeadRoute: false, config: { rateLimit: DOWNLOAD_LIMIT } }, (req, reply) => {
    const params = tokenParams.safeParse(req.params);
    const profile = params.success ? phoneSync.redeem(params.data.id) : undefined;
    if (profile === undefined) return reply.code(404).send(apiError('not_found', 'This link has expired or was already used. Start again in Astral Mail.', req.id));
    return reply
      .code(200)
      .header('content-type', PROFILE_TYPE)
      .header('content-disposition', `attachment; filename="${FILE_NAME}"`)
      .header('cache-control', 'no-store')
      .header('x-content-type-options', 'nosniff')
      .send(profile);
  });
}
