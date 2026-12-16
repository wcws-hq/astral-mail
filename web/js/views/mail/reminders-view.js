/** The Reminders screen (#/mail/~reminders): snoozed messages waiting to come back, follow-ups waiting for a reply, and what needs action. */
import { html } from '../../core/dom.js';
import { makeFormatter } from '../../core/format.js';
import { getPreferences } from '../../core/prefs.js';
import { confirmDialog, toast } from '../../core/ui.js';
import { effectiveTimeZone } from './compose-schedule.js';
import { NUDGE_TEXT } from './followup-model.js';
import { mountJobsPane } from './jobs-pane.js';
import { REMINDERS_SETTINGS_LINK, REMINDER_FILTERS, backgroundNotice, canChangeTime, canDismiss, canUnsnooze, needsActionCount, orderedJobs, reminderDetail, reminderRemoveLabel, reminderRow, remindersTitle } from './reminders-model.js';
import { refreshReminders, reminderBackground, reminderJobs, remindersLoaded, remindersOnServer, removeReminder, rescheduleReminder, runReminderWork, subscribeReminders, unsnoozeNow } from './reminders-store.js';
import { scheduleAutomatic } from './scheduled-store.js';
import { PRIMARY_ACCOUNT, REMINDERS, messageRouteSegments } from './route.js';
import { SNOOZED_FOLDER } from './snooze-model.js';
import { openReschedule } from './snooze-ui.js';

const REFRESH_MS = 30_000;
const RETRY_DELAY_MS = 2_000;
const NOTE = `A snoozed message waits in the ${SNOOZED_FOLDER} folder and comes back as unread at the time shown. A follow-up moves to Needs attention if nobody has replied by then.`;

/** The composer address for following up: a reply to the sent message when it is known, else a new message to the recipients. */
function nudgeUrl(ctx, job) {
  if (job.sent) return `${ctx.href('compose')}?action=reply&account=${PRIMARY_ACCOUNT}&folder=${encodeURIComponent(job.sent.path)}&uid=${job.sent.uid}&nudge=1`;
  const subject = /^re:/i.test(job.subject) ? job.subject : `Re: ${job.subject}`;
  return `${ctx.href('compose')}?to=${encodeURIComponent(job.to.join(','))}&subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(NUDGE_TEXT)}`;
}

const notice = () => {
  const note = backgroundNotice(reminderBackground(), remindersOnServer(), scheduleAutomatic());
  if (note === null) return '';
  return html`<div class="notice warn scheduled-setup" role="note"><span>${note.text}</span>${note.link ? html`<a class="btn small" href="${REMINDERS_SETTINGS_LINK}">Open Settings</a>` : ''}</div>`;
};

const changeTime = (job) =>
  job.kind === 'snooze'
    ? openReschedule(job, { title: 'Change time', lead: 'Bring this message back at a different time.', confirmLabel: 'Change time' })
    : openReschedule(job, { title: 'Remind me again', lead: 'Check again for a reply, and remind me if there is none.', confirmLabel: 'Remind me' });

async function tryAgain(job) {
  await rescheduleReminder(job, Date.now());
  toast('Trying again');
  window.setTimeout(() => void runReminderWork(), RETRY_DELAY_MS);
}

/** Asks before forgetting a snoozed message's reminder (the message stays in the Snoozed folder), then removes the reminders. */
async function dismiss(jobs, successText) {
  const removable = jobs.filter(canDismiss);
  if (removable.some((job) => job.kind === 'snooze')) {
    const ok = await confirmDialog({
      title: removable.length === 1 ? 'Remove this reminder?' : `Remove ${removable.length} reminders?`,
      message: `${removable.length === 1 ? 'The message stays' : 'The messages stay'} in the ${SNOOZED_FOLDER} folder. ${removable.length === 1 ? 'It' : 'They'} will not come back by themselves.`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!ok) return;
  }
  for (const job of removable) await removeReminder(job);
  if (successText) toast(successText);
  else if (removable.length > 1) toast(`${removable.length} reminders removed`);
  else if (removable[0]?.kind === 'followup' && removable[0].status === 'waiting') toast('Reminder cancelled');
}

/** Brings the snoozed messages back now. */
async function unsnooze(jobs) {
  const results = [];
  for (const job of jobs.filter(canUnsnooze)) results.push(await unsnoozeNow(job));
  const moved = results.filter((result) => result === 'moved').length;
  if (results.length === 1) toast(moved === 1 ? 'Back in your inbox' : 'That message is no longer in the Snoozed folder');
  else if (results.length > 1) toast(`${moved} ${moved === 1 ? 'message is' : 'messages are'} back in your inbox`);
}

/**
 * Mounts the screen into `container`.
 * @param {HTMLElement} container
 * @param {object} ctx area context
 * @returns {{destroy: () => void, update: (ctx: object) => void}}
 */
export function mountReminders(container, ctx) {
  const formatter = makeFormatter(getPreferences().defaults);
  const timeZone = effectiveTimeZone(formatter.timeZone);

  const hrefOf = (job, action) => {
    if (action.id === 'nudge') return nudgeUrl(ctx, job);
    if (action.id === 'open-folder') return ctx.href('mail', SNOOZED_FOLDER);
    if (action.id !== 'open') return undefined;
    const message = job.kind === 'snooze' ? { path: job.snoozed.path, uid: job.snoozed.uid } : job.sent;
    return ctx.href('mail', ...messageRouteSegments(PRIMARY_ACCOUNT, message.path, message.uid));
  };

  const actions = {
    unsnooze: (job) => unsnooze([job]),
    'change-time': changeTime,
    'snooze-again': changeTime,
    'try-again': tryAgain,
    remove: (job) => dismiss([job]),
    replied: (job) => dismiss([job], 'Marked as replied'),
  };

  return mountJobsPane(container, ctx, {
    route: REMINDERS,
    title: 'Reminders',
    noun: { one: 'reminder', many: 'reminders' },
    empty: { icon: 'clock', title: 'No reminders', text: 'Snoozed messages and follow-ups you ask for are listed here.' },
    filters: REMINDER_FILTERS,
    jobs: () => orderedJobs(reminderJobs()),
    loaded: remindersLoaded,
    subscribe: subscribeReminders,
    refresh: refreshReminders,
    refreshMs: REFRESH_MS,
    env: () => ({ now: Date.now(), formatter, timeZone, background: reminderBackground() }),
    rowOf: reminderRow,
    detailOf: reminderDetail,
    hrefOf,
    toolbar: (picked) => [
      { id: 'unsnooze', icon: 'bell-off', label: 'Unsnooze', enabled: picked.some(canUnsnooze) },
      { id: 'change-time', icon: 'clock', label: picked.length === 1 && picked[0]?.kind === 'followup' ? 'Remind me again' : 'Change time', enabled: picked.length === 1 && canChangeTime(picked[0]) },
      { id: 'remove', icon: 'trash', label: reminderRemoveLabel(picked), enabled: picked.some(canDismiss) },
    ],
    runBulk: (id, picked) => {
      if (id === 'unsnooze') return unsnooze(picked);
      if (id === 'change-time') return changeTime(picked[0]);
      return dismiss(picked);
    },
    runAction: (id, job) => actions[id]?.(job),
    banner: notice,
    note: NOTE,
    pageTitle: remindersTitle,
    badge: (jobs) => {
      const count = needsActionCount(jobs);
      return count > 0 ? `${count} need${count === 1 ? 's' : ''} attention` : '';
    },
  });
}
