import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requesterOf, type AppPasswords, type SetupFailure } from './app-password.ts';
import type { AutoSetup } from './auto-setup.ts';
import type { Session } from './sessions.ts';
import { loginRefusal, type SogoClient } from './sogo.ts';
import { clientKey, type LoginThrottle } from './throttle.ts';

export interface AppPasswordRouteDeps {
  readonly app: FastifyInstance;
  readonly appPasswords: AppPasswords;
  /** Present only when BACKGROUND_ACCESS_AUTO_SETUP is on: the route for the person's own on/off choice exists only then. */
  readonly autoSetup: AutoSetup | undefined;
  readonly sogo: SogoClient;
  /** The sign-in throttle: checking the mailbox password here reaches mailcow just like a sign-in does. */
  readonly throttle: LoginThrottle;
  /** Answers 401/403 itself and returns undefined when there is no valid signed-in session with CSRF. */
  readonly authorize: (req: FastifyRequest, reply: FastifyReply) => Session | undefined;
  readonly apiError: (code: string, message: string, requestId: string) => { error: string; message: string; requestId: string };
}

/** Counted per client address (an IPv6 client per /64), on top of the per-person limit inside AppPasswords. */
const SETUP_LIMIT = { max: 10, timeWindow: '10 minutes', keyGenerator: (req: FastifyRequest): string => clientKey(req.ip) } as const;
const RETRY_LIMIT = { max: 10, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest): string => clientKey(req.ip) } as const;
const MAX_PASSWORD_CHARS = 1024;
const CHOICE_LIMIT = { max: 30, timeWindow: '1 minute' } as const;

/** Only the password check and, when the account uses it, the code. The mailbox is always the signed-in one; no field can name another. */
const setupBody = z.strictObject({
  password: z.string().min(1).max(MAX_PASSWORD_CHARS),
  verificationCode: z.string().regex(/^\d{6}$/).optional(),
});

const choiceBody = z.strictObject({ enabled: z.boolean() });

interface Failure {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

const MANUAL = 'You can still add an app password by hand below.';
const FAILURES: Readonly<Record<Exclude<SetupFailure, 'throttled' | 'rate_limited'>, Failure>> = {
  key_refused: {
    status: 503,
    code: 'mailcow_key_refused',
    message: `This webmail's mailcow API key was not accepted, so it cannot set this up. An administrator needs to check the key and that its allowed addresses include this server. ${MANUAL}`,
  },
  key_read_only: {
    status: 503,
    code: 'mailcow_key_read_only',
    message: `The mailcow API key this webmail uses can only read. An administrator needs to give it read and write access. ${MANUAL}`,
  },
  mailcow_unavailable: { status: 502, code: 'mailcow_unavailable', message: `The mail server's API did not answer properly. Try again in a moment. ${MANUAL}` },
  mailcow_refused: {
    status: 502,
    code: 'mailcow_refused',
    message: `mailcow did not create the app password. Its password rules or the settings of your account may not allow it. ${MANUAL}`,
  },
  verification_failed: {
    status: 502,
    code: 'verification_failed',
    message: `mailcow created the app password but the mail server did not accept it for sending, so it was removed again. Try again, or add one by hand below.`,
  },
  pending_limit: {
    status: 409,
    code: 'pending_removals',
    message: 'Some earlier app passwords could not be deleted in mailcow yet. Choose Retry removal first.',
  },
};

/**
 * Automatic app password setup. These routes exist only when MAILCOW_API_KEY is set. The mailbox is always the signed-in
 * user's; the body carries nothing but the mailbox password (checked again with SOGo through the sign-in throttle, plus its
 * verification code when the account uses one), so a hijacked idle session cannot turn on background access silently.
 * No answer ever contains the API key or an app password.
 */
export function registerAppPasswordRoutes(deps: AppPasswordRouteDeps): void {
  const { app, appPasswords, autoSetup, sogo, throttle, authorize, apiError } = deps;

  app.post('/api/scheduled/app-password', { config: { rateLimit: SETUP_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const parsed = setupBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(apiError('invalid_request', 'Enter your mailbox password.', req.id));
    const { password, verificationCode } = parsed.data;

    const reservation = throttle.reserve(req.ip, session.username);
    if (!reservation.allowed) {
      req.log.warn({ scope: reservation.scope }, 'app password setup blocked by throttle');
      return reply.code(429).header('Retry-After', String(reservation.retryAfterSeconds)).send(apiError('too_many_attempts', 'Too many attempts. Try again later.', req.id));
    }
    const login = await sogo.verifyPassword(session.username, password, verificationCode);
    switch (login.kind) {
      case 'totp_required':
        reservation.release();
        return { status: 'totp_required' };
      case 'invalid_totp':
        return reply.code(401).send(apiError('invalid_totp', 'That verification code is not valid.', req.id));
      case 'invalid_credentials':
        return reply.code(401).send(apiError('invalid_credentials', 'That is not your mailbox password.', req.id));
      case 'rate_limited':
      case 'tfa_unsupported':
      case 'not_allowed': {
        reservation.release();
        const refusal = loginRefusal(login);
        return reply.code(refusal.status).send(apiError(refusal.code, refusal.message, req.id));
      }
      case 'unavailable':
        reservation.release();
        req.log.error('mailcow login unavailable during app password setup');
        return reply.code(502).send(apiError('upstream_unavailable', 'The mail server is not reachable.', req.id));
      case 'ok':
        reservation.release();
        break;
    }

    const result = await appPasswords.setup(requesterOf(req, session.username));
    if (result.ok) return { status: 'ready', credential: result.credential, revocation: result.revocation };
    if (result.reason === 'throttled' || result.reason === 'rate_limited') {
      const wait = result.retryAfterSeconds ?? 60;
      return reply.code(429).header('Retry-After', String(wait)).send(apiError('too_many_attempts', 'Too many attempts. Try again later.', req.id));
    }
    const failure = FAILURES[result.reason];
    if (result.retryAfterSeconds !== undefined) void reply.header('Retry-After', String(result.retryAfterSeconds));
    return reply.code(failure.status).send(apiError(failure.code, failure.message, req.id));
  });

  /** Tries again to delete app passwords in mailcow that an earlier removal or replacement could not delete. */
  app.post('/api/scheduled/app-password/retry', { config: { rateLimit: RETRY_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const pendingRemovals = await appPasswords.retry(requesterOf(req, session.username));
    return { pendingRemovals, autoSetup: appPasswords.view(session.username) };
  });

  /** The person's own choice about setting the app password up automatically at sign-in. It changes nothing that is stored or running. */
  if (autoSetup) {
    app.put('/api/scheduled/auto-setup', { config: { rateLimit: CHOICE_LIMIT } }, async (req, reply) => {
      const session = authorize(req, reply);
      if (!session) return reply;
      const parsed = choiceBody.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send(apiError('invalid_request', 'That setting is not valid.', req.id));
      await autoSetup.setEnabled(session.username, parsed.data.enabled);
      return { enabled: parsed.data.enabled };
    });
  }
}
