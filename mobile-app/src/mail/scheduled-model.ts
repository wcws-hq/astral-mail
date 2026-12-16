/**
 * Pure logic for scheduled send that the dialog, the Scheduled screen and the Settings card share: whether the app
 * password is ready, how its state is worded, which failed messages the person has not been told about yet, and what
 * the Scheduled list and its reading pane show for a job.
 */
import { describeCountdown, describeSendTime } from './compose-schedule';
import type { Formatter } from './format';
import { listTime } from './jobs-model';
import { addressLabel, parseAddress } from './messages';

/** What the server reported about automatic setup, or null when the server does not set it up at sign-in. */
export interface Automatic {
  enabled: boolean;
  state: string;
  reason?: string;
  retryAfterSeconds?: number;
  justCreated?: boolean;
}

/** The credential status the server reported for scheduled send. */
export interface Credential {
  configured?: boolean;
  state?: string;
  configuredAt?: string;
  source?: string;
  imapAvailable?: boolean;
  imap?: string;
  copyToSelf?: boolean;
}

export interface AutoSetup {
  pendingRemovals?: number;
  state?: string;
  retryAfterSeconds?: number;
  imap?: boolean;
  appName?: string;
}

export interface ScheduledJob {
  id: string;
  status: string;
  sendAt: string;
  summary: { to: string[]; subject?: string };
  draft?: unknown;
  error?: string;
  note?: string;
  copy?: string;
}

export interface ScheduleEnv {
  now: number;
  formatter: Formatter;
  timeZone: string;
}

export type Tone = 'ok' | 'warn' | 'off' | 'info';

