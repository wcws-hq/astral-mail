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
import { describeCountdown, describeSendTime } from './compose-schedule.js';
import { followUpDueAt, noReplyText, recipientsLabel } from './followup-model.js';
import { listTime } from './jobs-model.js';
import { SCHEDULE_SETTINGS_HASH } from './scheduled-model.js';

export const REMINDERS_SETTINGS_PATH = 'reminders';
/** Reminders kept in the person's settings when the server has no store (SOGo keeps the whole settings object). */
export const MAX_LOCAL_JOBS = 60;
/** How long a follow-up is left alone between reply checks while the app is open. */
export const REPLY_CHECK_MS = 10 * 60_000;
export const REMINDERS_SETTINGS_LINK = SCHEDULE_SETTINGS_HASH;

export const FALLBACK_TEXT = 'Snoozed messages come back when you open Astral Mail, because background access is not set up.';

const STATUSES = new Set(['waiting', 'working', 'returned', 'due', 'attention']);
const MAX_TEXT = 400;

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value, max = MAX_TEXT) => (typeof value === 'string' ? value.slice(0, max) : '');
const isoOrNull = (value) => (typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null);
const positiveInt = (value) => (Number.isInteger(value) && value > 0 ? value : undefined);

function normalizeJob(raw) {
  if (!isRecord(raw) || typeof raw.id !== 'string' || raw.id === '' || (raw.kind !== 'snooze' && raw.kind !== 'followup')) return null;
  const dueAt = isoOrNull(raw.dueAt);
  if (dueAt === null) return null;
  const base = {
    id: text(raw.id, 64),
    origin: 'local',
    kind: raw.kind,
    status: STATUSES.has(raw.status) ? raw.status : 'waiting',
    dueAt,
    createdAt: isoOrNull(raw.createdAt) ?? dueAt,
    subject: text(raw.subject, 200),
    ...(typeof raw.error === 'string' && raw.error !== '' ? { error: text(raw.error) } : {}),
    ...(typeof raw.messageId === 'string' && raw.messageId !== '' ? { messageId: text(raw.messageId, 512) } : {}),
  };
  if (raw.kind === 'snooze') {
    if (!isRecord(raw.snoozed) || typeof raw.snoozed.path !== 'string' || typeof raw.folder !== 'string') return null;
    return { ...base, from: text(raw.from, 200), folder: text(raw.folder, 512), snoozed: { path: text(raw.snoozed.path, 512), ...(positiveInt(raw.snoozed.uid) ? { uid: raw.snoozed.uid } : {}) }, flag: raw.flag === true };
  }
  const sentAt = isoOrNull(raw.sentAt);
  const to = Array.isArray(raw.to) ? raw.to.filter((entry) => typeof entry === 'string' && entry.includes('@')).map((entry) => entry.slice(0, 254)).slice(0, 10) : [];
  if (sentAt === null || to.length === 0 || !Number.isInteger(raw.days)) return null;
  const sent = isRecord(raw.sent) && typeof raw.sent.path === 'string' && positiveInt(raw.sent.uid) ? { path: text(raw.sent.path, 512), uid: raw.sent.uid } : undefined;
  const possibleFrom = typeof raw.possibleReplyFrom === 'string' && raw.possibleReplyFrom.includes('@') ? text(raw.possibleReplyFrom, 254) : '';
  return { ...base, to, sentAt, days: raw.days, ...(sent ? { sent } : {}), ...(possibleFrom === '' ? {} : { possibleReplyFrom: possibleFrom }) };
}

/** The clean list of reminders read from settings: invalid entries and repeated ids dropped, at most MAX_LOCAL_JOBS. */
export function normalizeLocalJobs(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const jobs = [];
  for (const item of raw) {
    const job = normalizeJob(item);
    if (!job || seen.has(job.id)) continue;
    seen.add(job.id);
    jobs.push(job);
    if (jobs.length === MAX_LOCAL_JOBS) break;
  }
  return jobs;
}

/** A job as the settings store keeps it (no `origin`: that is decided by where it is read from). */
export function toStoredJob(job) {
  const stored = { ...job };
  delete stored.origin;
  return stored;
}

