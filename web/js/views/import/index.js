/**
 * Settings > Import: bring mail, contacts and calendars over from another provider. The mail card talks to this server's
 * /api/import/mail routes (the copy itself runs as a sync job inside mailcow); the contacts and calendar cards upload files
 * through SOGo. The progress cards above the forms follow the shared job list.
 */
import { $, html, on, render } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { getSession } from '../../core/session.js';
import { confirmDialog, errorMessage, toast } from '../../core/ui.js';
import { syncJobs, tickJobs } from './job-card.js';
import { cancelJob, deleteJob, getJobs, getReceivedAt, jobsLoaded, refreshJobs, subscribeJobs, watchJobs } from './job-store.js';
import { mountFilesCard } from './files-card.js';
import { mountMailCard } from './mail-card.js';

const POLL_MS = 4000;
const TICK_MS = 1000;

const CANCEL_MESSAGE = 'Stops anything that has not started and removes the saved connection. A copy that is already running keeps going inside mailcow until it ends, but nothing here depends on it.';
const REMOVE_CONNECTION_MESSAGE = 'Deletes the saved connection, including the password for your other account, from mailcow. The entry stays in the list.';

/** Fills the Import section. Returns a cleanup function. */
export function mountImport(panel) {
  const canImportMail = getSession()?.mailImport === true;
  render(panel, html`
    <p class="section-note import-intro">Copying never changes or deletes anything at your other provider. Mail is copied by your mail server, so it keeps going if you close this page.</p>
    <p class="import-result is-error" role="alert" data-import-jobs-error hidden></p>
    <div class="import-jobs" data-import-jobs hidden></div>
    <section class="import-card" data-import-card="mail"></section>
    <section class="import-card" data-import-card="contacts"></section>
    <section class="import-card" data-import-card="calendar"></section>`);
  const list = $('[data-import-jobs]', panel);
  const failure = $('[data-import-jobs-error]', panel);
  const card = (name) => $(`[data-import-card="${name}"]`, panel);
  const cleanups = [];
  let mailCard = null;

  const paintJobs = () => {
    const jobs = getJobs();
    list.hidden = jobs.length === 0;
    syncJobs(list, jobs, getReceivedAt(), Date.now());
  };

  if (canImportMail) {
    mailCard = mountMailCard(card('mail'), { onStarted: () => list.scrollIntoView({ block: 'start' }) });
    cleanups.push(mailCard.unmount);
    cleanups.push(subscribeJobs(paintJobs), watchJobs(POLL_MS));
    if (jobsLoaded()) paintJobs();
    refreshJobs().then(
      () => {
        failure.hidden = true;
      },
      (error) => {
        failure.textContent = errorMessage(error);
        failure.hidden = false;
      },
    );
    const clock = window.setInterval(() => tickJobs(list, getJobs(), getReceivedAt(), Date.now()), TICK_MS);
    cleanups.push(() => window.clearInterval(clock));
  } else {
    render(card('mail'), html`<div class="import-card-head"><span class="import-card-icon"><span data-icon="mail"></span></span><div><h3>Mail</h3><p>Importing mail is not turned on for this webmail. Ask the person who runs it to enable it, or use the import tool of your other provider.</p></div></div>`);
  }
  cleanups.push(mountFilesCard(card('contacts'), 'contacts'), mountFilesCard(card('calendar'), 'calendar'));
  iconize(panel);

  /** Runs one action on a job card with its button disabled, and shows a failure as a toast. */
  const act = async (button, work) => {
    button.disabled = true;
    try {
      await work();
    } catch (error) {
      toast(errorMessage(error), 'error');
      button.disabled = false;
    }
  };
  const jobId = (button) => button.closest('[data-import-job]').dataset.id;

  cleanups.push(
    on(panel, 'click', '[data-import-cancel]', (_event, button) => {
      void (async () => {
        const confirmed = await confirmDialog({ title: 'Cancel this import', message: CANCEL_MESSAGE, confirmLabel: 'Stop import', danger: true });
        if (confirmed) await act(button, () => cancelJob(jobId(button)));
      })();
    }),
    on(panel, 'click', '[data-import-continue]', (_event, button) => {
      const job = getJobs().find((entry) => entry.id === jobId(button));
      if (job) mailCard?.continueFrom(job);
    }),
    on(panel, 'click', '[data-import-remove]', (_event, button) => {
      void act(button, () => deleteJob(jobId(button)));
    }),
    on(panel, 'click', '[data-import-remove-connection]', (_event, button) => {
      void (async () => {
        const confirmed = await confirmDialog({ title: 'Remove the saved connection', message: REMOVE_CONNECTION_MESSAGE, confirmLabel: 'Remove', danger: true });
        if (confirmed) await act(button, () => cancelJob(jobId(button)));
      })();
    }),
  );

  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
