import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { MIN_LEAD_MS, scheduleBody, type Scheduler, type ScheduleFailure } from './scheduler.ts';
import { requesterOf, type AppPasswords } from './app-password.ts';
import type { AutoSetup } from './auto-setup.ts';
import type { MessageProblem } from './schedule-message.ts';
import type { Session } from './sessions.ts';
import type { LoginThrottle } from './throttle.ts';

export interface ScheduleRouteDeps {
  readonly app: FastifyInstance;
  readonly scheduler: Scheduler;
  /** Creates and revokes the app password through the mailcow API. Absent when MAILCOW_API_KEY is not set. */
  readonly appPasswords: AppPasswords | undefined;
  /** Sets the app password up at sign-in. Absent unless BACKGROUND_ACCESS_AUTO_SETUP is on; removing the app password then also turns it off for that person. */
  readonly autoSetup: AutoSetup | undefined;
  /** The sign-in throttle: a wrong app password reaches the mail server's login protection just like a wrong password does. */
  readonly throttle: LoginThrottle;
  /** Largest message the queue accepts; bounds the size of a request body. */
  readonly maxMessageBytes: number;
  /** Answers 401/403 itself and returns undefined when there is no valid signed-in session with CSRF. */
  readonly authorize: (req: FastifyRequest, reply: FastifyReply) => Session | undefined;
  readonly apiError: (code: string, message: string, requestId: string) => { error: string; message: string; requestId: string };
  /** Ends the session and answers 401, for when SOGo no longer accepts it. */
  readonly endSession: (req: FastifyRequest, reply: FastifyReply, session: Session) => FastifyReply;
}

const WRITE_LIMIT = { max: 30, timeWindow: '1 minute' } as const;
const READ_LIMIT = { max: 600, timeWindow: '1 minute' } as const;
const CREDENTIAL_LIMIT = { max: 10, timeWindow: '1 minute' } as const;
const MAX_COMPOSED_BYTES = 10 * 1024 * 1024;
const BODY_ALLOWANCE = 64 * 1024;
const MAX_PASSWORD_CHARS = 1024;
const MS_PER_SECOND = 1000;

const credentialBody = z.strictObject({ password: z.string().min(1).max(MAX_PASSWORD_CHARS) });
const settingsBody = z.strictObject({ copyToSelf: z.boolean() });

