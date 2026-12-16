/**
 * Pure logic shared by everything that shows or runs reminders (snoozed messages and follow-ups): the shape of a job, what
 * the Reminders list and its reading pane show, whether the server or the open browser has to do a job, and what to tell the person about
 * background access. DOM-free.
 *
 * A job is {id, origin, kind, status, dueAt (ISO), createdAt, subject, error?, ...}. `origin` is 'server' (kept by this
 * webmail's backend, server/mailbox-jobs.ts) or 'local' (kept in settings.AstralMail.reminders when the server has no store). Snooze:
 * {from, folder, snoozed: {path, uid?}, flag, messageId?}. Follow-up: {to[], sentAt, days, sent?: {path, uid}, messageId?}.
 * status: waiting, working, returned, due or attention.
 */
import { describeCountdown, describeSendTime } from './compose-schedule';
import { followUpDueAt, noReplyText, recipientsLabel } from './followup-model';
import type { Formatter } from './format';
import { listTime } from './jobs-model';
import { SCHEDULE_SETTINGS_HASH } from './scheduled-model';
import type { Automatic, DetailModel } from './scheduled-model';

export interface ReminderJob {
  id: string;
  origin: string;
  kind: 'snooze' | 'followup';
  status: string;
  dueAt: string;
  createdAt: string;
  subject: string;
  error?: string;
  messageId?: string;
  /** Snooze: the sender. */
  from?: string;
  /** Snooze: where the message returns to. */
  folder?: string;
  snoozed?: { path: string; uid?: number };
  flag?: boolean;
  /** Follow-up: recipients, send time, days waited. */
  to?: string[];
  sentAt?: string;
  days?: number;
  sent?: { path: string; uid: number };
  possibleReplyFrom?: string;
}

export interface Background {
  ready: boolean;
  reason?: string;
}

export interface ReminderEnv {
  now: number;
  formatter: Formatter;
  timeZone: string;
  background: Background | null;
}

export interface ReminderAction {
  id: string;
  label: string;
  primary?: boolean;
}

export interface ReminderRow {
  key: string;
  seed: string;
  sender: string;
  subject: string;
  label: string;
  tone: string;
  time: string;
  iso: string;
  hint: string;
  urgent: boolean;
  aria: string;
  quick: { id: string; label: string; icon: string } | null;
}

/** A registration body (the same body the server takes): a snooze or a follow-up request. */
export type RegistrationBody = Record<string, unknown> & { kind: 'snooze' | 'followup' };

export const REMINDERS_SETTINGS_PATH = 'reminders';
/** Reminders kept in the person's settings when the server has no store (SOGo keeps the whole settings object). */
export const MAX_LOCAL_JOBS = 60;
/** How long a follow-up is left alone between reply checks while the app is open. */
export const REPLY_CHECK_MS = 10 * 60_000;
export const REMINDERS_SETTINGS_LINK = SCHEDULE_SETTINGS_HASH;

export const FALLBACK_TEXT =
  'Snoozed messages come back when you open Astral Mail, because background access is not set up.';

const STATUSES = new Set(['waiting', 'working', 'returned', 'due', 'attention']);
const MAX_TEXT = 400;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number = MAX_TEXT): string => (typeof value === 'string' ? value.slice(0, max) : '');
const isoOrNull = (value: unknown): string | null =>
  typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const positiveInt = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;