/** A new local job from a registration body (the same body the server takes). */
export function localJobFrom(body, id, now) {
  const base = { ...body, id, origin: 'local', status: 'waiting', createdAt: new Date(now).toISOString() };
  return body.kind === 'snooze' ? base : { ...base, dueAt: new Date(followUpDueAt(Date.parse(body.sentAt), body.days)).toISOString() };
}

/** Marks every job from the server as such. */
export const serverJobs = (jobs) => (Array.isArray(jobs) ? jobs.map((job) => ({ ...job, origin: 'server' })) : []);

/** True when this server can do the job without the browser: it keeps the job and its background access is ready. */
export const handledByServer = (job, background) => job.origin === 'server' && background?.ready === true;

/** What the Reminders list needs from the browser right now. */
export function clientWork(jobs, background, now) {
  const mine = jobs.filter((job) => job.status === 'waiting' && !handledByServer(job, background));
  const due = (job) => Date.parse(job.dueAt) <= now;
  return {
    returns: mine.filter((job) => job.kind === 'snooze' && due(job)),
    replyChecksDue: mine.filter((job) => job.kind === 'followup' && due(job)),
    // A reply that arrives early cancels the follow-up whoever would have looked at its time.
    replyChecksEarly: jobs.filter((job) => job.kind === 'followup' && job.status === 'waiting' && !due(job)),
  };
}

/** Jobs whose last check is old enough to be checked again. `checked` maps job id -> epoch ms of the last check. */
export const dueForCheck = (jobs, checked, now) => jobs.filter((job) => now - (checked.get(job.id) ?? 0) >= REPLY_CHECK_MS);

/**
 * The jobs the person has to look at: failed ones and follow-ups nobody answered. They are what the sidebar counts.
 */
export const needsAction = (job) => job.status === 'attention' || (job.kind === 'followup' && job.status === 'due');

export const needsActionCount = (jobs) => jobs.filter(needsAction).length;

/**
 * The list's sections, each soonest first: what needs action, snoozed messages, and follow-ups still waiting for a reply.
 * A job being handled right now is listed with the waiting ones.
 */