interface Failure {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

const NEEDS_CREDENTIAL = 'Add an app password in Settings, Scheduled send, first.';
const FAILURES: Readonly<Record<Exclude<ScheduleFailure, 'session_ended'>, Failure>> = {
  no_credential: { status: 409, code: 'no_credential', message: NEEDS_CREDENTIAL },
  credential_rejected: { status: 409, code: 'credential_rejected', message: 'The mail server no longer accepts your app password. Enter a new one in Settings, Scheduled send.' },
  credential_unreadable: { status: 409, code: 'credential_unreadable', message: 'Your app password has to be entered again in Settings, Scheduled send.' },
  too_soon: { status: 400, code: 'invalid_time', message: `Choose a time at least ${MIN_LEAD_MS / MS_PER_SECOND} seconds from now.` },
  too_far: { status: 400, code: 'invalid_time', message: 'That time is too far ahead.' },
  invalid_message: { status: 400, code: 'invalid_request', message: 'That message cannot be scheduled.' },
  from_not_allowed: { status: 403, code: 'from_not_allowed', message: 'You can only schedule messages from your own addresses.' },
  unsupported_account: { status: 400, code: 'unsupported_account', message: 'Scheduled send works for your main mailbox only.' },
  invalid_draft: { status: 400, code: 'invalid_request', message: 'That message cannot be scheduled.' },
  attachment_unavailable: { status: 409, code: 'attachment_unavailable', message: 'An attachment could not be read from your draft. Remove it, attach it again and try once more.' },
  too_large: { status: 413, code: 'too_large', message: 'This message is too large to schedule.' },
  user_limit: { status: 429, code: 'schedule_limit', message: 'You have too many scheduled messages, or they are too large together. Cancel one first.' },
  busy: { status: 429, code: 'schedule_busy', message: 'Another message is still being scheduled. Try again in a moment.' },
  total_limit: { status: 429, code: 'schedule_limit', message: 'Scheduling is busy right now. Try again later.' },
  duplicate: { status: 409, code: 'already_scheduled', message: 'This message is already scheduled.' },
  unavailable: { status: 502, code: 'upstream_unavailable', message: 'The mail server did not respond. Try again in a moment.' },
};

const PROBLEM_MESSAGES: Readonly<Record<MessageProblem, string>> = {
  invalid_from: 'The From address is not valid.',
  invalid_reply_to: 'The Reply-To address is not valid.',
  invalid_recipient: 'One of the recipient addresses is not valid.',
  no_recipient: 'Add at least one recipient.',
  too_many_recipients: 'This message has too many recipients.',
  invalid_subject: 'The subject contains characters that are not allowed.',
  invalid_attachment: 'An attachment has a file name that is not allowed.',
};

/**
 * Schedule send: queue a composed message, list what is queued, cancel, and manage the app password the server sends with.
 * Every route needs a session and the CSRF token, and everything is limited to the signed-in user's own jobs. No route
 * returns a stored message or the app password.
 */
export function registerScheduleRoutes(deps: ScheduleRouteDeps): void {
  const { app, scheduler, appPasswords, autoSetup, throttle, authorize, apiError } = deps;
  const bodyLimit = Math.min(deps.maxMessageBytes, MAX_COMPOSED_BYTES) + BODY_ALLOWANCE;

  app.post('/api/scheduled', { bodyLimit, config: { rateLimit: WRITE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const parsed = scheduleBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(apiError('invalid_request', 'That message cannot be scheduled.', req.id));
    const result = await scheduler.schedule(session, parsed.data);
    if (result.ok) return reply.code(201).send(result.job);
    if (result.reason === 'session_ended') return deps.endSession(req, reply, session);
    const failure = FAILURES[result.reason];
    const message = result.reason === 'invalid_message' && result.problem ? PROBLEM_MESSAGES[result.problem] : failure.message;
    return reply.code(failure.status).send(apiError(failure.code, message, req.id));
  });

  app.get('/api/scheduled', { config: { rateLimit: READ_LIMIT } }, (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    void reply.header('cache-control', 'private, no-store');
    const automatic = autoSetup?.report(session.username);
    return {
      jobs: scheduler.list(session.username),
      credential: scheduler.credential(session.username),
      autoSetup: appPasswords ? { ...appPasswords.view(session.username), ...(automatic ? { automatic } : {}) } : null,
    };
  });

  app.delete('/api/scheduled/:id', { config: { rateLimit: READ_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const { id } = req.params as { id: string };
    const result = await scheduler.cancel(session.username, id);
    if (result === 'removed') return reply.code(204).send();
    if (result === 'busy') return reply.code(409).send(apiError('already_sending', 'This message is being sent right now.', req.id));
    return reply.code(404).send(apiError('not_found', 'Not found.', req.id));
  });

  /** Checks the app password and stores it. The answer is the status only; the password is never returned. */
  app.post('/api/scheduled/credential', { config: { rateLimit: CREDENTIAL_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const parsed = credentialBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(apiError('invalid_request', 'Enter the app password.', req.id));
    const reservation = throttle.reserve(req.ip, session.username);
    if (!reservation.allowed) {
      req.log.warn({ scope: reservation.scope }, 'app password check blocked by throttle');
      return reply
        .code(429)
        .header('Retry-After', String(reservation.retryAfterSeconds))
        .send(apiError('too_many_attempts', 'Too many attempts. Try again later.', req.id));
    }
    const result = await scheduler.saveCredential(session.username, parsed.data.password);
    if (result.ok) {
      // A pasted password replaces one this server made in mailcow: that one is deleted there too.
      await appPasswords?.afterReplace(requesterOf(req, session.username));
      // A refused IMAP login is a failed login at mailcow too, so that slot stays counted.
      if (result.credential.imap !== 'rejected') reservation.release();
      return result.credential;
    }
    if (result.reason === 'unreachable') {
      reservation.release();
      return reply.code(502).send(apiError('upstream_unavailable', 'The mail server could not be reached to check the app password. Try again in a moment.', req.id));
    }
    return reply
      .code(400)
      .send(apiError('credential_rejected', 'The mail server did not accept that app password for sending. Check that it allows SMTP, and that it is not your mailbox password.', req.id));
  });

  /** Logs in again with the stored app password, for example to see whether it was revoked in mailcow. */
  app.post('/api/scheduled/credential/test', { config: { rateLimit: CREDENTIAL_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    if (!scheduler.credential(session.username).configured) return reply.code(409).send(apiError('no_credential', NEEDS_CREDENTIAL, req.id));
    const reservation = throttle.reserve(req.ip, session.username);
    if (!reservation.allowed) {
      return reply
        .code(429)
        .header('Retry-After', String(reservation.retryAfterSeconds))
        .send(apiError('too_many_attempts', 'Too many attempts. Try again later.', req.id));
    }
    const result = await scheduler.testCredential(session.username);
    if (result.ok) {
      if (result.credential.imap !== 'rejected') reservation.release();
      return result.credential;
    }
    if (result.reason === 'unreachable') {
      reservation.release();
      return reply.code(502).send(apiError('upstream_unavailable', 'The mail server could not be reached. Try again in a moment.', req.id));
    }
    if (result.reason === 'unreadable') {
      reservation.release();
      return reply.code(409).send(apiError('credential_unreadable', 'Your app password has to be entered again.', req.id));
    }
    return reply.code(409).send(apiError('credential_rejected', 'The mail server no longer accepts this app password. Enter a new one.', req.id));
  });

  app.delete('/api/scheduled/credential', { config: { rateLimit: WRITE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    if (appPasswords) {
      // Turned off first: a sign-in that comes in between must not set it up again, and the person asked for it to stay off.
      await autoSetup?.setEnabled(session.username, false);
      const { cancelled, revocation } = await appPasswords.remove(requesterOf(req, session.username));
      return { removed: true, cancelled, revocation };
    }
    const failed = await scheduler.removeCredential(session.username);
    return { removed: true, cancelled: failed, revocation: 'none' };
  });

  app.put('/api/scheduled/settings', { config: { rateLimit: WRITE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const parsed = settingsBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(apiError('invalid_request', 'That setting is not valid.', req.id));
    if (!(await scheduler.setCopyToSelf(session.username, parsed.data.copyToSelf))) {
      return reply.code(409).send(apiError('no_credential', NEEDS_CREDENTIAL, req.id));
    }
    return scheduler.credential(session.username);
  });
}
