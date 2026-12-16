/**
 * The label panel ("Label as:"): a search box, the labels with a checkbox (checked, or dashed when only some of the
 * selected messages have it), and Create new label and Manage labels. A choice is applied at once to every message it
 * is opened for. On a phone it is a bottom sheet. It follows the combobox and listbox pattern: focus stays in the search
 * box, the arrow keys move the highlighted label, typing filters, Enter toggles and Escape closes.
 *
 * The caller owns the messages: it passes the items, a function that reads their current flags, and `onApplied`, which it
 * uses to update its own copy and redraw. Labels are IMAP keywords set with SOGo's addOrRemoveLabel (actions.js).
 */
import { $, $$, esc, html } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { labelStyle, nextPaletteColor } from '../../core/label-colors.js';
import { href, navigate } from '../../core/router.js';
import { cssRect, viewportSize, widthQuery } from '../../core/ui-scale.js';
import { errorMessage, toast } from '../../core/ui.js';
import { MAX_LABEL_NAME } from '../settings/model/labels.js';
import { setLabel } from './actions.js';
import { openQuickFilter, sieveSupport } from './filter-from-message.js';
import { bindColorPicker, colorPickerMarkup } from './label-color-picker.js';
import { appliedText, filterLabels, hasLabel, hasLabelNamed, labelStates, newLabelProblem, nextOperation, ruleEntries } from './label-model.js';
import { createLabel } from './label-store.js';
import { labels as allLabels } from './store.js';

const PANEL_ID = 'labelPanel';
const SHEET_QUERY = '(max-width: 720px)';
const GAP = 6;
const EDGE = 8;
const MAX_HEIGHT = 520;
const UNDO_MS = 6000;
const CREATE = '\u0000create';

const STATE_TEXT = {
  all: (many) => (many ? 'applied to all selected messages' : 'applied'),
  some: () => 'applied to some of the selected messages',
  none: () => 'not applied',
};

/** A toast with an Undo button, in the style of the undo-send toast. */
function undoToast(text, onUndo) {
  const stack = $('#toastStack');
  if (!stack) return;
  const node = document.createElement('div');
  node.className = 'toast undo-toast';
  node.setAttribute('role', 'status');
  node.innerHTML = `<span class="undo-text">${esc(text)}.</span><button type="button" class="undo-button">Undo</button><span class="undo-bar" aria-hidden="true"></span>`;
  node.style.setProperty('--undo-ms', `${UNDO_MS}ms`);
  const timer = window.setTimeout(() => node.remove(), UNDO_MS);
  node.querySelector('.undo-button')?.addEventListener('click', () => {
    window.clearTimeout(timer);
    node.remove();
    void onUndo();
  });
  stack.appendChild(node);
}

/** Closes the open panel, if any. */
function closeLabelPanel() {
  document.getElementById(PANEL_ID)?.dispatchEvent(new Event('lbl:close'));
}

/**
 * @param {{getBoundingClientRect: () => object, focus: () => void, contains?: (node: Node) => boolean}} anchor where the panel opens and where focus returns
 * @param {{
 *   items: {folder: object, uid: number}[],
 *   flagsOf: () => string[][],
 *   onApplied: (labelId: string, add: boolean, items: object[]) => void,
 *   message?: {sender?: string, subject?: string},
 * }} options `flagsOf` returns the current flags of each item, in the order of `items`; `message` (one message only) adds the "always label" rules
 */