function normalizeJob(raw: unknown): ReminderJob | null {
  if (
    !isRecord(raw) ||
    typeof raw.id !== 'string' ||
    raw.id === '' ||
    (raw.kind !== 'snooze' && raw.kind !== 'followup')
  )
    return null;
  const dueAt = isoOrNull(raw.dueAt);
  if (dueAt === null) return null;
  const base = {
    id: text(raw.id, 64),
    origin: 'local',
    kind: raw.kind === 'snooze' ? ('snooze' as const) : ('followup' as const),
    status: typeof raw.status === 'string' && STATUSES.has(raw.status) ? raw.status : 'waiting',
    dueAt,
    createdAt: isoOrNull(raw.createdAt) ?? dueAt,
    subject: text(raw.subject, 200),
    ...(typeof raw.error === 'string' && raw.error !== '' ? { error: text(raw.error) } : {}),
    ...(typeof raw.messageId === 'string' && raw.messageId !== '' ? { messageId: text(raw.messageId, 512) } : {}),
  };
  if (raw.kind === 'snooze') {
    if (!isRecord(raw.snoozed) || typeof raw.snoozed.path !== 'string' || typeof raw.folder !== 'string') return null;
    return {
      ...base,
      from: text(raw.from, 200),
      folder: text(raw.folder, 512),
      snoozed: {
        path: text(raw.snoozed.path, 512),
        ...(positiveInt(raw.snoozed.uid) ? { uid: raw.snoozed.uid as number } : {}),
      },
      flag: raw.flag === true,
    };
  }
  const sentAt = isoOrNull(raw.sentAt);
  const to = Array.isArray(raw.to)
    ? (raw.to as unknown[])
        .filter((entry): entry is string => typeof entry === 'string' && entry.includes('@'))
        .map((entry) => entry.slice(0, 254))
        .slice(0, 10)
    : [];
  if (sentAt === null || to.length === 0 || typeof raw.days !== 'number' || !Number.isInteger(raw.days)) return null;
  const sent =
    isRecord(raw.sent) && typeof raw.sent.path === 'string' && positiveInt(raw.sent.uid)
      ? { path: text(raw.sent.path, 512), uid: raw.sent.uid as number }
      : undefined;
  const possibleFrom =
    typeof raw.possibleReplyFrom === 'string' && raw.possibleReplyFrom.includes('@')
      ? text(raw.possibleReplyFrom, 254)
      : '';
  return {
    ...base,
    to,
    sentAt,
    days: raw.days,
    ...(sent ? { sent } : {}),
    ...(possibleFrom === '' ? {} : { possibleReplyFrom: possibleFrom }),
  };
}

/** The clean list of reminders read from settings: invalid entries and repeated ids dropped, at most MAX_LOCAL_JOBS. */
export function normalizeLocalJobs(raw: unknown): ReminderJob[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const jobs: ReminderJob[] = [];
  for (const item of raw as unknown[]) {
    const job = normalizeJob(item);
    if (!job || seen.has(job.id)) continue;
    seen.add(job.id);
    jobs.push(job);
    if (jobs.length === MAX_LOCAL_JOBS) break;
  }
  return jobs;
}

/** A job as the settings store keeps it (no `origin`: that is decided by where it is read from). */
export function toStoredJob(job: ReminderJob): Omit<ReminderJob, 'origin'> {
  const { origin: _origin, ...stored } = job;
  return stored;
}

/** A new local job from a registration body (the same body the server takes). */
export function localJobFrom(body: RegistrationBody, id: string, now: number): ReminderJob {
  const base = { ...body, id, origin: 'local', status: 'waiting', createdAt: new Date(now).toISOString() };
  return (
    body.kind === 'snooze'
      ? base
      : { ...base, dueAt: new Date(followUpDueAt(Date.parse(String(body.sentAt)), Number(body.days))).toISOString() }
  ) as ReminderJob;
}

/** Marks every job from the server as such. */
export const serverJobs = (jobs: unknown): ReminderJob[] =>
  Array.isArray(jobs) ? (jobs as ReminderJob[]).map((job) => ({ ...job, origin: 'server' })) : [];

/** True when this server can do the job without the browser: it keeps the job and its background access is ready. */
export const handledByServer = (job: { origin: string }, background: Background | null | undefined): boolean =>
  job.origin === 'server' && background?.ready === true;

/** What the Reminders list needs from the browser right now. */
export function clientWork(
  jobs: ReminderJob[],
  background: Background | null | undefined,
  now: number,
): { returns: ReminderJob[]; replyChecksDue: ReminderJob[]; replyChecksEarly: ReminderJob[] } {
  const mine = jobs.filter((job) => job.status === 'waiting' && !handledByServer(job, background));
  const due = (job: ReminderJob): boolean => Date.parse(job.dueAt) <= now;
  return {
    returns: mine.filter((job) => job.kind === 'snooze' && due(job)),
    replyChecksDue: mine.filter((job) => job.kind === 'followup' && due(job)),
    // A reply that arrives early cancels the follow-up whoever would have looked at its time.
    replyChecksEarly: jobs.filter((job) => job.kind === 'followup' && job.status === 'waiting' && !due(job)),
  };
}

/** Jobs whose last check is old enough to be checked again. `checked` maps job id -> epoch ms of the last check. */
export const dueForCheck = (jobs: ReminderJob[], checked: ReadonlyMap<string, number>, now: number): ReminderJob[] =>
  jobs.filter((job) => now - (checked.get(job.id) ?? 0) >= REPLY_CHECK_MS);

/**
 * The jobs the person has to look at: failed ones and follow-ups nobody answered. They are what the sidebar counts.
 */
export const needsAction = (job: Pick<ReminderJob, 'kind' | 'status'>): boolean =>
  job.status === 'attention' || (job.kind === 'followup' && job.status === 'due');

