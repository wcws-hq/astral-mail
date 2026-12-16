import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { MAX_PASSKEYS_PER_USER, passkeyName, passkeySalt, passkeyWrapped } from './passkey-store.ts';
import type { PasskeyService } from './passkeys.ts';
import type { Session } from './sessions.ts';
import { loginRefusal, type SogoClient } from './sogo.ts';
import { clientKey, type LoginThrottle } from './throttle.ts';

export interface PasskeyRouteDeps {
  readonly app: FastifyInstance;
  readonly passkeys: PasskeyService;
  readonly sogo: SogoClient;
  /** The password throttle: checking the password at enrollment reaches mailcow just like a sign-in does. */
  readonly throttle: LoginThrottle;
  /** Answers 401/403 itself and returns undefined when there is no valid signed-in session with CSRF. */
  readonly authorize: (req: FastifyRequest, reply: FastifyReply) => Session | undefined;
  /** The configured public origin (scheme, host, port). A request's Origin header must equal it. */
  readonly origin: string;
  readonly apiError: (code: string, message: string, requestId: string) => { error: string; message: string; requestId: string };
}

/** Counts an IPv6 client per /64, like the sign-in throttle, so rotating addresses inside a subnet does not escape a limit. */
const keyGenerator = (req: FastifyRequest): string => clientKey(req.ip);
const OPTIONS_LIMIT = { max: 30, timeWindow: '1 minute', keyGenerator } as const;
const VERIFY_LIMIT = { max: 10, timeWindow: '1 minute', keyGenerator } as const;
const MANAGE_LIMIT = { max: 30, timeWindow: '1 minute', keyGenerator } as const;
const MAX_FIELD_CHARS = 16_384;

const text = (max = MAX_FIELD_CHARS) => z.string().max(max);
const base64url = (max = MAX_FIELD_CHARS) => z.string().min(1).max(max).regex(/^[A-Za-z0-9_-]+$/);

const clientExtensionResults = z.looseObject({});
const authenticationResponse = z.strictObject({
  id: base64url(1400),
  rawId: base64url(1400),
  type: z.literal('public-key'),
  authenticatorAttachment: z.enum(['platform', 'cross-platform']).optional(),
  clientExtensionResults,
  response: z.strictObject({
    clientDataJSON: base64url(),
    authenticatorData: base64url(),
    signature: base64url(),
    userHandle: base64url(128).optional(),
  }),
});
const registrationResponse = z.strictObject({
  id: base64url(1400),
  rawId: base64url(1400),
  type: z.literal('public-key'),
  authenticatorAttachment: z.enum(['platform', 'cross-platform']).optional(),
  clientExtensionResults,
  response: z.strictObject({
    clientDataJSON: base64url(),
    attestationObject: base64url(),
    authenticatorData: base64url().optional(),
    publicKey: base64url().optional(),
    publicKeyAlgorithm: z.number().int().optional(),
    transports: z.array(text(32)).max(8).optional(),
  }),
});

const optionsBody = z.strictObject({ email: z.string().trim().min(3).max(254) });
const verifyBody = z.strictObject({ challenge: base64url(128), response: authenticationResponse });
const registerOptionsBody = z.strictObject({
  password: z.string().min(1).max(1024),
  verificationCode: z.string().regex(/^\d{6}$/).optional(),
  replaceId: base64url(32).optional(),
});
const registerBody = z.strictObject({
  challenge: base64url(128),
  response: registrationResponse,
  salt: passkeySalt,
  wrapped: passkeyWrapped,
  name: passkeyName.min(1).optional(),
});
const renameBody = z.strictObject({ name: passkeyName.min(1) });
const idParams = z.strictObject({ id: base64url(32) });

/**
 * The passkey routes. They exist only when passkeys are enabled in the configuration.
 *
 * Signed out (sign-in): POST /api/passkey/options, POST /api/passkey/verify.
 * Signed in, with CSRF token: GET/POST/PATCH/DELETE under /api/passkeys.
 */
