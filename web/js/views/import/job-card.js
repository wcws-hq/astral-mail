/**
 * The progress card of one mail import. syncJobs() keeps the cards on the page in step with the job list without
 * rebuilding a card whose state did not change, so the bar slides from where it was to where it is now.
 */
import { $, $$, html, render } from '../../core/dom.js';
import { barModel, describeCounts, describeState, elapsedNow, elapsedText, formatEta, isActive, connectionNote, summaryItems } from './job-model.js';

/** The tile that stands in for a provider's logo: its first letter, tinted by the provider. */
export function monogram(id, name) {
  return html`<span class="import-monogram" data-provider="${id}" aria-hidden="true">${name.slice(0, 1).toUpperCase()}</span>`;
}

/** Everything that decides which parts a card has; when it changes the card is rebuilt. */
function signature(job) {
  return JSON.stringify([job.state, job.connectionSaved, job.removeWhenDone, job.problem, job.summary, job.skippedFolders, job.providerName, job.account]);
}

function actions(job) {
  const buttons = [];
  if (isActive(job)) buttons.push(html`<button type="button" class="btn small" data-import-cancel>Cancel import</button>`);
  else {
    if (job.state === 'finished') buttons.push(html`<button type="button" class="btn small primary" data-import-continue>Import new mail</button>`);
    if (job.connectionSaved) buttons.push(html`<button type="button" class="btn small" data-import-remove-connection>Remove saved connection</button>`);
    buttons.push(html`<button type="button" class="btn small ghost" data-import-remove>Remove from list</button>`);
  }
  return html`<div class="import-job-actions">${buttons}</div>`;
}

function problemMarkup(problem) {
  return html`<div class="import-problem" data-import-problem>
    <b>${problem.title}</b>
    <p>${problem.detail}</p>
    ${problem.evidence ? html`<details class="import-evidence"><summary>Technical details</summary><pre>${problem.evidence}</pre></details>` : ''}
  </div>`;
}

function markup(job) {
  const state = describeState(job.state);
  const items = summaryItems(job);
  return html`
    <header class="import-job-head">
      ${monogram(job.provider, job.providerName)}
      <div class="import-job-title"><b>${job.providerName}</b><small>${job.account}</small></div>
      <span class="import-chip is-${state.tone}" data-import-chip>${state.label}</span>
    </header>
    <div class="import-bar" role="progressbar" aria-label="Import from ${job.providerName}" aria-valuemin="0" aria-valuemax="100"><span class="import-bar-fill"></span></div>
    <p class="import-stage" data-import-stage></p>
    <p class="import-counts" data-import-counts hidden></p>
    <p class="import-meta" ${isActive(job) ? '' : 'hidden'}><span data-import-elapsed></span><span data-import-eta hidden></span></p>
    ${job.state === 'finished' && items.length > 0 ? html`<p class="import-summary" data-import-summary>${items.map((item) => html`<span>${item}</span>`)}</p>` : ''}
    ${job.problem ? problemMarkup(job.problem) : ''}
    <p class="import-connection">${connectionNote(job)}</p>
    ${actions(job)}`;
}

function setText(element, text) {
  element.textContent = text;
  element.hidden = text === '';
}

/** Updates the parts of a card that move between polls. */
function patch(card, job, receivedAt, now) {
  const bar = barModel(job);
  const track = $('[role="progressbar"]', card);
  const fill = $('.import-bar-fill', track);
  track.dataset.tone = bar.tone;
  track.classList.toggle('is-indeterminate', bar.percent === null);
  if (bar.percent === null) {
    track.removeAttribute('aria-valuenow');
    fill.style.width = '';
  } else {
    track.setAttribute('aria-valuenow', String(bar.percent));
    fill.style.width = `${bar.percent}%`;
  }
  setText($('[data-import-stage]', card), job.stage);
  setText($('[data-import-counts]', card), describeCounts(job));
  if (isActive(job)) {
    setText($('[data-import-elapsed]', card), elapsedText(job, elapsedNow(job, receivedAt, now)));
    setText($('[data-import-eta]', card), job.etaSeconds === null ? '' : formatEta(job.etaSeconds));
  }
}

function build(job) {
  const card = document.createElement('article');
  card.className = 'import-job';
  card.dataset.importJob = '';
  card.dataset.id = job.id;
  card.dataset.state = job.state;
  card.dataset.signature = signature(job);
  render(card, markup(job));
  return card;
}

/**
 * Puts one card on the page for each job, newest first, keeping the cards that did not change and updating their bars.
 * @param {HTMLElement} list
 */
export function syncJobs(list, jobs, receivedAt, now) {
  const existing = new Map($$('[data-import-job]', list).map((card) => [card.dataset.id, card]));
  const cards = jobs.map((job) => {
    let card = existing.get(job.id);
    if (!card || card.dataset.signature !== signature(job)) {
      const fresh = build(job);
      card?.replaceWith(fresh);
      card = fresh;
    }
    patch(card, job, receivedAt, now);
    return card;
  });
  for (const [id, card] of existing) if (!jobs.some((job) => job.id === id)) card.remove();
  const inOrder = cards.every((card, index) => list.children[index] === card);
  if (!inOrder || list.children.length !== cards.length) list.replaceChildren(...cards);
}

/** Moves the running clocks forward between polls. */
export function tickJobs(list, jobs, receivedAt, now) {
  for (const job of jobs) {
    if (!isActive(job)) continue;
    const element = $(`[data-import-job][data-id="${CSS.escape(job.id)}"] [data-import-elapsed]`, list);
    if (element) element.textContent = elapsedText(job, elapsedNow(job, receivedAt, now));
  }
}