export const needsActionCount = (jobs: ReminderJob[]): number => jobs.filter(needsAction).length;

/**
 * The list's sections, each soonest first: what needs action, snoozed messages, and follow-ups still waiting for a reply.
 * A job being handled right now is listed with the waiting ones.
 */
export function groupJobs(jobs: ReminderJob[]): {
  attention: ReminderJob[];
  snoozed: ReminderJob[];
  waiting: ReminderJob[];
} {
  const byTime = (a: ReminderJob, b: ReminderJob): number => Date.parse(a.dueAt) - Date.parse(b.dueAt);
  const live = jobs.filter((job) => job.status !== 'returned');
  return {
    attention: live.filter(needsAction).sort(byTime),
    snoozed: live.filter((job) => job.kind === 'snooze' && !needsAction(job)).sort(byTime),
    waiting: live.filter((job) => job.kind === 'followup' && !needsAction(job)).sort(byTime),
  };
}

/**
 * Jobs the person has not been told about: snoozed messages that came back (the server keeps them for a day) and follow-ups
 * that became due. `announced` is the set of ids already announced.
 */
export const unannounced = (jobs: ReminderJob[], announced: ReadonlySet<string>): ReminderJob[] =>
  jobs.filter(
    (job) =>
      !announced.has(job.id) &&
      ((job.kind === 'snooze' && job.status === 'returned') || (job.kind === 'followup' && job.status === 'due')),
  );

/** The toast for jobs that just came due or returned, or null for none. */
export function announcementText(jobs: ReminderJob[]): string | null {
  const [job] = jobs;
  if (job === undefined) return null;
  if (jobs.length > 1) return `${jobs.length} reminders are ready. Open Reminders to see them.`;
  if (job.kind === 'snooze') return `Back in your inbox: ${job.subject || 'a snoozed message'}`;
  if (job.possibleReplyFrom)
    return `A reply that looks like it came from ${job.possibleReplyFrom} arrived${job.subject ? ` to "${job.subject}"` : ''}. Open Reminders to check it.`;
  const to = (job.to ?? [])[0] ?? 'the recipient';
  return `No reply from ${to} yet${job.subject ? ` to "${job.subject}"` : ''}. Open Reminders to follow up.`;
}

const DETAIL: Record<string, string> = {
  rejected: 'Your mail server no longer accepts the app password for background access.',
  imap_rejected: 'The app password for background access does not allow IMAP.',
  unreadable: 'The app password for background access has to be entered again.',
  imap_unchecked: 'IMAP could not be reached when background access was last checked.',
};

const UNTIL_THEN = 'Until then, snoozed messages come back when you open Astral Mail.';
/** What to say while the server sets background access up by itself at sign-in, by the state it reported. `link`: Settings can help. */
const AUTOMATIC_TEXT: Record<string, { text: string; link: boolean }> = {
  setting_up: { text: `Background access is being set up. ${UNTIL_THEN}`, link: false },
  waiting: { text: `Background access is set up automatically when you sign in. ${UNTIL_THEN}`, link: true },
  failed: { text: `Background access could not be set up automatically. ${UNTIL_THEN}`, link: true },
  needs_attention: {
    text: `The app password for background access stopped working. It is replaced automatically when you sign in. ${UNTIL_THEN}`,
    link: true,
  },
};

/**
 * What to tell the person about background access in the Reminders list and in the snooze dialog.
 * `background` is what the server reported (null for a server without a store or before the first answer), `serverStore`
 * whether this webmail server can keep reminders at all (scheduled send is on), `automatic` what the server reported about
 * setting the app password up at sign-in. Returns null when the server does it all by itself.
 */
export function backgroundNotice(
  background: Background | null,
  serverStore: boolean,
  automatic: (Pick<Automatic, 'state'> & Partial<Automatic>) | null = null,
): { text: string; link: boolean } | null {
  if (!serverStore) return { text: FALLBACK_TEXT, link: false };
  if (background === null) return null;
  if (background.ready) return null;
  if (background.reason === 'no_imap')
    return { text: `${FALLBACK_TEXT} The administrator of this webmail has not set up IMAP access.`, link: false };
  const pending = automatic ? AUTOMATIC_TEXT[automatic.state] : undefined;
  if (pending && ['no_credential', 'rejected', 'unreadable'].includes(background.reason ?? '')) return pending;
  const detail = DETAIL[background.reason ?? ''];
  return { text: detail ? `${detail} ${FALLBACK_TEXT}` : FALLBACK_TEXT, link: true };
}

