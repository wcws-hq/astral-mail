/** The Scheduled screen (#/mail/~scheduled): messages waiting to be sent by this webmail server, and what happened to the rest. */
import { html } from '../../core/dom.js';
import { makeFormatter } from '../../core/format.js';
import { getPreferences } from '../../core/prefs.js';
import { confirmDialog, showEmpty, toast } from '../../core/ui.js';
import { effectiveTimeZone } from './compose-schedule.js';
import { mountJobsPane } from './jobs-pane.js';
import { SCHEDULED } from './route.js';
import { SCHEDULED_FILTERS, SCHEDULE_SETTINGS_HASH, canRemove, isDoneQuietly, orderedScheduled, removeAction, scheduleReadiness, scheduledActions, scheduledDetail, scheduledRow, scheduledTitle, waitingCount } from './scheduled-model.js';
import { acknowledgeScheduledFailures, refreshScheduled, removeScheduled, scheduleCredential, scheduledJobs, scheduledSendEnabled, subscribeScheduled } from './scheduled-store.js';

const REFRESH_MS = 15_000;
const NOTE = 'Sent by the server at the time shown, even when you are signed out. Failures are listed here with the reason.';

function openDraftUrl(ctx, draft) {
  return `${ctx.href('compose')}?draft=1&account=${encodeURIComponent(draft.accountId)}&folder=${encodeURIComponent(draft.folder)}&uid=${draft.uid}`;
}

const readinessBanner = () => {
  const readiness = scheduleReadiness(scheduleCredential());
  if (readiness.ready || scheduleCredential() === null) return '';
  return html`<div class="notice warn scheduled-setup" role="note"><span>${readiness.reason}</span><a class="btn small" href="${SCHEDULE_SETTINGS_HASH}">Open Settings</a></div>`;
};

/**
 * Mounts the screen into `container`.
 * @param {HTMLElement} container
 * @param {object} ctx area context
 * @returns {{destroy: () => void, update: (ctx: object) => void}}
 */
export function mountScheduled(container, ctx) {
  if (!scheduledSendEnabled()) {
    showEmpty(container, { icon: 'clock', title: 'Scheduled sending is turned off', text: 'The administrator of this webmail has not enabled it.' });
    return { destroy: () => undefined, update: () => undefined };
  }
  const formatter = makeFormatter(getPreferences().defaults);
  const timeZone = effectiveTimeZone(formatter.timeZone);
  let loaded = false;

  /** Cancels the pending sends among `jobs` and dismisses the finished ones. A message being sent right now stays. */
  async function removeJobs(jobs) {
    let cancelled = 0;
    for (const job of jobs.filter(canRemove)) {
      await removeScheduled(job.id);
      if (job.status === 'pending') cancelled += 1;
    }
    if (cancelled === 1) toast('Scheduled send cancelled. The draft is still in Drafts.');
    else if (cancelled > 1) toast(`${cancelled} scheduled sends cancelled. The drafts are still in Drafts.`);
  }

  async function openDraft(job) {
    if (!job.draft) return;
    if (job.status === 'pending') {
      const ok = await confirmDialog({
        title: 'Open this draft?',
        message: 'Opening the draft cancels the scheduled send. You can schedule it again when you are done.',
        confirmLabel: 'Cancel send and open',
      });
      if (!ok) return;
      await removeScheduled(job.id);
    }
    ctx.navigate(openDraftUrl(ctx, job.draft));
  }

  return mountJobsPane(container, ctx, {
    route: SCHEDULED,
    title: 'Scheduled',
    noun: { one: 'scheduled message', many: 'scheduled messages' },
    empty: { icon: 'clock', title: 'Nothing is scheduled', text: 'Messages you schedule from the composer wait here until they go out.' },
    filters: SCHEDULED_FILTERS,
    jobs: () => orderedScheduled(scheduledJobs().filter((job) => !isDoneQuietly(job))),
    loaded: () => loaded,
    subscribe: subscribeScheduled,
    refresh: async () => {
      await refreshScheduled();
      loaded = true;
    },
    refreshMs: REFRESH_MS,
    env: () => ({ now: Date.now(), formatter, timeZone }),
    rowOf: scheduledRow,
    detailOf: scheduledDetail,
    hrefOf: () => undefined,
    toolbar: (picked) => [
      { id: 'open', icon: 'edit', label: 'Open draft', enabled: picked.length === 1 && scheduledActions(picked[0]).some((action) => action.id === 'open-draft') },
      { id: 'remove', ...removeAction(picked), enabled: picked.some(canRemove) },
    ],
    runBulk: (id, picked) => (id === 'open' ? openDraft(picked[0]) : removeJobs(picked)),
    runAction: (id, job) => (id === 'open-draft' ? openDraft(job) : removeJobs([job])),
    banner: readinessBanner,
    note: NOTE,
    pageTitle: scheduledTitle,
    badge: (jobs) => (waitingCount(jobs) > 0 ? `${waitingCount(jobs)} waiting` : ''),
    seen: acknowledgeScheduledFailures,
  });
}