export function openLabelPanel(anchor, options) {
  closeLabelPanel();
  const sheet = widthQuery(SHEET_QUERY).matches;
  const many = options.items.length > 1;
  const state = { query: '', active: '', mode: 'list', color: '', busy: false };
  let closed = false;
  let unbindColors = () => undefined;

  const scrim = sheet ? document.createElement('div') : null;
  if (scrim) scrim.className = 'lbl-scrim';
  const panel = document.createElement('div');
  panel.className = `lbl-panel${sheet ? ' is-sheet' : ''}`;
  panel.id = PANEL_ID;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Apply labels');
  panel.innerHTML = String(html`<div class="lbl-grab" aria-hidden="true"></div>
    <div class="lbl-view" data-view="list">
      <div class="lbl-head"><label class="lbl-title" for="lblSearch">Label as:</label><button type="button" class="icon-button lbl-close" data-close aria-label="Close"><span data-icon="x" class="sm"></span></button></div>
      <div class="lbl-search-row"><span data-icon="search" class="sm" aria-hidden="true"></span><input id="lblSearch" class="lbl-search" type="text" role="combobox" aria-expanded="true" aria-controls="lblList" aria-autocomplete="list" autocomplete="off" spellcheck="false" maxlength="${MAX_LABEL_NAME}" placeholder="Search or create a label"></div>
      <ul id="lblList" class="lbl-list" role="listbox" aria-multiselectable="true" aria-label="Labels"></ul>
      <p class="lbl-empty" data-empty hidden></p>
      <div class="lbl-rules" data-rules hidden></div>
      <div class="lbl-foot"><button type="button" class="lbl-link" data-open-create><span data-icon="plus" class="sm"></span>Create new label</button><button type="button" class="lbl-link" data-manage><span data-icon="settings" class="sm"></span>Manage labels</button></div>
    </div>
    <form class="lbl-view lbl-create" data-view="create" hidden novalidate>
      <div class="lbl-head"><h3 class="lbl-title" id="lblCreateTitle">New label</h3><button type="button" class="icon-button lbl-close" data-close aria-label="Close"><span data-icon="x" class="sm"></span></button></div>
      <div class="field"><label class="field-label" for="lblName">Name</label><input id="lblName" class="text-field" type="text" maxlength="${MAX_LABEL_NAME}" autocomplete="off" aria-describedby="lblNameError"><span class="field-error" id="lblNameError" role="alert" hidden></span></div>
      <div class="field"><span class="field-label" id="lblColorLabel">Color</span><div data-colors></div></div>
      <div class="lbl-create-foot"><button type="button" class="btn small" data-cancel-create>Cancel</button><button type="submit" class="btn small primary" data-submit-create>Create</button></div>
    </form>
    <div class="sr-only" role="status" aria-live="polite" data-live></div>`);

  const search = $('#lblSearch', panel);
  const list = $('#lblList', panel);
  const live = $('[data-live]', panel);
  const nameInput = $('#lblName', panel);

  const flags = () => options.flagsOf();
  const states = () => labelStates(allLabels(), flags());
  const visible = () => filterLabels(allLabels(), state.query);
  /** The row that creates a label named like the search text; there when the text is not the name of a label yet. */
  const offersCreate = () => state.query.trim() !== '' && !hasLabelNamed(allLabels(), state.query);
  const rowIds = () => [...visible().map((label) => label.id), ...(offersCreate() ? [CREATE] : [])];
  const labelById = (id) => allLabels().find((label) => label.id === id);

  function setActive(id, { scroll = true } = {}) {
    state.active = id;
    for (const row of $$('.lbl-opt', list)) row.classList.toggle('is-active', row.dataset.id === id);
    const row = $$('.lbl-opt', list).find((candidate) => candidate.dataset.id === id);
    if (row) {
      search.setAttribute('aria-activedescendant', row.id);
      if (scroll) row.scrollIntoView({ block: 'nearest' });
    } else {
      search.removeAttribute('aria-activedescendant');
    }
    paintRules();
  }

  function optionMarkup(label, status, index) {
    return html`<li class="lbl-opt${label.id === state.active ? ' is-active' : ''}" role="option" id="lblOpt${index}" data-id="${label.id}" data-state="${status}" aria-selected="${status === 'all'}" aria-label="${label.name}, ${STATE_TEXT[status](many)}" title="${label.name}"><span class="lbl-check" aria-hidden="true">${status === 'all' ? html`<span data-icon="check" class="xs"></span>` : status === 'some' ? html`<span class="lbl-dash"></span>` : ''}</span><span class="lbl-dot" style="${labelStyle(label.color)}" aria-hidden="true"></span><span class="lbl-opt-name">${label.name}</span></li>`;
  }

  function paintList() {
    const current = states();
    const rows = visible();
    if (!rowIds().includes(state.active)) state.active = rowIds()[0] ?? '';
    const create = offersCreate()
      ? html`<li class="lbl-opt lbl-opt-create${state.active === CREATE ? ' is-active' : ''}" role="option" id="lblOptCreate" data-id="${CREATE}" aria-selected="false"><span class="lbl-check" aria-hidden="true"><span data-icon="plus" class="xs"></span></span><span class="lbl-opt-name">Create "${state.query.trim()}"</span></li>`
      : '';
    const empty = $('[data-empty]', panel);
    empty.hidden = rows.length > 0 || offersCreate();
    empty.textContent = allLabels().length === 0 ? 'You have no labels yet. Create one below.' : 'No labels match.';
    list.innerHTML = String(html`${rows.map((label, index) => optionMarkup(label, current.get(label.id) ?? 'none', index))}${create}`);
    iconize(list);
    setActive(state.active, { scroll: false });
  }

  function paintRules() {
    const box = $('[data-rules]', panel);
    const label = labelById(state.active);
    const entries = options.message && sieveSupport() === true && label ? ruleEntries({ sender: options.message.sender, subject: options.message.subject, labelName: label.name }) : [];
    box.hidden = entries.length === 0;
    box.innerHTML = String(html`${entries.map((entry) => html`<button type="button" class="lbl-link lbl-rule" data-rule="${entry.kind}" title="${entry.text}"><span data-icon="filter" class="sm"></span><span class="lbl-rule-text">${entry.text}</span></button>`)}`);
    iconize(box);
  }

  function paintMode() {
    $('[data-view="list"]', panel).hidden = state.mode !== 'list';
    $('[data-view="create"]', panel).hidden = state.mode !== 'create';
    panel.setAttribute('aria-label', state.mode === 'create' ? 'New label' : 'Apply labels');
    place();
  }

  function say(text) {
    live.textContent = '';
    window.setTimeout(() => {
      live.textContent = text;
    }, 30);
  }

  /** Puts the label on every message that lacks it, or takes it off when every message has it. */
  async function apply(label) {
    const before = flags();
    const add = nextOperation(labelStates([label], before).get(label.id)) === 'add';
    const changed = options.items.filter((_, index) => (add ? !hasLabel(before[index] ?? [], label.id) : hasLabel(before[index] ?? [], label.id)));
    if (changed.length === 0) return;
    options.onApplied(label.id, add, changed);
    if (!closed) paintList();
    try {
      await setLabel(changed, label.id, add);
    } catch (error) {
      options.onApplied(label.id, !add, changed);
      if (!closed) paintList();
      toast(errorMessage(error), 'error');
      return;
    }
    say(`${label.name} ${add ? 'applied to' : 'removed from'} ${changed.length} ${changed.length === 1 ? 'message' : 'messages'}`);
    if (many) {
      undoToast(appliedText(changed.length, add), async () => {
        options.onApplied(label.id, !add, changed);
        if (!closed) paintList();
        try {
          await setLabel(changed, label.id, !add);
        } catch (error) {
          options.onApplied(label.id, add, changed);
          if (!closed) paintList();
          toast(errorMessage(error), 'error');
        }
      });
    }
  }

  function openCreate(name) {
    state.mode = 'create';
    state.color = nextPaletteColor(allLabels().map((label) => label.color));
    $('[data-colors]', panel).innerHTML = String(colorPickerMarkup(state.color, 'lblNew'));
    unbindColors();
    unbindColors = bindColorPicker($('[data-colors]', panel), (hex) => {
      state.color = hex;
    });
    nameInput.value = name;
    showNameError('');
    paintMode();
    nameInput.focus();
    nameInput.select();
  }

  function closeCreate() {
    state.mode = 'list';
    paintMode();
    search.focus();
  }

  function showNameError(message) {
    const error = $('#lblNameError', panel);
    error.hidden = message === '';
    error.textContent = message;
    if (message === '') nameInput.removeAttribute('aria-invalid');
    else nameInput.setAttribute('aria-invalid', 'true');
  }

  async function submitCreate() {
    if (state.busy) return;
    const problem = newLabelProblem(nameInput.value, allLabels(), MAX_LABEL_NAME);
    showNameError(problem);
    if (problem) {
      nameInput.focus();
      return;
    }
    state.busy = true;
    const button = $('[data-submit-create]', panel);
    button.disabled = true;
    try {
      const created = await createLabel({ name: nameInput.value, color: state.color });
      state.query = '';
      search.value = '';
      state.active = created.id;
      state.mode = 'list';
      paintMode();
      paintList();
      search.focus();
      const label = labelById(created.id) ?? created;
      await apply(label);
    } catch (error) {
      showNameError(errorMessage(error));
    } finally {
      state.busy = false;
      button.disabled = false;
    }
  }

  function close(restoreFocus) {
    if (closed) return;
    closed = true;
    unbindColors();
    document.removeEventListener('pointerdown', onOutside, true);
    window.removeEventListener('resize', onResize);
    panel.remove();
    scrim?.remove();
    if (restoreFocus) anchor.focus();
  }

  function place() {
    if (sheet) return;
    const rect = cssRect(anchor);
    const view = viewportSize();
    const height = Math.min(MAX_HEIGHT, view.height - 2 * EDGE);
    panel.style.maxHeight = `${height}px`;
    const left = Math.min(Math.max(EDGE, rect.left), view.width - panel.offsetWidth - EDGE);
    const below = rect.bottom + GAP;
    const top = below + panel.offsetHeight > view.height - EDGE ? Math.max(EDGE, Math.min(rect.top - panel.offsetHeight - GAP, view.height - panel.offsetHeight - EDGE)) : below;
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
  }

  const onOutside = (event) => {
    if (panel.contains(event.target) || anchor.contains?.(event.target)) return;
    close(false);
  };
  const onResize = () => close(false);

  async function choose(id) {
    if (id === CREATE) {
      openCreate(state.query.trim());
      return;
    }
    const label = labelById(id);
    if (label) await apply(label);
  }

  function move(step) {
    const ids = rowIds();
    if (ids.length === 0) return;
    const index = ids.indexOf(state.active);
    setActive(ids[step === Infinity ? ids.length - 1 : step === -Infinity ? 0 : (index + step + ids.length) % ids.length] ?? '');
  }

  function startRule(kind) {
    const label = labelById(state.active);
    if (!label || !options.message) return;
    close(false);
    void openQuickFilter({ from: options.message.sender ?? '', subject: options.message.subject ?? '' }, { only: kind, label: label.id });
  }

  panel.addEventListener('lbl:close', () => close(false));
  search.addEventListener('input', () => {
    state.query = search.value;
    state.active = '';
    paintList();
  });
  list.addEventListener('mousedown', (event) => event.preventDefault());
  list.addEventListener('mousemove', (event) => {
    const row = event.target instanceof Element ? event.target.closest('.lbl-opt') : null;
    if (row && row.dataset.id !== state.active) setActive(row.dataset.id, { scroll: false });
  });
  list.addEventListener('click', (event) => {
    const row = event.target instanceof Element ? event.target.closest('.lbl-opt') : null;
    if (row) void choose(row.dataset.id ?? '');
  });
  panel.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest('[data-close]')) close(true);
    else if (target.closest('[data-open-create]')) openCreate(state.query.trim());
    else if (target.closest('[data-cancel-create]')) closeCreate();
    else if (target.closest('[data-manage]')) {
      close(false);
      navigate(href('settings', 'labels'));
    } else {
      const rule = target.closest('[data-rule]');
      if (rule) startRule(rule.dataset.rule);
    }
  });
  panel.addEventListener('submit', (event) => {
    event.preventDefault();
    void submitCreate();
  });
  nameInput.addEventListener('input', () => showNameError(''));
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (state.mode === 'create') closeCreate();
      else close(true);
      return;
    }
    if (event.key === 'Tab') {
      const stops = $$('button, input, [href]', panel).filter((element) => !element.disabled && element.tabIndex >= 0 && element.getClientRects().length > 0 && !element.closest('[hidden]'));
      const first = stops[0];
      const last = stops.at(-1);
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
      return;
    }
    if (event.target !== search) return;
    if (event.key === 'ArrowDown') move(1);
    else if (event.key === 'ArrowUp') move(-1);
    else if (event.key === 'Home' && search.value === '') move(-Infinity);
    else if (event.key === 'End' && search.value === '') move(Infinity);
    else if (event.key === 'Enter') void choose(state.active);
    else return;
    event.preventDefault();
  });

  if (scrim) {
    scrim.addEventListener('click', () => close(true));
    document.body.appendChild(scrim);
  }
  document.body.appendChild(panel);
  iconize(panel);
  const own = options.flagsOf();
  const states0 = labelStates(allLabels(), own);
  state.active = allLabels().find((label) => states0.get(label.id) !== 'none')?.id ?? allLabels()[0]?.id ?? '';
  paintList();
  place();
  document.addEventListener('pointerdown', onOutside, true);
  window.addEventListener('resize', onResize);
  search.focus();
  list.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' });
  return { close: () => close(false) };
}