const STATUS_LABELS: Record<string, string> = {
  waiting: 'Waiting',
  working: 'Working',
  returned: 'Back in your folder',
  due: 'No reply',
  attention: 'Needs attention',
};

/** The label on a row's status chip. */
export function statusLabel(job: ReminderJob): string {
  if (job.kind === 'snooze') return needsAction(job) ? (STATUS_LABELS.attention ?? '') : 'Snoozed';
  if (job.status === 'due') return job.possibleReplyFrom ? 'Possible reply' : (STATUS_LABELS.due ?? '');
  if (job.status === 'attention') return STATUS_LABELS.attention ?? '';
  return 'Waiting for a reply';
}

// ---- The Reminders screen: list rows, filters, reading pane and actions ----

const isSnooze = (job: ReminderJob): boolean => job.kind === 'snooze' && !needsAction(job);
const isWaitingFollowUp = (job: ReminderJob): boolean => job.kind === 'followup' && !needsAction(job);

/** What the filter menu and the select menu offer, in order. `test` tells whether a job belongs. */
export const REMINDER_FILTERS: { id: string; label: string; test: (job: ReminderJob) => boolean }[] = [
  { id: 'all', label: 'All', test: () => true },
  { id: 'attention', label: 'Needs attention', test: needsAction },
  { id: 'snoozed', label: 'Snoozed', test: isSnooze },
  { id: 'waiting', label: 'Waiting for a reply', test: isWaitingFollowUp },
];

/** The jobs in the order the list shows them: what needs action, then snoozed messages, then follow-ups, each soonest first. */
export function orderedJobs(jobs: ReminderJob[]): ReminderJob[] {
  const groups = groupJobs(jobs);
  return [...groups.attention, ...groups.snoozed, ...groups.waiting];
}

export const folderLabel = (path: string): string =>
  path.toUpperCase() === 'INBOX' ? 'Inbox' : (path.split('/').at(-1) ?? path);

/** The color of a job's chip: snoozed purple, a follow-up with no reply amber, anything that failed red, a follow-up still waiting blue. */
export function reminderTone(job: ReminderJob): string {
  if (job.kind === 'followup' && job.status === 'due') return 'amber';
  if (needsAction(job)) return 'red';
  return job.kind === 'snooze' ? 'purple' : 'blue';
}

/** Whether a snoozed message can be brought back now. */
export const canUnsnooze = (job: ReminderJob): boolean => job.kind === 'snooze' && !needsAction(job);

/** Whether the person can pick a new time: for a snoozed message, or to be reminded again about a follow-up nobody answered. */
export const canChangeTime = (job: ReminderJob): boolean =>
  canUnsnooze(job) || (job.kind === 'followup' && job.status === 'due');

/** The time left or what is happening to a job that is waiting for its time. Empty for any other job. */
function waitingHint(job: ReminderJob, env: ReminderEnv): string {
  if (job.status !== 'waiting') return '';
  const due = Date.parse(job.dueAt);
  if (due > env.now) return describeCountdown(due - env.now);
  return handledByServer(job, env.background) ? 'being handled' : 'any moment now';
}

/**
 * What can be done with one job, in the order the buttons show. `id` is the name the screen dispatches on; `primary` marks
 * the main button. Open actions are links, which the screen gives an address.
 */
export function reminderActions(job: ReminderJob): ReminderAction[] {
  if (job.kind === 'snooze') {
    if (needsAction(job))
      return [
        { id: 'try-again', label: 'Try again', primary: true },
        { id: 'open-folder', label: 'Open Snoozed' },
        { id: 'remove', label: 'Remove' },
      ];
    return [
      { id: 'unsnooze', label: 'Unsnooze', primary: true },
      { id: 'change-time', label: 'Change time' },
      ...(job.snoozed?.uid ? [{ id: 'open', label: 'Open message' }] : []),
    ];
  }
  const open = job.sent ? [{ id: 'open', label: 'Open sent message' }] : [];
  if (job.status === 'due') {
    return [
      { id: 'nudge', label: 'Send a nudge', primary: true },
      { id: 'snooze-again', label: 'Remind me again' },
      { id: 'replied', label: 'Mark as replied' },
      ...open,
      { id: 'remove', label: 'Dismiss' },
    ];
  }
  if (job.status === 'attention')
    return [{ id: 'try-again', label: 'Try again', primary: true }, ...open, { id: 'remove', label: 'Remove' }];
  return [...open, { id: 'remove', label: 'Cancel reminder' }];
}