export interface ScheduledRow {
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

export interface DetailFact {
  label: string;
  text?: string;
  chips?: string[];
  hint?: string;
}

export interface DetailModel {
  eyebrow: string;
  title: string;
  chips: { label: string; tone: string }[];
  facts: DetailFact[];
  notes: { tone: string; text: string }[];
  footnote: string;
  actions: { id: string; label: string; primary?: boolean }[];
}

export const SCHEDULE_SETTINGS_HASH = '#/settings/scheduled-send';

export const STATUS_LABELS: Record<string, string> = {
  pending: 'Scheduled',
  sending: 'Sending',
  sent: 'Sent',
  failed: 'Not sent',
  attention: 'Needs attention',
};

/** Seen failures kept per person, so the list in local storage cannot grow without bound. */
export const MAX_REMEMBERED_FAILURES = 200;

const NOT_SET_UP =
  'Scheduled send needs an app password from your mail server. You add it once in Settings, under Scheduled send.';
const REJECTED =
  'Your mail server no longer accepts the app password for scheduled send. Enter a new one in Settings, under Scheduled send.';
const UNREADABLE = 'The app password for scheduled send has to be entered again in Settings, under Scheduled send.';
const UNKNOWN = 'Scheduled send could not be checked right now. Close this and try again in a moment.';
const SETTING_UP = 'Background access is being set up, try again in a moment.';
const AUTO_WAITING =
  'Background access is not set up yet. It is set up automatically when you sign in, or you can set it up in Settings, under Scheduled send.';
const AUTO_FAILED =
  'Background access could not be set up automatically. Open Settings, under Scheduled send, to see why and to set it up yourself.';
const AUTO_OFF =
  'You turned off automatic setup of background access. Open Settings, under Scheduled send, to set it up.';
const AUTO_REPLACED =
  'The app password for scheduled send stopped working. It is replaced automatically the next time you sign in, or you can set it up again in Settings, under Scheduled send.';

/** The toast shown once, after the server set background access up by itself at sign-in. */
export const BACKGROUND_ON_TEXT =
  'Background access is on: scheduled send, snooze and follow-ups now work while you are away. You can turn this off in Settings.';

/** Why a message cannot be scheduled while automatic setup is on, or null when it does not change the answer. */
function automaticReason(credential: Credential, automatic: Automatic | null): string | null {
  if (!automatic) return null;
  const broken = credential.configured;
  if (automatic.state === 'setting_up') return SETTING_UP;
  if (automatic.state === 'failed') return AUTO_FAILED;
  if (automatic.state === 'needs_attention') return AUTO_REPLACED;
  if (broken) return null;
  if (automatic.state === 'off') return AUTO_OFF;
  return automatic.state === 'waiting' ? AUTO_WAITING : null;
}

/**
 * Whether a message can be scheduled now. When it cannot, `reason` is one plain sentence for the dialog.
 * `credential` is null when it is not known yet. `automatic` changes what the dialog says, so it never asks for a password
 * the server is setting up itself.
 */
export function scheduleReadiness(
  credential: Credential | null,
  automatic: Automatic | null = null,
): { ready: boolean; reason: string } {
  if (!credential) return { ready: false, reason: UNKNOWN };
  if (credential.configured && credential.state !== 'rejected' && credential.state !== 'unreadable')
    return { ready: true, reason: '' };
  const reason = automaticReason(credential, automatic);
  if (reason) return { ready: false, reason };
  if (!credential.configured) return { ready: false, reason: NOT_SET_UP };
  return { ready: false, reason: credential.state === 'rejected' ? REJECTED : UNREADABLE };
}

/**
 * The headline for the Settings card.
 * `autoSetupOffered` says whether the server can create the app password itself.
 */
export function describeCredential(
  credential: Credential | null | undefined,
  formatDate: (timestamp: number) => string,
  autoSetupOffered = false,
  automatic: Automatic | null = null,
): { tone: 'ok' | 'warn' | 'off'; title: string; detail: string } {
  const settingUp = automatic?.state === 'setting_up';
  if (!credential?.configured) {
    if (settingUp)
      return {
        tone: 'off',
        title: 'Being set up',
        detail: 'Background access is being set up for you. This takes a few seconds, and this page updates by itself.',
      };
    const how = autoSetupOffered
      ? 'Choose Set this up for me below, or add an app password by hand'
      : 'Add an app password below';
    const later = automatic?.state === 'waiting' ? ' It is also set up automatically the next time you sign in.' : '';
    return {
      tone: 'off',
      title: 'Not set up',
      detail: `${how} to turn on scheduled send.${later} Until then the Schedule send button explains what is missing.`,
    };
  }
  const since = credential.configuredAt ? `Added ${formatDate(Date.parse(credential.configuredAt))}.` : '';
  if (settingUp && (credential.state === 'rejected' || credential.state === 'unreadable')) {
    return {
      tone: 'warn',
      title: 'Being replaced',
      detail: 'The stored app password stopped working. A new one is being set up for you.',
    };
  }
  if (credential.state === 'rejected') {
    const next = automatic?.enabled
      ? 'It is replaced automatically the next time you sign in, or you can set up a new one below.'
      : 'Create a new one and enter it below.';
    return {
      tone: 'warn',
      title: 'The mail server refused it',
      detail: `Your mail server no longer accepts this app password, so scheduled messages are not sent. It may have been removed in mailcow. ${next}`,
    };
  }
  if (credential.state === 'unreadable') {
    return {
      tone: 'warn',
      title: 'Needs to be entered again',
      detail:
        'The stored app password cannot be read, for example after a change of the encryption key on the server. Enter it again below. Messages that were queued before are listed as needing attention.',
    };
  }
  const origin = credential.source === 'app' ? ' It was created for you in mailcow and this server manages it.' : '';
  return {
    tone: 'ok',
    title: 'Ready',
    detail:
      `${since} Scheduled messages are sent by this server with this app password, even when you are signed out.${origin}`.trim(),
  };
}

const MINUTE_SECONDS = 60;

/**
 * What automatic app password setup can do right now, from the server's `autoSetup` answer (null when the server has no mailcow API key).
 */
export function describeAutoSetup(autoSetup: AutoSetup | null): {
  canStart: boolean;
  notice: { tone: 'warn'; text: string } | null;
  pending: string | null;
} {
  if (!autoSetup) return { canStart: false, notice: null, pending: null };
  const count = autoSetup.pendingRemovals ?? 0;
  const pending =
    count > 0
      ? `${count === 1 ? 'An app password' : `${count} app passwords`} could not be deleted in mailcow yet. This server keeps trying, and you can try again now. Until it is gone, it still works in mailcow.`
      : null;
  if (autoSetup.state === 'unauthorized') {
    const minutes = Math.ceil((autoSetup.retryAfterSeconds ?? 0) / MINUTE_SECONDS);
    const wait =
      minutes > 0
        ? ` This server pauses before asking again: try in about ${minutes === 1 ? 'a minute' : `${minutes} minutes`}.`
        : '';
    return {
      canStart: minutes === 0,
      notice: {
        tone: 'warn',
        text: `mailcow did not accept this webmail's API key, so it cannot set this up. An administrator needs to check the key and that its allowed addresses include this server.${wait} You can still add an app password by hand.`,
      },
      pending,
    };
  }
  if (autoSetup.state === 'forbidden') {
    return {
      canStart: false,
      notice: {
        tone: 'warn',
        text: 'The mailcow API key this webmail uses can only read, so it cannot create app passwords. An administrator needs to give it read and write access. You can still add an app password by hand.',
      },
      pending,
    };
  }
  if (autoSetup.state === 'unreachable') {
    return {
      canStart: true,
      notice: {
        tone: 'warn',
        text: "mailcow's API did not answer the last time it was asked. You can try again, or add an app password by hand.",
      },
      pending,
    };
  }
  return { canStart: true, notice: null, pending };
}

/** The plain explanation shown next to Set this up for me. */
export function autoSetupExplanation(autoSetup: AutoSetup | null | undefined): string {
  const protocols = autoSetup?.imap ? 'over SMTP and IMAP only' : 'over SMTP only';
  const verb = autoSetup?.imap ? 'send and read mail' : 'send mail';
  return `This creates a limited password named ${autoSetup?.appName ?? 'astral-mail scheduled send'} followed by a short code in your mailcow account. It can ${verb} ${protocols}, it cannot open the mailcow admin or webmail, and you can remove it at any time.`;
}

const FAILURE_REASONS: Record<string, string> = {
  key_refused: "mailcow did not accept this webmail's API key.",
  key_read_only: 'The mailcow API key this webmail uses can only read.',
  mailcow_unavailable: "mailcow's API did not answer properly.",
  mailcow_refused: 'mailcow refused to create the app password.',
  verification_failed: 'The mail server did not accept the new app password.',
  pending_limit: 'Earlier app passwords still have to be deleted in mailcow.',
  unexpected: 'Something went wrong on this server.',
};

/**
 * What to say about automatic setup at sign-in beyond the headline: when it failed, or when the stored app password stopped working.
 * Null when there is nothing to add (it is off, waiting for the next sign-in, running, or done).
 */
export function describeAutomatic(automatic: Automatic | null): { tone: 'warn'; text: string } | null {
  if (automatic?.state === 'failed') {
    const minutes = Math.ceil((automatic.retryAfterSeconds ?? 0) / MINUTE_SECONDS);
    const reason = FAILURE_REASONS[automatic.reason ?? 'unexpected'] ?? FAILURE_REASONS.unexpected;
    const wait = minutes > 1 ? `, but not sooner than in about ${minutes} minutes` : '';
    return {
      tone: 'warn',
      text: `Background access could not be set up automatically. ${reason} This server tries again the next time you sign in${wait}. You can also choose Set this up for me below, or add an app password by hand.`,
    };
  }
  if (automatic?.state === 'needs_attention') {
    return {
      tone: 'warn',
      text: 'The app password for background access stopped working. It is replaced automatically the next time you sign in. You can also set up a new one below.',
    };
  }
  return null;
}

/** The toast after removing the app password, depending on whether mailcow was told, and on whether that also turned automatic setup off. */
export function removalNotice(
  result: { revocation?: string } | null | undefined,
  managed: boolean,
  automatic: Automatic | null = null,
): { text: string; type: 'success' | 'error' } {
  const off = automatic ? ' Automatic setup is now off for your account.' : '';
  if (!managed) return { text: `App password removed.${off}`, type: 'success' };
  if (result?.revocation === 'pending')
    return {
      text: `Removed here. mailcow could not be reached to delete it, so this server will keep trying.${off}`,
      type: 'error',
    };
  return { text: `App password removed and deleted in mailcow.${off}`, type: 'success' };
}

/**
 * What the person should know about the Sent folder.
 */
export function describeImap(
  credential: Credential | null | undefined,
): { tone: 'ok' | 'warn' | 'info'; text: string } | null {
  if (!credential?.configured) return null;
  if (!credential.imapAvailable) {
    return {
      tone: 'info',
      text: 'This server cannot file copies in your Sent folder, so scheduled messages will not appear in Sent after they go out. You can have a copy delivered to your inbox instead (see below).',
    };
  }
  if (credential.imap === 'ok')
    return { tone: 'ok', text: 'After a scheduled message goes out, a copy is filed in your Sent folder.' };
  if (credential.imap === 'rejected') {
    return {
      tone: 'warn',
      text: 'This app password does not allow IMAP, so scheduled messages will not appear in your Sent folder. Turn on IMAP for the app password in mailcow and test it again, or keep a copy in your inbox instead.',
    };
  }
  if (credential.imap === 'unreachable')
    return {
      tone: 'warn',
      text: 'IMAP could not be checked just now, so copies are not filed in Sent. Choose Test to check again.',
    };
  return {
    tone: 'info',
    text: 'IMAP has not been checked yet. Choose Test to see whether copies can be filed in Sent.',
  };
}

/** Short note on a sent message about its copy in the Sent folder; empty when there is nothing to say. */
export function copyLabel(job: Pick<ScheduledJob, 'status' | 'copy'>): string {
  if (job.status !== 'sent') return '';
  if (job.copy === 'filed') return 'A copy is in Sent.';
  if (job.copy === 'not_filed') return 'The copy could not be filed in Sent.';
  if (job.copy === 'skipped') return 'No copy was filed in Sent.';
  return '';
}

/** Jobs that failed (or need attention) and are not in `seen`. */
export function unseenFailures<T extends { id: string; status: string }>(jobs: T[], seen: ReadonlySet<string>): T[] {
  return jobs.filter((job) => (job.status === 'failed' || job.status === 'attention') && !seen.has(job.id));
}

/** The text of the toast for failures not shown before, or null when there is none. */
export function failureToast(failures: { summary?: { subject?: string } }[]): string | null {
  if (failures.length === 0) return null;
  const subject = failures.length === 1 ? failures[0]?.summary?.subject : '';
  const what =
    failures.length === 1
      ? `A scheduled message${subject ? ` (${subject})` : ''} was not sent.`
      : `${failures.length} scheduled messages were not sent.`;
  return `${what} Open Scheduled to see why.`;
}

/** One sentence for the schedule dialog when scheduled messages will not be filed in the Sent folder; empty when they will be. */
export function sentFolderNote(credential: Credential | null | undefined): string {
  if (credential?.imap === 'ok' && credential.imapAvailable) return '';
  return credential?.copyToSelf
    ? 'It will not appear in your Sent folder, but a copy goes to your inbox.'
    : 'It will not appear in your Sent folder.';
}

/** The remembered ids after adding `ids`, trimmed to the newest MAX_REMEMBERED_FAILURES and to ids still in `liveIds`. */
export function rememberFailures(seen: Iterable<string>, ids: Iterable<string>, liveIds: Iterable<string>): string[] {
  const live = new Set(liveIds);
  return [...new Set([...seen, ...ids])].filter((id) => live.has(id)).slice(-MAX_REMEMBERED_FAILURES);
}

// ---- The Scheduled screen: list rows, filters, reading pane and actions ----

/** The color of the chip on a row for each status. */
export const STATUS_TONES: Record<string, string> = {
  pending: 'blue',
  sending: 'amber',
  sent: 'green',
  failed: 'red',
  attention: 'red',
};

const SHOWN_RECIPIENTS = 3;
const UNREADABLE_SUBJECT = 'The stored message cannot be read';
export const PREVIEW_NOTE = 'The text of this message is kept encrypted on the server, so it cannot be shown here.';
const STATUS_TEXT: Record<string, string> = {
  pending: 'Waiting for its time. This server sends it, even when you are signed out or your browser is closed.',
  sending: 'Being sent now.',
  sent: 'Sent.',
  failed: 'Not sent.',
  attention:
    'Cannot be sent. The stored message cannot be read, for example after a change of the encryption key on the server. Remove it and schedule the message again from its draft.',
};

const isWaiting = (job: { status: string }): boolean => job.status === 'pending' || job.status === 'sending';
const isProblem = (job: { status: string }): boolean => job.status === 'failed' || job.status === 'attention';

/** What the filter menu and the select menu offer, in order. `test` tells whether a job belongs. */
export const SCHEDULED_FILTERS: { id: string; label: string; test: (job: ScheduledJob) => boolean }[] = [
  { id: 'all', label: 'All', test: () => true },
  { id: 'waiting', label: 'Waiting to be sent', test: isWaiting },
  { id: 'sent', label: 'Sent', test: (job: ScheduledJob) => job.status === 'sent' },
  { id: 'problem', label: 'Not sent', test: isProblem },
];

const SORT_GROUP: Record<string, number> = { failed: 0, attention: 0, sending: 1, pending: 1, sent: 2 };

/** The jobs in the order the list shows them: what was not sent, then what is waiting (soonest first), then what was sent (latest first). */
export function orderedScheduled(jobs: ScheduledJob[]): ScheduledJob[] {
  const group = (job: ScheduledJob): number => SORT_GROUP[job.status] ?? 2;
  const time = (job: ScheduledJob): number => Date.parse(job.sendAt);
  return [...jobs].sort((a, b) => group(a) - group(b) || (group(a) === 1 ? time(a) - time(b) : time(b) - time(a)));
}

/** The names of the recipients (the name when there is one, else the address). */
export const recipientLabels = (addresses: string[]): string[] =>
  addresses.map((entry) => addressLabel(parseAddress(entry))).filter(Boolean);

/** "To: Dana, bob@x.test, Eve and 2 more", or an empty string without recipients. */
export function recipientsText(addresses: string[], shown = SHOWN_RECIPIENTS): string {
  const labels = recipientLabels(addresses);
  if (labels.length === 0) return '';
  const extra = labels.length - shown;
  return `To: ${labels.slice(0, shown).join(', ')}${extra > 0 ? ` and ${extra} more` : ''}`;
}

/**
 * One row of the list. `env` is {now, formatter, timeZone}: the clock and the person's date format and zone.
 * `quick` is the one action shown when the row is pointed at (null when there is none).
 */
export function scheduledRow(job: ScheduledJob, env: ScheduleEnv): ScheduledRow {
  const sendAt = Date.parse(job.sendAt);
  const unreadable = job.status === 'attention';
  const sender = unreadable ? 'Message that cannot be read' : recipientsText(job.summary.to) || 'No recipients';
  const subject = unreadable ? UNREADABLE_SUBJECT : job.summary.subject || '(no subject)';
  const label = STATUS_LABELS[job.status] ?? job.status;
  const hint = job.status === 'pending' ? describeCountdown(sendAt - env.now) : '';
  return {
    key: job.id,
    seed: unreadable ? job.id : (recipientLabels(job.summary.to)[0] ?? sender),
    sender,
    subject,
    label,
    tone: STATUS_TONES[job.status] ?? 'gray',
    time: listTime(sendAt, env.now, env.formatter, env.timeZone),
    iso: job.sendAt,
    hint,
    urgent: isProblem(job),
    aria: `${sender}: ${subject}. ${label}${hint ? `, ${hint}` : ''}`,
    quick: canRemove(job) ? { id: 'remove', ...removeAction([job]) } : null,
  };
}

/** What can be done with one job, in the order the buttons show. `id` is the name the screen dispatches on. */
export function scheduledActions(job: ScheduledJob): { id: string; label: string }[] {
  const open =
    job.draft && (job.status === 'pending' || job.status === 'failed')
      ? [{ id: 'open-draft', label: 'Open draft' }]
      : [];
  if (job.status === 'pending') return [...open, { id: 'remove', label: 'Cancel scheduled send' }];
  if (job.status === 'failed' || job.status === 'sent') return [...open, { id: 'remove', label: 'Dismiss' }];
  if (job.status === 'attention') return [{ id: 'remove', label: 'Remove' }];
  return [];
}

/** Whether the server will take the job away (a job being sent right now cannot be). */
export const canRemove = (job: { status: string }): boolean => job.status !== 'sending';

/** The toolbar button that cancels or dismisses these jobs: what it is called and its icon. */
export function removeAction(jobs: { status: string }[]): { label: string; icon: string } {
  const removable = jobs.filter(canRemove);
  if (removable.length > 0 && removable.every((job) => job.status === 'pending'))
    return { label: 'Cancel scheduled send', icon: 'ban' };
  if (removable.length > 0 && removable.every((job) => job.status !== 'pending'))
    return { label: 'Dismiss', icon: 'check' };
  return { label: 'Cancel or dismiss', icon: 'trash' };
}

/**
 * The reading pane for one job: the subject, who it goes to, when, what state it is in, and what is known about
 * its content (never the text itself, which the server keeps sealed).
 */
export function scheduledDetail(job: ScheduledJob, env: ScheduleEnv): DetailModel {
  const sendAt = Date.parse(job.sendAt);
  const unreadable = job.status === 'attention';
  const people = recipientLabels(job.summary.to);
  const when = describeSendTime(sendAt, env.formatter, env.timeZone);
  const facts: DetailFact[] = [
    ...(unreadable
      ? []
      : [
          {
            label: people.length > 1 ? `To (${people.length})` : 'To',
            chips: people.length > 0 ? people : ['No recipients'],
          },
        ]),
    {
      label: job.status === 'sent' ? 'Scheduled for' : 'Send time',
      text: when,
      hint: job.status === 'pending' ? describeCountdown(sendAt - env.now) : '',
    },
    { label: 'Status', text: STATUS_TEXT[job.status] ?? job.status },
  ];
  const notes = [
    ...(job.error ? [{ tone: 'error', text: job.error }] : []),
    ...(job.note ? [{ tone: 'info', text: job.note }] : []),
    ...(copyLabel(job) ? [{ tone: 'info', text: copyLabel(job) }] : []),
  ];
  return {
    eyebrow: 'Scheduled message',
    title: unreadable ? 'Message that cannot be read' : job.summary.subject || '(no subject)',
    chips: [{ label: STATUS_LABELS[job.status] ?? job.status, tone: STATUS_TONES[job.status] ?? 'gray' }],
    facts,
    notes,
    footnote: unreadable ? '' : PREVIEW_NOTE,
    actions: scheduledActions(job),
  };
}

/** How many messages are waiting to be sent (the count of the sidebar and of the page title). */
export const waitingCount = (jobs: { status: string }[]): number => jobs.filter(isWaiting).length;

/** The page title: the name, and how many messages are waiting. */
export function scheduledTitle(jobs: { status: string }[]): string {
  const waiting = waitingCount(jobs);
  return waiting > 0 ? `Scheduled (${waiting})` : 'Scheduled';
}
