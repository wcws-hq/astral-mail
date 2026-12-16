import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { changeBody, registerBody, type MailboxJobs } from './mailbox-jobs.ts';
import type { Session } from './sessions.ts';

export interface ReminderRouteDeps {
  readonly app: FastifyInstance;
  readonly jobs: MailboxJobs;
  /** Answers 401/403 itself and returns undefined when there is no valid signed-in session with CSRF. */
  readonly authorize: (req: FastifyRequest, reply: FastifyReply) => Session | undefined;
  readonly apiError: (code: string, message: string, requestId: string) => { error: string; message: string; requestId: string };
}

const WRITE_LIMIT = { max: 120, timeWindow: '1 minute' } as const;
const READ_LIMIT = { max: 600, timeWindow: '1 minute' } as const;
const BODY_LIMIT = 16 * 1024;

/**
 * Reminders: snoozed messages and follow-ups the server keeps for the signed-in user. Every route needs a session and the
 * CSRF token, and everything is limited to the user's own jobs. A job only holds the Message-ID, a truncated subject, the
 * sender or recipients and folder names, never a message body. These routes never move mail: the browser does that
 * with the live session (and tells the server), or the worker does it with the stored app password.
 */
export function registerReminderRoutes(deps: ReminderRouteDeps): void {
  const { app, jobs, authorize, apiError } = deps;

  app.get('/api/reminders', { config: { rateLimit: READ_LIMIT } }, (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    void reply.header('cache-control', 'private, no-store');
    return { jobs: jobs.list(session.username), background: jobs.background(session.username) };
  });

  app.post('/api/reminders', { bodyLimit: BODY_LIMIT, config: { rateLimit: WRITE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const parsed = registerBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(apiError('invalid_request', 'That reminder is not valid.', req.id));
    const result = await jobs.register(session.username, parsed.data);
    if (result.ok) return reply.code(201).send(result.job);
    if (result.reason === 'invalid_time') return reply.code(400).send(apiError('invalid_time', 'Choose a time that is not in the past and within a year.', req.id));
    return reply.code(429).send(apiError('reminder_limit', 'You have too many reminders. Remove some first.', req.id));
  });

  app.patch('/api/reminders/:id', { bodyLimit: BODY_LIMIT, config: { rateLimit: WRITE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const parsed = changeBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send(apiError('invalid_request', 'That change is not valid.', req.id));
    const { id } = req.params as { id: string };
    const result = await jobs.change(session.username, id, parsed.data);
    if (result.ok) return result.job;
    if (result.reason === 'not_found') return reply.code(404).send(apiError('not_found', 'Not found.', req.id));
    if (result.reason === 'busy') return reply.code(409).send(apiError('busy', 'This reminder is being handled right now. Try again in a moment.', req.id));
    if (result.reason === 'invalid_time') return reply.code(400).send(apiError('invalid_time', 'Choose a time that is not in the past and within a year.', req.id));
    return reply.code(409).send(apiError('not_allowed', 'That change is not possible for this reminder.', req.id));
  });

  app.delete('/api/reminders/:id', { config: { rateLimit: WRITE_LIMIT } }, async (req, reply) => {
    const session = authorize(req, reply);
    if (!session) return reply;
    const { id } = req.params as { id: string };
    const result = await jobs.remove(session.username, id);
    if (result === 'removed') return reply.code(204).send();
    if (result === 'busy') return reply.code(409).send(apiError('busy', 'This reminder is being handled right now. Try again in a moment.', req.id));
    return reply.code(404).send(apiError('not_found', 'Not found.', req.id));
  });
}