export function groupJobs(jobs) {
  const byTime = (a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt);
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
export const unannounced = (jobs, announced) => jobs.filter((job) => !announced.has(job.id) && ((job.kind === 'snooze' && job.status === 'returned') || (job.kind === 'followup' && job.status === 'due')));

/** The toast for jobs that just came due or returned, or null for none. */
export function announcementText(jobs) {
  if (jobs.length === 0) return null;
  if (jobs.length > 1) return `${jobs.length} reminders are ready. Open Reminders to see them.`;
  const [job] = jobs;
  if (job.kind === 'snooze') return `Back in your inbox: ${job.subject || 'a snoozed message'}`;
  if (job.possibleReplyFrom) return `A reply that looks like it came from ${job.possibleReplyFrom} arrived${job.subject ? ` to "${job.subject}"` : ''}. Open Reminders to check it.`;
  const to = (job.to ?? [])[0] ?? 'the recipient';
  return `No reply from ${to} yet${job.subject ? ` to "${job.subject}"` : ''}. Open Reminders to follow up.`;
}

const DETAIL = {
  rejected: 'Your mail server no longer accepts the app password for background access.',
  imap_rejected: 'The app password for background access does not allow IMAP.',
  unreadable: 'The app password for background access has to be entered again.',
  imap_unchecked: 'IMAP could not be reached when background access was last checked.',
};

const UNTIL_THEN = 'Until then, snoozed messages come back when you open Astral Mail.';
/** What to say while the server sets background access up by itself at sign-in, by the state it reported. `link`: Settings can help. */
const AUTOMATIC_TEXT = {
  setting_up: { text: `Background access is being set up. ${UNTIL_THEN}`, link: false },
  waiting: { text: `Background access is set up automatically when you sign in. ${UNTIL_THEN}`, link: true },
  failed: { text: `Background access could not be set up automatically. ${UNTIL_THEN}`, link: true },
  needs_attention: { text: `The app password for background access stopped working. It is replaced automatically when you sign in. ${UNTIL_THEN}`, link: true },
};

/**
 * What to tell the person about background access in the Reminders list and in the snooze dialog.
 * @param {{ready: boolean, reason: string} | null} background what the server reported; null for a server without a store or before the first answer
 * @param {boolean} serverStore whether this webmail server can keep reminders at all (scheduled send is on)
 * @param {{state: string} | null} [automatic] what the server reported about setting the app password up at sign-in; null when it does not
 * @returns {{text: string, link: boolean} | null} null when the server does it all by itself
 */
export function backgroundNotice(background, serverStore, automatic = null) {
  if (!serverStore) return { text: FALLBACK_TEXT, link: false };
  if (background === null) return null;
  if (background.ready) return null;
  if (background.reason === 'no_imap') return { text: `${FALLBACK_TEXT} The administrator of this webmail has not set up IMAP access.`, link: false };
  const pending = automatic ? AUTOMATIC_TEXT[automatic.state] : undefined;
  if (pending && ['no_credential', 'rejected', 'unreadable'].includes(background.reason)) return pending;
  const detail = DETAIL[background.reason];
  return { text: detail ? `${detail} ${FALLBACK_TEXT}` : FALLBACK_TEXT, link: true };
}

const STATUS_LABELS = { waiting: 'Waiting', working: 'Working', returned: 'Back in your folder', due: 'No reply', attention: 'Needs attention' };

/** The label on a row's status chip. */
export function statusLabel(job) {
  if (job.kind === 'snooze') return needsAction(job) ? STATUS_LABELS.attention : 'Snoozed';
  if (job.status === 'due') return job.possibleReplyFrom ? 'Possible reply' : STATUS_LABELS.due;
  if (job.status === 'attention') return STATUS_LABELS.attention;
  return 'Waiting for a reply';
}

// ---- The Reminders screen: list rows, filters, reading pane and actions ----

const isSnooze = (job) => job.kind === 'snooze' && !needsAction(job);
const isWaitingFollowUp = (job) => job.kind === 'followup' && !needsAction(job);

/** What the filter menu and the select menu offer, in order. `test` tells whether a job belongs. */
export const REMINDER_FILTERS = [
  { id: 'all', label: 'All', test: () => true },
  { id: 'attention', label: 'Needs attention', test: needsAction },
  { id: 'snoozed', label: 'Snoozed', test: isSnooze },
  { id: 'waiting', label: 'Waiting for a reply', test: isWaitingFollowUp },
];

/** The jobs in the order the list shows them: what needs action, then snoozed messages, then follow-ups, each soonest first. */
export function orderedJobs(jobs) {
  const groups = groupJobs(jobs);
  return [...groups.attention, ...groups.snoozed, ...groups.waiting];
}

export const folderLabel = (path) => (path.toUpperCase() === 'INBOX' ? 'Inbox' : (path.split('/').at(-1) ?? path));

/** The color of a job's chip: snoozed purple, a follow-up with no reply amber, anything that failed red, a follow-up still waiting blue. */
export function reminderTone(job) {
  if (job.kind === 'followup' && job.status === 'due') return 'amber';
  if (needsAction(job)) return 'red';
  return job.kind === 'snooze' ? 'purple' : 'blue';
}

/** Whether a snoozed message can be brought back now. */
export const canUnsnooze = (job) => job.kind === 'snooze' && !needsAction(job);

/** Whether the person can pick a new time: for a snoozed message, or to be reminded again about a follow-up nobody answered. */
export const canChangeTime = (job) => canUnsnooze(job) || (job.kind === 'followup' && job.status === 'due');

/** The time left or what is happening to a job that is waiting for its time. Empty for any other job. */
function waitingHint(job, env) {
  if (job.status !== 'waiting') return '';
  const due = Date.parse(job.dueAt);
  if (due > env.now) return describeCountdown(due - env.now);
  return handledByServer(job, env.background) ? 'being handled' : 'any moment now';
}

/**
 * What can be done with one job, in the order the buttons show. `id` is the name the screen dispatches on; `primary` marks
 * the main button. Open actions are links, which the screen gives an address.
 * @returns {Array<{id: string, label: string, primary?: boolean}>}
 */
export function reminderActions(job) {
  if (job.kind === 'snooze') {
    if (needsAction(job)) return [{ id: 'try-again', label: 'Try again', primary: true }, { id: 'open-folder', label: 'Open Snoozed' }, { id: 'remove', label: 'Remove' }];
    return [{ id: 'unsnooze', label: 'Unsnooze', primary: true }, { id: 'change-time', label: 'Change time' }, ...(job.snoozed?.uid ? [{ id: 'open', label: 'Open message' }] : [])];
  }
  const open = job.sent ? [{ id: 'open', label: 'Open sent message' }] : [];
  if (job.status === 'due') {
    return [{ id: 'nudge', label: 'Send a nudge', primary: true }, { id: 'snooze-again', label: 'Remind me again' }, { id: 'replied', label: 'Mark as replied' }, ...open, { id: 'remove', label: 'Dismiss' }];
  }
  if (job.status === 'attention') return [{ id: 'try-again', label: 'Try again', primary: true }, ...open, { id: 'remove', label: 'Remove' }];
  return [...open, { id: 'remove', label: 'Cancel reminder' }];
}

/** The label of the toolbar button that dismisses these jobs. */
export function reminderRemoveLabel(jobs) {
  const labels = new Set(jobs.map((job) => reminderActions(job).find((action) => action.id === 'remove')?.label).filter(Boolean));
  return labels.size === 1 ? [...labels][0] : 'Dismiss';
}

/** Whether the toolbar's dismiss button has something to do for this job. */
export const canDismiss = (job) => reminderActions(job).some((action) => action.id === 'remove');

/**
 * One row of the list. `env` is {now, formatter, timeZone, background}: the clock, the person's date format and zone, and
 * what the server reported about background access. `quick` is the one action shown when the row is pointed at (null when there is none).
 * @returns {{key: string, seed: string, sender: string, subject: string, label: string, tone: string, time: string, iso: string, hint: string, urgent: boolean, aria: string, quick: {id: string, label: string, icon: string} | null}}
 */
export function reminderRow(job, env) {
  const sender = job.kind === 'snooze' ? job.from || 'Snoozed message' : `To: ${recipientsLabel(job.to ?? []) || 'unknown recipient'}`;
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
    quick: canUnsnooze(job) ? { id: 'unsnooze', label: 'Unsnooze', icon: 'bell-off' } : canDismiss(job) ? { id: 'remove', label: reminderRemoveLabel([job]), icon: 'trash' } : null,
  };
}

