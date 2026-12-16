/**
 * The View popover in the mail list toolbar: density, reading pane, list options and message text, applied as you pick them.
 * Also applies the layout to the mail workspace as data attributes, which the stylesheet (mail.css) keys on.
 */
import { $, $$, html, render } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { DENSITY_CHOICES, LAYOUT_STYLE_CHOICES, PANE_CHOICES, workspaceAttributes } from '../../core/layout-prefs.js';
import { currentLayout, setLayout, subscribeLayout } from '../../core/layout-store.js';
import { colorRowsEnabled, setColorRows } from './label-store.js';
import { SHOW_CHOICES } from './pinned.js';
import { pinnedShow, setPinnedShow } from './pinned-store.js';
import { MESSAGE_SIZE_CHOICES, SPACING_CHOICES } from '../../core/text-prefs.js';
import { cssRect, viewportSize } from '../../core/ui-scale.js';

const POPOVER_ID = 'viewPopover';
const GAP = 6;
const EDGE = 8;

/** Sets the data attributes that carry layout style, density, reading pane, avatars and checkboxes onto the workspace element (the style also onto the mail view around it). */
export function applyWorkspaceLayout(workspace, layout) {
  const { style, density, pane, avatars, checks } = workspaceAttributes(layout);
  workspace.closest('.mail-view').dataset.style = style;
  workspace.dataset.style = style;
  workspace.dataset.density = density;
  workspace.dataset.pane = pane;
  workspace.dataset.avatars = avatars;
  workspace.dataset.checks = checks;
}

const radioGroup = (name, legend, choices, extraClass = '') => html`<fieldset class="view-group ${extraClass}"><legend>${legend}</legend>
  ${choices.map((choice) => html`<label class="view-choice"><input type="radio" name="${name}" value="${choice.id}"><span>${choice.label}</span></label>`)}</fieldset>`;

/** Closes the popover if it is open (the list calls this when it goes away). */
export function closeViewPopover() {
  document.getElementById(POPOVER_ID)?.dispatchEvent(new Event('view:close'));
}

/**
 * Opens the popover under `anchor` (or closes it when it is already open).
 * @param {HTMLElement} anchor the View button
 */
export function openViewPopover(anchor) {
  if (document.getElementById(POPOVER_ID)) {
    closeViewPopover();
    return;
  }
  const popover = document.createElement('div');
  popover.className = 'menu-popover view-popover';
  popover.id = POPOVER_ID;
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', 'View options');
  render(popover, html`${radioGroup('view-style', 'Layout style', LAYOUT_STYLE_CHOICES)}
    ${radioGroup('view-density', 'Density', DENSITY_CHOICES)}
    ${radioGroup('view-pane', 'Reading pane', PANE_CHOICES, 'view-pane-group')}
    <fieldset class="view-group"><legend>Message list</legend>
      <label class="view-choice"><input type="checkbox" data-view="avatars"><span>Show avatars</span><small data-view-note></small></label>
      <label class="view-choice"><input type="checkbox" data-view="checkboxes"><span>Always show checkboxes</span></label>
      <label class="view-choice"><input type="checkbox" data-view="label-rows"><span>Color rows by label</span></label>
    </fieldset>
    ${radioGroup('view-pinned', 'Pinned messages', SHOW_CHOICES)}
    ${radioGroup('view-message-size', 'Message text size', MESSAGE_SIZE_CHOICES)}
    ${radioGroup('view-line-spacing', 'Line spacing', SPACING_CHOICES)}
    <a class="view-more" href="#/settings/display"><span>All display settings</span><span data-icon="chevron-right" class="sm"></span></a>`);
  document.body.appendChild(popover);
  iconize(popover);
  anchor.setAttribute('aria-expanded', 'true');

  const sync = () => {
    const layout = currentLayout();
    for (const input of $$('input[name="view-style"]', popover)) input.checked = input.value === layout.layoutStyle;
    for (const input of $$('input[name="view-density"]', popover)) input.checked = input.value === layout.density;
    for (const input of $$('input[name="view-pane"]', popover)) input.checked = input.value === layout.pane;
    const avatars = $('[data-view="avatars"]', popover);
    avatars.checked = layout.avatars && layout.density !== 'compact';
    avatars.disabled = layout.density === 'compact';
    $('[data-view-note]', popover).textContent = layout.density === 'compact' ? 'Not in compact' : '';
    $('[data-view="checkboxes"]', popover).checked = layout.checkboxes === 'always';
    $('[data-view="label-rows"]', popover).checked = colorRowsEnabled();
    for (const input of $$('input[name="view-message-size"]', popover)) input.checked = input.value === layout.messageSize;
    for (const input of $$('input[name="view-line-spacing"]', popover)) input.checked = input.value === layout.lineSpacing;
    for (const input of $$('input[name="view-pinned"]', popover)) input.checked = input.value === pinnedShow();
  };
  sync();

  const place = () => {
    const rect = cssRect(anchor);
    const view = viewportSize();
    const width = popover.offsetWidth;
    const left = Math.min(Math.max(EDGE, rect.right - width), view.width - width - EDGE);
    const below = rect.bottom + GAP;
    const top = below + popover.offsetHeight > view.height - EDGE ? Math.max(EDGE, view.height - popover.offsetHeight - EDGE) : below;
    popover.style.left = `${left}px`;
    popover.style.top = `${top}px`;
  };
  place();

  const unsubscribe = subscribeLayout(sync);
  let closed = false;
  const close = (restoreFocus = false) => {
    if (closed) return;
    closed = true;
    unsubscribe();
    document.removeEventListener('pointerdown', onOutside, true);
    window.removeEventListener('resize', onResize);
    popover.remove();
    anchor.setAttribute('aria-expanded', 'false');
    if (restoreFocus) anchor.focus();
  };
  const onOutside = (event) => {
    if (!popover.contains(event.target) && !anchor.contains(event.target)) close();
  };
  const onResize = () => close();

  popover.addEventListener('change', (event) => {
    const input = event.target;
    if (input.name === 'view-style') setLayout({ layoutStyle: input.value });
    else if (input.name === 'view-density') setLayout({ density: input.value });
    else if (input.name === 'view-pane') setLayout({ pane: input.value });
    else if (input.name === 'view-pinned') setPinnedShow(input.value);
    else if (input.name === 'view-message-size') setLayout({ messageSize: input.value });
    else if (input.name === 'view-line-spacing') setLayout({ lineSpacing: input.value });
    else if (input.dataset.view === 'avatars') setLayout({ avatars: input.checked });
    else if (input.dataset.view === 'checkboxes') setLayout({ checkboxes: input.checked ? 'always' : 'hover' });
    else if (input.dataset.view === 'label-rows') setColorRows(input.checked);
  });
  popover.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
    }
  });
  popover.addEventListener('click', (event) => {
    if (event.target.closest('.view-more')) close();
  });
  popover.addEventListener('view:close', () => close());
  document.addEventListener('pointerdown', onOutside, true);
  window.addEventListener('resize', onResize);
  ($('input:checked', popover) ?? $('input', popover)).focus();
}
