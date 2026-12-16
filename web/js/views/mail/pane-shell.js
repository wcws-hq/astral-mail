/**
 * The two-pane frame of a mail screen: a heading, then a list card (toolbar, filter strip, rows) beside a reading pane, with
 * the draggable divider between them. The message list (list.js) and the Scheduled and Reminders screens (jobs-pane.js) all
 * draw inside it, so they share the Modern and Classic styles, the reading pane position and the saved split.
 *
 * DOM hooks that the stylesheets and the keyboard commands (list-commands.js) rely on: #listToolbar, #filterRow, #mailList,
 * #listFooter and #mailPreview inside .mail-workspace.
 */
import { $, html, render } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { workspaceAttributes } from '../../core/layout-prefs.js';
import { currentLayout, subscribeLayout } from '../../core/layout-store.js';
import { showEmpty } from '../../core/ui.js';
import { mountSplitter } from './splitter.js';
import { applyWorkspaceLayout } from './view-options.js';

export const isModern = () => currentLayout().layoutStyle === 'modern';

/**
 * Draws the frame into `container`.
 * @param {HTMLElement} container
 * @param {{heading: object, label: string, filterLabel: string, previewLabel: string, dividerLabel: string}} options
 * `heading` is the content of the page heading (the title and the Compose button); `label` names the workspace region.
 * @returns {{workspace: HTMLElement, toolbar: HTMLElement, filterRow: HTMLElement, list: HTMLElement, footer: HTMLElement, preview: HTMLElement, onLayout: (handler: (next: object, previous: object) => void) => () => void, destroy: () => void}}
 */
export function mountPaneShell(container, { heading, label, filterLabel, previewLabel, dividerLabel }) {
  const attributes = workspaceAttributes(currentLayout());
  render(container, html`<div class="mail-view" data-style="${attributes.style}">
    <div class="page-heading">${heading}</div>
    <section class="mail-workspace" aria-label="${label}" data-style="${attributes.style}" data-density="${attributes.density}" data-pane="${attributes.pane}" data-avatars="${attributes.avatars}" data-checks="${attributes.checks}">
      <div class="mail-list-card">
        <div class="mail-list-toolbar" id="listToolbar"></div>
        <div class="filter-row" role="group" aria-label="${filterLabel}" id="filterRow"></div>
        <div class="mail-list" id="mailList" tabindex="-1"></div>
        <div class="list-footer" id="listFooter"></div>
      </div>
      <div class="pane-divider" role="separator" aria-orientation="vertical" aria-label="${dividerLabel}" tabindex="0"><span class="pane-grip" aria-hidden="true"></span></div>
      <aside class="mail-preview-card" id="mailPreview" aria-label="${previewLabel}"></aside>
    </section></div>`);
  iconize(container);
  const workspace = $('.mail-workspace', container);
  const unmountSplitter = mountSplitter(workspace);
  return {
    workspace,
    toolbar: $('#listToolbar', container),
    filterRow: $('#filterRow', container),
    list: $('#mailList', container),
    footer: $('#listFooter', container),
    preview: $('#mailPreview', container),
    /** Calls `handler` when the layout changes, after the workspace attributes follow it. Returns the unsubscribe function. */
    onLayout: (handler) =>
      subscribeLayout((next, previous) => {
        applyWorkspaceLayout(workspace, next);
        handler(next, previous);
      }),
    destroy: unmountSplitter,
  };
}

/**
 * What the reading pane says while nothing is open. The Modern layout shows a small icon, one line and an optional hint;
 * the Classic one shows the icon card.
 * @param {HTMLElement} host the reading pane
 * @param {{icon: string, title: string, hint?: object | string, classic: {title: string, text: string}}} content
 */
export function showPaneEmpty(host, { icon, title, hint = '', classic }) {
  if (isModern()) {
    render(host, html`<div class="pane-empty"><span class="pane-empty-icon" aria-hidden="true"><span data-icon="${icon}"></span></span><p class="pane-empty-title">${title}</p>${hint === '' ? '' : html`<p class="pane-empty-hint">${hint}</p>`}</div>`);
    iconize(host);
    return;
  }
  showEmpty(host, { icon, ...classic });
}

/** The Modern toolbar's select control: a checkbox for all rows (empty, dashed or ticked) and the caret of the select menu. `noun` is what the rows are called, in the plural. */
export const selectControl = (check, noun) => html`<div class="md-select">
        <button type="button" class="md-check" data-md="check" role="checkbox" aria-checked="${check === 'all' ? 'true' : check === 'some' ? 'mixed' : 'false'}" aria-label="Select all ${noun}" title="Select all"><span class="md-box is-${check}" aria-hidden="true"></span></button>
        <button type="button" class="md-caret" data-md="select-menu" aria-haspopup="menu" aria-label="Select ${noun} by kind" title="Select"><span data-icon="chevron-down" class="xs"></span></button>
      </div>`;
