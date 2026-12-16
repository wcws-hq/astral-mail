import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requesterOf } from './app-password.ts';
import { PROBLEM_CODES, type ProblemCode } from './import-log.ts';
import { findPreset } from './import-presets.ts';
import { describeProblem } from './import-problems.ts';
import { MAX_ACTIVE_PER_USER, type Failed, type MailImport } from './mail-import.ts';
import type { Session } from './sessions.ts';
import { clientKey } from './throttle.ts';

export interface ImportRouteDeps {
  readonly app: FastifyInstance;
  readonly mailImport: MailImport;
  /** Answers 401/403 itself and returns undefined when there is no valid signed-in session with CSRF. */
  readonly authorize: (req: FastifyRequest, reply: FastifyReply) => Session | undefined;
  readonly apiError: (code: string, message: string, requestId: string) => { error: string; message: string; requestId: string };
}

const BASE = '/api/import/mail';
/** Counted per client address (an IPv6 client per /64), on top of the per-account limits inside MailImport. */
const keyGenerator = (req: FastifyRequest): string => clientKey(req.ip);
const READ_LIMIT = { max: 120, timeWindow: '1 minute', keyGenerator } as const;
const CHECK_LIMIT = { max: 20, timeWindow: '10 minutes', keyGenerator } as const;
const START_LIMIT = { max: 10, timeWindow: '1 hour', keyGenerator } as const;
const CHANGE_LIMIT = { max: 60, timeWindow: '1 minute', keyGenerator } as const;
/** The start body can name up to a thousand folders. */
const START_BODY_LIMIT = 512 * 1024;
const MAX_SKIPPED = 1_000;
const MAX_FOLDER_PATH = 512;
const MAX_MONTHS = 120;

const source = {
  preset: z.string().min(1).max(32),
  host: z.string().trim().min(1).max(253).optional(),
  port: z.number().int().min(1).max(65_535).optional(),
  security: z.enum(['ssl', 'starttls']).optional(),
  username: z.string().trim().min(1).max(254),
  password: z.string().min(1).max(1_024),
};
const checkBody = z.strictObject(source);
const importId = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);
const startBody = z.strictObject({
  ...source,
  skipFolders: z.array(z.string().min(1).max(MAX_FOLDER_PATH)).max(MAX_SKIPPED),
  maxAgeMonths: z.number().int().min(1).max(MAX_MONTHS).nullable(),
  removeWhenDone: z.boolean(),
  sinceImportId: importId.optional(),
});
const idParams = z.strictObject({ id: importId });