function stateText(job) {
  if (job.kind === 'snooze') {
    return needsAction(job)
      ? 'It could not be brought back just now.'
      : `Waiting in the Snoozed folder. It returns to ${folderLabel(job.folder)}${job.flag ? ', starred,' : ''} as unread at the time shown.`;
  }
  if (job.status === 'due') return noReplyText(job);
  if (job.status === 'attention') return 'The reply check could not be done.';
  return 'Checked at the time shown. If nobody has replied by then, it moves to Needs attention.';
}

/**
 * The reading pane for one job.
 * @returns {{eyebrow: string, title: string, chips: Array<{label: string, tone: string}>, facts: object[], notes: Array<{tone: string, text: string}>, footnote: string, actions: Array<{id: string, label: string, primary?: boolean}>}}
 */
export function reminderDetail(job, env) {
  const due = Date.parse(job.dueAt);
  const snooze = job.kind === 'snooze';
  const people = snooze ? [] : (job.to ?? []);
  const facts = [
    ...(snooze ? (job.from ? [{ label: 'From', text: job.from }] : []) : [{ label: people.length > 1 ? `To (${people.length})` : 'To', chips: people }]),
    ...(snooze ? [] : [{ label: 'Sent', text: describeSendTime(Date.parse(job.sentAt), env.formatter, env.timeZone) }]),
    { label: snooze ? 'Returns' : 'Reminder', text: describeSendTime(due, env.formatter, env.timeZone), hint: waitingHint(job, env) },
    ...(snooze ? [{ label: 'Returns to', text: `${folderLabel(job.folder)}${job.flag ? ', starred' : ''}` }] : [{ label: 'Wait', text: `${job.days === 1 ? 'A day' : `${job.days} days`} for a reply` }]),
    { label: 'State', text: stateText(job) },
  ];
  const notes = [
    ...(job.error ? [{ tone: 'error', text: job.error }] : []),
    ...(job.kind === 'followup' && job.status === 'due' && job.possibleReplyFrom
      ? [{ tone: 'info', text: 'It could not be confirmed as an answer to your message, because the sender of an email can be faked. Mark it as replied if it is the reply you wanted.' }]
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
export function remindersTitle(jobs) {
  const count = needsActionCount(jobs);
  return count > 0 ? `Reminders (${count})` : 'Reminders';
}
