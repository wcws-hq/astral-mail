/**
 * Keeps an eye on mail imports from any page: the sidebar pill while something is copying, and a toast when an import
 * ends. It shares the job list with the Import page (job-store.js), so the two never ask the server twice.
 */
import { $, html, render } from '../../core/dom.js';
import { toast } from '../../core/ui.js';
import { endedJobs, endToast, pillModel } from './job-model.js';
import { refreshJobs, subscribeJobs, watchJobs } from './job-store.js';

const POLL_MS = 8000;

/** Starts the watcher. Call once, after sign-in, when the server can import mail. */
export function startImportWatcher() {
  const pill = $('#importPill');
  render(pill, html`<span class="import-pill-row"><span class="import-pill-text" data-import-pill-text></span><span class="import-pill-percent" data-import-pill-percent></span></span><span class="import-pill-bar" role="progressbar" aria-label="Mail import progress" aria-valuemin="0" aria-valuemax="100"><span class="import-bar-fill"></span></span>`);
  const text = $('[data-import-pill-text]', pill);
  const percent = $('[data-import-pill-percent]', pill);
  const bar = $('.import-pill-bar', pill);
  const fill = $('.import-bar-fill', pill);
  let previous = null;

  subscribeJobs((jobs) => {
    for (const job of endedJobs(previous, jobs)) {
      const { message, type } = endToast(job);
      toast(message, type);
    }
    previous = jobs;
    const model = pillModel(jobs);
    pill.hidden = model === null;
    if (model === null) return;
    text.textContent = model.text;
    percent.textContent = model.percent === null ? '' : `${model.percent}%`;
    bar.classList.toggle('is-indeterminate', model.percent === null);
    if (model.percent === null) {
      bar.removeAttribute('aria-valuenow');
      fill.style.width = '';
    } else {
      bar.setAttribute('aria-valuenow', String(model.percent));
      fill.style.width = `${model.percent}%`;
    }
  });
  watchJobs(POLL_MS);
  // A failed first look needs no message here: the Import page shows why the list could not be loaded.
  refreshJobs().catch(() => undefined);
}
