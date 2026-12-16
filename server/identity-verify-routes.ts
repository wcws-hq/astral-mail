import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CODE_LIFETIME_MS, MAX_CODE_ATTEMPTS, type ConfirmRefusal, type IdentityVerifier, type StartRefusal } from './identity-verify.ts';
import type { Session } from './sessions.ts';

export interface IdentityVerifyRouteDeps {
  readonly app: FastifyInstance;
  readonly verifier: IdentityVerifier;
  /** Answers 401/403 itself and returns undefined when there is no valid signed-in session with CSRF. */
  readonly authorize: (req: FastifyRequest, reply: FastifyReply) => Session | undefined;
  readonly apiError: (code: string, message: string, requestId: string) => { error: string; message: string; requestId: string };
}

/** A few requests per client and window: asking for a code sends mail, and a wrong guess costs one of five tries. */
const START_LIMIT = { max: 20, timeWindow: '10 minutes' } as const;
const CONFIRM_LIMIT = { max: 60, timeWindow: '10 minutes' } as const;
const CHECK_LIMIT = { max: 120, timeWindow: '10 minutes' } as const;
const MAX_ADDRESS_CHARS = 254;
const MAX_PROOF_CHARS = 1024;
const SECONDS_PER_MINUTE = 60;

const startBody = z.strictObject({ email: z.string().max(MAX_ADDRESS_CHARS) });
const confirmBody = z.strictObject({ email: z.string().max(MAX_ADDRESS_CHARS), code: z.string().max(16) });
const checkBody = z.strictObject({ email: z.string().max(MAX_ADDRESS_CHARS), proof: z.string().max(MAX_PROOF_CHARS) });

const START_FAILURES: Readonly<Record<StartRefusal, { readonly status: number; readonly message: string }>> = {
  invalid_address: { status: 400, message: 'Enter a valid email address.' },
  no_background_access: { status: 409, message: 'To email you a code, Astral Mail needs background access. Set it up in Settings, Scheduled send, then try again.' },
  background_access_rejected: { status: 409, message: 'The mail server no longer accepts the app password for background access. Enter a new one in Settings, Scheduled send.' },
  mail_unreachable: { status: 502, message: 'The mail server could not be reached to send the code. Try again in a moment.' },
  send_refused: { status: 502, message: 'The mail server did not accept the message with the code. Check the address and try again.' },
};

const CONFIRM_FAILURES: Readonly<Record<ConfirmRefusal, { readonly status: number; readonly code: string; readonly message: string }>> = {
  invalid_address: { status: 400, code: 'invalid_address', message: 'Enter a valid email address.' },
  invalid_code: { status: 400, code: 'invalid_code', message: 'The code is six digits.' },
  no_code: { status: 404, code: 'no_code', message: 'There is no code waiting for this address. Send a new one.' },
  expired: { status: 410, code: 'code_expired', message: 'That code has expired. Send a new one.' },
  too_many_attempts: { status: 429, code: 'too_many_attempts', message: `That was the last of ${MAX_CODE_ATTEMPTS} tries. Send a new code.` },
};

/** "in 1 minute", "in 12 minutes", "in 1 hour": a wait in words a person can plan around. */
function waitText(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / SECONDS_PER_MINUTE));
  if (minutes < SECONDS_PER_MINUTE) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  const hours = Math.ceil(minutes / SECONDS_PER_MINUTE);
  return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}

/**
 * Identity verification: email a one-time code to an address a person wants to use as a From address, check the code
 * they type back, and hand out a signed, short-lived proof. Every route needs a session and the CSRF token, and
 * everything is tied to the signed-in person. See "Identity verification" in docs/reference.md for what this does and does not enforce.
 */
export function registerIdentityVerificationRoutes({ app, verifier, authorize, apiError }: IdentityVerifyRouteDeps): void {
  app.post('/api/identity-verification/start', { config: { rateLimit: START_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const parsed = startBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(apiError('invalid_request', 'Enter a valid email address.', req.id));
    const result = await verifier.start(session, parsed.data.email);
    if (result.ok) {
      return result.status === 'sent'
        ? { status: 'sent', expiresAt: new Date(result.expiresAt).toISOString(), resendAfterSeconds: result.resendAfterMs / 1000, codeMinutes: CODE_LIFETIME_MS / 60_000 }
        : { status: 'not_required', proof: result.proof.token, proofExpiresAt: new Date(result.proof.expiresAt).toISOString() };
    }
    if (result.reason === 'rate_limited') {
      return reply
        .code(429)
        .header('Retry-After', String(result.retryAfterSeconds))
        .send(apiError('rate_limited', `Too many codes have been requested. Try again in ${waitText(result.retryAfterSeconds)}.`, req.id));
    }
    const failure = START_FAILURES[result.reason];
    return reply.code(failure.status).send(apiError(result.reason, failure.message, req.id));
  });

  app.post('/api/identity-verification/confirm', { config: { rateLimit: CONFIRM_LIMIT } }, (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const parsed = confirmBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(apiError('invalid_request', 'Enter the six-digit code.', req.id));
    const result = verifier.confirm(session, parsed.data.email, parsed.data.code);
    if (result.ok) return { proof: result.proof.token, proofExpiresAt: new Date(result.proof.expiresAt).toISOString() };
    if (result.reason === 'wrong_code') {
      const message = `That code is not right. ${result.attemptsLeft === 1 ? '1 try is' : `${result.attemptsLeft} tries are`} left.`;
      return reply.code(400).send({ ...apiError('wrong_code', message, req.id), attemptsLeft: result.attemptsLeft });
    }
    const failure = CONFIRM_FAILURES[result.reason];
    return reply.code(failure.status).send(apiError(failure.code, failure.message, req.id));
  });

  /** Whether a proof is still good, so the page can look again right before it saves. */
  app.post('/api/identity-verification/check', { config: { rateLimit: CHECK_LIMIT } }, (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const parsed = checkBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(apiError('invalid_request', 'That request is not valid.', req.id));
    return { valid: verifier.checkProof(session, parsed.data.email, parsed.data.proof) };
  });
}
