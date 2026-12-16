/** Where the actions of a scheduled message or a reminder lead to: plain route strings of the app. */
import { NUDGE_TEXT } from '@/mail/followup-model';
import { mailboxId } from '@/mail/paths';
import type { ReminderJob } from '@/mail/reminders-model';
import type { ScheduledJob } from '@/mail/scheduled-model';
import { SNOOZED_FOLDER } from '@/mail/snooze-model';

const PRIMARY_ACCOUNT = '0';

export const messageHref = (path: string, uid: number): string =>
  `/message?folder=${encodeURIComponent(mailboxId(PRIMARY_ACCOUNT, path))}&uid=${uid}`;

/** The Drafts location the server kept for a scheduled message, or null when it has none. */
export function scheduledDraft(job: ScheduledJob): { folder: string; uid: number } | null {
  const draft = job.draft as { accountId?: unknown; folder?: unknown; uid?: unknown } | null | undefined;
  if (!draft || typeof draft.folder !== 'string' || typeof draft.uid !== 'number') return null;
  const account = typeof draft.accountId === 'string' || typeof draft.accountId === 'number' ? draft.accountId : '0';
  return { folder: mailboxId(account, draft.folder), uid: draft.uid };
}

/** The composer for editing the draft of a scheduled message, or null when there is no draft. */
export function openDraftHref(job: ScheduledJob): string | null {
  const draft = scheduledDraft(job);
  return draft ? `/compose?mode=draft&folder=${encodeURIComponent(draft.folder)}&uid=${draft.uid}` : null;
}

/** The message a reminder is about: the snoozed one, or the sent one of a follow-up. Null when it is not known. */
export function reminderMessageHref(job: ReminderJob): string | null {
  if (job.kind === 'snooze') {
    return job.snoozed?.uid ? messageHref(job.snoozed.path, job.snoozed.uid) : null;
  }
  return job.sent ? messageHref(job.sent.path, job.sent.uid) : null;
}

export const snoozedFolderHref = (): string =>
  `/?folder=${encodeURIComponent(mailboxId(PRIMARY_ACCOUNT, SNOOZED_FOLDER))}`;

/** A follow-up message: a reply to the sent message when it is known, otherwise a new message to the recipients. */
export function nudgeHref(job: ReminderJob): string {
  const body = encodeURIComponent(NUDGE_TEXT);
  if (job.sent) {
    const folder = encodeURIComponent(mailboxId(PRIMARY_ACCOUNT, job.sent.path));
    return `/compose?mode=reply&folder=${folder}&uid=${job.sent.uid}&body=${body}`;
  }
  const subject = /^re:/i.test(job.subject) ? job.subject : `Re: ${job.subject}`;
  return `/compose?mode=new&to=${encodeURIComponent((job.to ?? []).join(','))}&subject=${encodeURIComponent(subject)}&body=${body}`;
}