interface Reply {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

const KEY_ADVICE = 'An administrator needs to check the key and that its allowed addresses include this server.';
const FIXED: Readonly<Record<string, Reply>> = {
  invalid_request: { status: 400, code: 'invalid_request', message: 'Check the details you entered and try again.' },
  host_not_allowed: {
    status: 422,
    code: 'host_not_allowed',
    message: "That server address is not allowed. Enter the provider's public IMAP server name (not an IP address or an internal name) with port 993 (SSL) or 143 (STARTTLS).",
  },
  dns: { status: 422, code: 'cannot_connect', message: 'That server name could not be found. Check the spelling.' },
  timeout: { status: 422, code: 'cannot_connect', message: 'The provider did not answer in time. Try again in a moment.' },
  too_many_folders: {
    status: 422,
    code: 'too_many_folders',
    message: 'This account has more than 1,000 folders, which is more than this page can list. Remove some folders or labels at the provider and try again.',
  },
  rate_limited: { status: 429, code: 'too_many_requests', message: 'Too many tries. Wait a few minutes and try again.' },
  too_many_imports: { status: 409, code: 'too_many_imports', message: `You already have ${MAX_ACTIVE_PER_USER} imports running. Wait for one to finish, or cancel one, then try again.` },
  no_folders: { status: 422, code: 'no_folders', message: 'There is no mail in the folders you chose. Tick at least one folder that has messages.' },
  exclude_too_long: { status: 422, code: 'exclude_too_long', message: 'That many skipped folders do not fit into the mailcow sync job (500 characters). Skip fewer folders.' },
  import_exists: {
    status: 409,
    code: 'import_exists',
    message: 'mailcow already has a sync job for this account in your mailbox. Remove it under Sync jobs in mailcow, or wait until it finishes, then try again.',
  },
  key_refused: { status: 503, code: 'mailcow_key_refused', message: `This webmail's mailcow API key was not accepted, so it cannot start imports. ${KEY_ADVICE}` },
  key_read_only: { status: 503, code: 'mailcow_key_read_only', message: 'The mailcow API key this webmail uses can only read. An administrator needs to give it read and write access.' },
  mailcow_unavailable: { status: 502, code: 'mailcow_unavailable', message: "The mail server's API did not answer properly. Try again in a moment." },
  mailcow_refused: {
    status: 502,
    code: 'mailcow_refused',
    message: 'mailcow did not create the sync job. Sync jobs may not be allowed for your mailbox, or mailcow did not accept the settings.',
  },
  not_found: { status: 404, code: 'not_found', message: 'That import was not found.' },
  still_active: { status: 409, code: 'still_active', message: 'That import is still running. Cancel it first.' },
  since_unavailable: { status: 409, code: 'since_unavailable', message: 'That earlier import cannot be continued. Only a finished import from the same provider can. Start a normal import instead.' },
  since_other_account: { status: 409, code: 'since_other_account', message: 'This is not the account that earlier import copied from. Sign in with the same account, or start a normal import.' },
};

/** The error codes the page tells apart for problems with the provider; every other problem is "import_failed". */
const PROVIDER_CODES: Readonly<Record<string, string>> = {
  wrong_password: 'login_failed',
  app_password_required: 'login_failed',
  imap_disabled: 'imap_disabled',
  too_many_connections: 'too_many_connections',
  provider_limit: 'provider_limit',
  cannot_connect: 'cannot_connect',
  tls_failed: 'tls_failed',
};

const isProblem = (reason: string): reason is ProblemCode => PROBLEM_CODES.some((code) => code === reason);

function replyFor(failure: Failed): Reply {
  const fixed = FIXED[failure.reason];
  if (fixed) return fixed;
  if (failure.reason === 'preset_unavailable') {
    const reason = failure.preset === undefined ? undefined : findPreset(failure.preset)?.unavailableReason;
    return { status: 409, code: 'preset_unavailable', message: reason ?? 'That provider cannot be imported with a password.' };
  }
  if (!isProblem(failure.reason)) return FIXED['invalid_request'] as Reply;
  const problem = describeProblem(failure.reason, failure.preset ?? 'custom');
  return { status: 422, code: PROVIDER_CODES[failure.reason] ?? 'import_failed', message: `${problem.title}. ${problem.detail}` };
}

/**
 * The mail import. Every route needs the signed-in session and the CSRF token like every other change, and acts on the signed-in
 * mailbox only: the person comes from the session, never from the request.
 *
 * - `GET  /api/import/mail/presets`           the providers, with what to do at each one.
 * - `POST /api/import/mail/check`             signs in at the provider and lists its folders. Changes nothing.
 * - `POST /api/import/mail/start`             signs in again, creates the mailcow sync job and starts following it.
 * - `GET  /api/import/mail/jobs`              the person's imports with their state.
 * - `POST /api/import/mail/jobs/:id/cancel`   stops an import that has not ended, or removes the saved connection of one that has.
 * - `DELETE /api/import/mail/jobs/:id`        takes an ended import off the list (and removes its saved connection, if it still has one).
 *
 * The provider's password is in the body of check and start only. It is not logged, not stored here, not in any answer, and
 * mailcow keeps it in the sync job until that job is deleted.
 */
export function registerImportRoutes(deps: ImportRouteDeps): void {
  const { app, mailImport, authorize, apiError } = deps;

  const refuse = (req: FastifyRequest, reply: FastifyReply, failure: Failed): FastifyReply => {
    const answer = replyFor(failure);
    if (failure.retryAfterSeconds !== undefined) void reply.header('Retry-After', String(failure.retryAfterSeconds));
    return reply.code(answer.status).send(apiError(answer.code, answer.message, req.id));
  };

  app.get(`${BASE}/presets`, { config: { rateLimit: READ_LIMIT } }, (req, reply) => {
    const session = authorize(req, reply);
    return session ? { presets: mailImport.presets() } : reply;
  });

  app.post(`${BASE}/check`, { config: { rateLimit: CHECK_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const body = checkBody.safeParse(req.body);
    if (!body.success) return refuse(req, reply, { ok: false, reason: 'invalid_request' });
    const result = await mailImport.check(requesterOf(req, session.username), body.data);
    return result.ok ? { folders: result.folders, totalMessages: result.totalMessages } : refuse(req, reply, result);
  });

  app.post(`${BASE}/start`, { bodyLimit: START_BODY_LIMIT, config: { rateLimit: START_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const body = startBody.safeParse(req.body);
    if (!body.success) return refuse(req, reply, { ok: false, reason: 'invalid_request' });
    const result = await mailImport.begin(requesterOf(req, session.username), body.data);
    return result.ok ? reply.code(201).send({ job: result.job }) : refuse(req, reply, result);
  });

  app.get(`${BASE}/jobs`, { config: { rateLimit: READ_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    return { jobs: await mailImport.list(requesterOf(req, session.username)) };
  });

  app.post(`${BASE}/jobs/:id/cancel`, { config: { rateLimit: CHANGE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const params = idParams.safeParse(req.params);
    if (!params.success) return refuse(req, reply, { ok: false, reason: 'not_found' });
    const result = await mailImport.cancel(requesterOf(req, session.username), params.data.id);
    return result.ok ? { job: result.job } : refuse(req, reply, result);
  });

  app.delete(`${BASE}/jobs/:id`, { config: { rateLimit: CHANGE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const params = idParams.safeParse(req.params);
    if (!params.success) return refuse(req, reply, { ok: false, reason: 'not_found' });
    const result = await mailImport.remove(requesterOf(req, session.username), params.data.id);
    return result.ok ? reply.code(204).send() : refuse(req, reply, result);
  });
}