export function registerPasskeyRoutes(deps: PasskeyRouteDeps): void {
  const { app, passkeys, sogo, throttle, authorize, apiError, origin } = deps;

  /** Sign-in requests have no session to check a CSRF token against, so they must come from this page itself. */
  const sameOriginOnly = (req: FastifyRequest, reply: FastifyReply): boolean => {
    const fetchSite = req.headers['sec-fetch-site'];
    let allowed = fetchSite === undefined || fetchSite === 'same-origin' || fetchSite === 'none';
    const requestOrigin = req.headers.origin;
    if (allowed && requestOrigin !== undefined) {
      try {
        allowed = new URL(requestOrigin).origin === origin;
      } catch {
        allowed = false;
      }
    }
    if (!allowed) void reply.code(403).send(apiError('request_rejected', 'Request rejected.', req.id));
    return allowed;
  };

  app.post('/api/passkey/options', { config: { rateLimit: OPTIONS_LIMIT } }, async (req, reply) => {
    if (!sameOriginOnly(req, reply)) return reply;
    const parsed = optionsBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(apiError('invalid_request', 'Enter your email address.', req.id));
    const result = await passkeys.authOptions(parsed.data.email, req.ip);
    void reply.header('cache-control', 'no-store');
    return result;
  });

  app.post('/api/passkey/verify', { config: { rateLimit: VERIFY_LIMIT } }, async (req, reply) => {
    if (!sameOriginOnly(req, reply)) return reply;
    const parsed = verifyBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(apiError('invalid_request', 'That passkey request is not valid.', req.id));
    const result = await passkeys.authenticate(parsed.data.challenge, parsed.data.response as AuthenticationResponseJSON, req.ip);
    if (result.ok) return { wrapped: result.wrapped };
    if (result.reason === 'throttled') {
      req.log.warn('passkey sign-in blocked by throttle');
      return reply
        .code(429)
        .header('Retry-After', String(result.retryAfterSeconds))
        .send(apiError('too_many_attempts', 'Too many sign-in attempts. Try again later.', req.id));
    }
    if (result.reason === 'unavailable') {
      req.log.error('passkey store could not be written');
      return reply.code(503).send(apiError('passkey_unavailable', 'Passkey sign-in is not available right now. Use your password.', req.id));
    }
    // Every other reason looks the same from outside: the person only needs to know to try again or use the password.
    return reply.code(401).send(apiError('passkey_failed', 'That passkey could not be used. Try again or sign in with your password.', req.id));
  });

  app.get('/api/passkeys', { config: { rateLimit: MANAGE_LIMIT } }, (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    return { passkeys: passkeys.list(session.username), max: MAX_PASSKEYS_PER_USER };
  });

  app.post('/api/passkeys/register/options', { config: { rateLimit: MANAGE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const parsed = registerOptionsBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(apiError('invalid_request', 'Enter your mailbox password.', req.id));
    const { password, verificationCode, replaceId } = parsed.data;

    // Wrapping a mistyped password would make a passkey that can never sign in, so check it with the mail server first.
    // This goes through the same throttle as signing in, and the mailcow session it opens is ended again straight away.
    const reservation = throttle.reserve(req.ip, session.username);
    if (!reservation.allowed) {
      req.log.warn({ scope: reservation.scope }, 'passkey enrollment blocked by throttle');
      return reply
        .code(429)
        .header('Retry-After', String(reservation.retryAfterSeconds))
        .send(apiError('too_many_attempts', 'Too many attempts. Try again later.', req.id));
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
        req.log.error('mailcow login unavailable during passkey enrollment');
        return reply.code(502).send(apiError('upstream_unavailable', 'The mail server is not reachable.', req.id));
      case 'ok':
        reservation.release();
        break;
    }

    const result = await passkeys.registerOptions(session, req.ip, replaceId);
    if (result.ok) return { options: result.options };
    if (result.reason === 'limit') {
      return reply
        .code(409)
        .send(apiError('passkey_limit', `You can add up to ${MAX_PASSKEYS_PER_USER} passkeys. Remove one first.`, req.id));
    }
    return reply.code(404).send(apiError('not_found', 'That passkey no longer exists.', req.id));
  });

  app.post('/api/passkeys/register/verify', { config: { rateLimit: MANAGE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const parsed = registerBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(apiError('invalid_request', 'That passkey could not be added.', req.id));
    const { challenge, response, salt, wrapped, name } = parsed.data;
    const result = await passkeys.register(session.id, req.ip, {
      challenge,
      response: response as RegistrationResponseJSON,
      salt,
      wrapped,
      name,
    });
    if (result.ok) return reply.code(201).send(result.passkey);
    switch (result.reason) {
      case 'expired':
        return reply.code(400).send(apiError('challenge_expired', 'That took too long. Start again.', req.id));
      case 'invalid':
        return reply.code(400).send(apiError('invalid_passkey', 'That passkey could not be verified.', req.id));
      case 'limit':
        return reply.code(409).send(apiError('passkey_limit', 'No more passkeys can be added. Remove one first.', req.id));
      case 'duplicate':
        return reply.code(409).send(apiError('duplicate_passkey', 'That passkey is already added. Remove it first to add it again.', req.id));
      case 'unavailable':
        req.log.error('passkey store could not be written');
        return reply.code(503).send(apiError('passkey_unavailable', 'Passkeys could not be saved right now. Try again.', req.id));
    }
  });

  app.patch('/api/passkeys/:id', { config: { rateLimit: MANAGE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const params = idParams.safeParse(req.params);
    const body = renameBody.safeParse(req.body);
    if (!params.success || !body.success) return reply.code(400).send(apiError('invalid_request', 'Enter a name of up to 60 characters.', req.id));
    if (!(await passkeys.rename(session.username, params.data.id, body.data.name))) {
      return reply.code(404).send(apiError('not_found', 'That passkey no longer exists.', req.id));
    }
    return reply.code(204).send();
  });

  app.delete('/api/passkeys/:id', { config: { rateLimit: MANAGE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const params = idParams.safeParse(req.params);
    if (!params.success) return reply.code(404).send(apiError('not_found', 'That passkey no longer exists.', req.id));
    if (!(await passkeys.remove(session.username, params.data.id))) {
      return reply.code(404).send(apiError('not_found', 'That passkey no longer exists.', req.id));
    }
    return reply.code(204).send();
  });
}
