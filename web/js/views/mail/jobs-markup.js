/**
 * Markup of the Scheduled and Reminders screens: a list row (the message row of the mail list, with a status chip) and the
 * reading pane in its four forms (Modern or Classic, beside the list or on its own page). The models in scheduled-model.js
 * and reminders-model.js decide what the text says; this only places it.
 */
import { html } from '../../core/dom.js';
import { avatarColor, initials } from '../../core/format.js';

const chip = ({ label, tone }) => html`<span class="mail-tag job-tone-${tone}">${label}</span>`;

/**
 * One row, built from the same parts as a message row (checkbox and avatar, the first line, the subject, chips and the time)
 * so the list styles of both layouts apply to it.
 * @param {{key: string, seed: string, sender: string, subject: string, label: string, tone: string, time: string, iso: string, hint: string, urgent: boolean, aria: string, quick: {id: string, label: string, icon: string} | null}} row
 * @param {{checked: boolean, open: boolean, noun: string, modern: boolean}} state `noun` is what a row is called, in the singular; the Modern layout shows the row's quick action when it is pointed at
 */
export const rowHtml = (row, { checked, open, noun, modern }) => html`<div class="mail-row job-row${row.urgent ? ' unread' : ''}${open ? ' selected' : ''}${checked ? ' checked' : ''}" role="option" aria-selected="${checked}" tabindex="0" data-key="${row.key}" aria-label="${row.aria}">
  <button type="button" class="avatar-select" data-select="${row.key}" aria-label="${checked ? 'Deselect' : 'Select'} ${noun}" tabindex="-1"><span class="row-check" aria-hidden="true"></span><span class="avatar ${avatarColor(row.seed)}">${initials(row.seed)}</span></button>
  <div class="mail-row-body">
    <div class="mail-row-top"><div class="mail-from">${row.sender}</div><time class="mail-time" datetime="${row.iso}">${row.time}</time></div>
    <div class="mail-subject">${row.subject}</div>
    <div class="mail-row-bottom">${chip(row)}${row.hint ? html`<span class="job-hint">${row.hint}</span>` : ''}</div>
  </div>
  ${modern && row.quick ? html`<div class="row-hover" role="group" aria-label="Actions"><button type="button" class="row-act" data-row-act="${row.quick.id}" title="${row.quick.label}" aria-label="${row.quick.label}" tabindex="-1"><span data-icon="${row.quick.icon}" class="sm"></span></button></div>` : ''}
</div>`;

const fact = ({ label, chips, text, hint }) => html`<div class="job-fact"><dt>${label}</dt><dd>${chips ? html`<ul class="job-people">${chips.map((person) => html`<li>${person}</li>`)}</ul>` : html`<span>${text}</span>${hint ? html`<span class="job-hint">${hint}</span>` : ''}`}</dd></div>`;

const body = (model) => html`<div class="md-body job-body"><dl class="job-facts">${model.facts.map(fact)}</dl>
  ${model.notes.map((note) => html`<p class="job-note is-${note.tone}">${note.text}</p>`)}
  ${model.footnote ? html`<p class="job-footnote">${model.footnote}</p>` : ''}</div>`;

const chips = (model) => html`<div class="message-tags">${model.chips.map(chip)}</div>`;

const pill = (action) => (action.href
  ? html`<a class="md-pill" href="${action.href}">${action.label}</a>`
  : html`<button type="button" class="md-pill" data-job-action="${action.id}">${action.label}</button>`);

const button = (action) => (action.href
  ? html`<a class="btn small${action.primary ? ' primary' : ''}" href="${action.href}">${action.label}</a>`
  : html`<button type="button" class="btn small${action.primary ? ' primary' : ''}" data-job-action="${action.id}">${action.label}</button>`);

const answers = (model) => (model.actions.length > 0 ? html`<div class="md-reply job-actions">${model.actions.map(pill)}</div>` : '');
const buttons = (model) => (model.actions.length > 0 ? html`<div class="message-actions job-actions">${model.actions.map(button)}</div>` : '');
const backLink = (href, title) => html`<a href="${href}" class="back-link"><span data-icon="chevron-left"></span> Back to ${title}</a>`;

/**
 * The reading pane beside the list.
 * @param {object} model what scheduledDetail or reminderDetail answers, with `href` on the actions that are links
 */
export const paneHtml = (model, modern) => (modern
  ? html`<div class="md-msg msg job-detail"><div class="md-scroll"><div class="md-head"><div class="md-title"><h2 class="md-subject">${model.title}</h2>${chips(model)}</div></div>${body(model)}</div>${answers(model)}</div>`
  : html`<div class="preview-topbar"><b>Details</b></div><div class="preview-scroll msg job-detail"><div class="preview-label">${model.eyebrow}</div><h2 class="preview-title">${model.title}</h2>${chips(model)}${body(model)}${buttons(model)}</div>`);

/**
 * The same details on a page of their own (a narrow screen, or the reading pane turned off), with a link back to the list.
 * @param {string} listHref where the list is
 * @param {string} listTitle the name of the list, for the link
 */
export const pageHtml = (model, modern, listHref, listTitle) => (modern
  ? html`<div class="message-layout md-page">${backLink(listHref, listTitle)}<div class="md-msg msg job-detail"><div class="md-head"><div class="md-title"><h2 class="md-subject">${model.title}</h2>${chips(model)}</div></div>${body(model)}${answers(model)}</div></div>`
  : html`<div class="message-layout">${backLink(listHref, listTitle)}<div class="surface-card message-page-card msg job-detail"><div class="message-head"><div class="msg-head-main"><div class="preview-label">${model.eyebrow}</div><h1 class="message-page-title">${model.title}</h1>${chips(model)}</div></div>${body(model)}${buttons(model)}</div></div>`);