/** The label of the toolbar button that dismisses these jobs. */
export function reminderRemoveLabel(jobs: ReminderJob[]): string {
  const labels = new Set(
    jobs.map((job) => reminderActions(job).find((action) => action.id === 'remove')?.label).filter(Boolean),
  );
  return labels.size === 1 ? ([...labels][0] ?? 'Dismiss') : 'Dismiss';
}

/** Whether the toolbar's dismiss button has something to do for this job. */
export const canDismiss = (job: ReminderJob): boolean => reminderActions(job).some((action) => action.id === 'remove');

/**
 * One row of the list. `env` is {now, formatter, timeZone, background}: the clock, the person's date format and zone, and
 * what the server reported about background access. `quick` is the one action shown when the row is pointed at (null when there is none).
 */
export function reminderRow(job: ReminderJob, env: ReminderEnv): ReminderRow {
  const sender =
    job.kind === 'snooze'
      ? job.from || 'Snoozed message'
      : `To: ${recipientsLabel(job.to ?? []) || 'unknown recipient'}`;
  const subject = job.subject || '(no subject)';
  const label = statusLabel(job);
  const hint = waitingHint(job, env);
  return {
    key: job.id,
    seed: job.kind === 'snooze' ? job.from || job.id : (job.to?.[0] ?? job.id),
    sender,
    subject,
    label,
    tone: reminderTone(job),
    time: listTime(Date.parse(job.dueAt), env.now, env.formatter, env.timeZone),
    iso: job.dueAt,
    hint,
    urgent: needsAction(job),
    aria: `${sender}: ${subject}. ${label}${hint ? `, ${hint}` : ''}`,
    quick: canUnsnooze(job)
      ? { id: 'unsnooze', label: 'Unsnooze', icon: 'bell-off' }
      : canDismiss(job)
        ? { id: 'remove', label: reminderRemoveLabel([job]), icon: 'trash' }
        : null,
  };
}

function stateText(job: ReminderJob): string {
  if (job.kind === 'snooze') {
    return needsAction(job)
      ? 'It could not be brought back just now.'
      : `Waiting in the Snoozed folder. It returns to ${folderLabel(job.folder ?? '')}${job.flag ? ', starred,' : ''} as unread at the time shown.`;
  }
  if (job.status === 'due') return noReplyText(job);
  if (job.status === 'attention') return 'The reply check could not be done.';
  return 'Checked at the time shown. If nobody has replied by then, it moves to Needs attention.';
}

/**
 * The reading pane for one job.
 */
export function reminderDetail(job: ReminderJob, env: ReminderEnv): DetailModel {
  const due = Date.parse(job.dueAt);
  const snooze = job.kind === 'snooze';
  const people = snooze ? [] : (job.to ?? []);
  const facts = [
    ...(snooze
      ? job.from
        ? [{ label: 'From', text: job.from }]
        : []
      : [{ label: people.length > 1 ? `To (${people.length})` : 'To', chips: people }]),
    ...(snooze
      ? []
      : [{ label: 'Sent', text: describeSendTime(Date.parse(job.sentAt ?? ''), env.formatter, env.timeZone) }]),
    {
      label: snooze ? 'Returns' : 'Reminder',
      text: describeSendTime(due, env.formatter, env.timeZone),
      hint: waitingHint(job, env),
    },
    ...(snooze
      ? [{ label: 'Returns to', text: `${folderLabel(job.folder ?? '')}${job.flag ? ', starred' : ''}` }]
      : [{ label: 'Wait', text: `${job.days === 1 ? 'A day' : `${job.days} days`} for a reply` }]),
    { label: 'State', text: stateText(job) },
  ];
  const notes = [
    ...(job.error ? [{ tone: 'error', text: job.error }] : []),
    ...(job.kind === 'followup' && job.status === 'due' && job.possibleReplyFrom
      ? [
          {
            tone: 'info',
            text: 'It could not be confirmed as an answer to your message, because the sender of an email can be faked. Mark it as replied if it is the reply you wanted.',
          },
        ]
      : []),
  ];
  return {
    eyebrow: snooze ? 'Snoozed message' : 'Follow-up',
    title: job.subject || '(no subject)',
    chips: [{ label: statusLabel(job), tone: reminderTone(job) }],
    facts,
    notes,
    footnote: '',
    actions: reminderActions(job),
  };
}

/** The page title: the name, and how many reminders need action. */
export function remindersTitle(jobs: ReminderJob[]): string {
  const count = needsActionCount(jobs);
  return count > 0 ? `Reminders (${count})` : 'Reminders';
}
