/**
 * Hosts one settings section: renders it, keeps the model in sync with the controls (data-bind), shows
 * validation messages, tracks unsaved changes and drives the Save and Discard buttons.
 *
 * A section object provides:
 *   model            editable values
 *   render()         inner markup
 *   validate()       {path: message}
 *   onChange?(path, value)       after a bound control changed
 *   actions?         {name: (element, event, host) => void | Promise<void>} for data-action="name"
 *   parts?           {name: () => markup} for data-part="name" regions that are re-rendered on demand
 *   mounted?(host)   after the markup is in the page (attach listeners with host.on)
 *   dirtyExtra?()    extra state that is not part of the model
 */
import { $, $$, html, on, render } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { toast, withPending } from '../../core/ui.js';
import { chipItems } from './controls.js';
import { getPath, setPath, splitAddresses, toInt } from './model/util.js';

const FIELD_SELECTOR = '[data-bind]';

function readControl(element) {
  if (element.type === 'checkbox') return element.checked;
  const kind = element.dataset.type;
  if (kind === 'number') return element.value === '' ? '' : Number(element.value);
  if (kind === 'int') return toInt(element.value, 0);
  return element.value;
}

function evaluate(expression, model) {
  return expression.split('&').every((raw) => {
    let term = raw.trim();
    const negate = term.startsWith('!') && !term.includes('=');
    if (negate) term = term.slice(1);
    const [left, right] = term.split(/!?=/);
    const value = getPath(model, left);
    let result;
    if (right === undefined) result = Array.isArray(value) ? value.length > 0 : Boolean(value);
    else result = term.includes('!=') ? String(value) !== right : String(value) === right;
    return negate ? !result : result;
  });
}

/**
 * @param {HTMLElement} panel
 * @param {object} section
 * @param {{title: string, description: string, icon: string, baseline?: string, save: (section: object, host: object) => Promise<void>, onDirty: (dirty: boolean) => void}} options
 */
export function mountSection(panel, section, options) {
  const touched = new Set();
  const cleanups = [];
  let submitted = false;
  let baseline = options.baseline ?? JSON.stringify(section.model);
  let forcedDirty = false;
  let destroyed = false;

  render(
    panel,
    html`<div class="settings-card-header"><span class="settings-icon"><span data-icon="${options.icon}"></span></span><div><h2>${options.title}</h2><p>${options.description}</p></div></div>
      <form class="settings-form" novalidate data-section-form>${section.render()}</form>
      <div class="settings-savebar" data-savebar>
        <span class="dirty-note" data-dirty-note hidden><span class="dirty-dot" aria-hidden="true"></span>Unsaved changes</span>
        <span class="savebar-actions">
          <button type="button" class="btn ghost small" data-discard hidden>Discard changes</button>
          <button type="submit" class="btn primary small" data-save disabled>Save changes</button>
        </span>
      </div>`,
  );
  iconize(panel);
  const form = $('[data-section-form]', panel);
  const saveButton = $('[data-save]', panel);
  const discardButton = $('[data-discard]', panel);
  const dirtyNote = $('[data-dirty-note]', panel);

  const host = {
    panel,
    section,
    on(type, selector, handler) {
      cleanups.push(on(panel, type, selector, handler));
    },
    getBaseline: () => baseline,
    isDirty() {
      return forcedDirty || JSON.stringify(section.model) !== baseline || Boolean(section.dirtyExtra?.());
    },
    markDirty() {
      forcedDirty = true;
      host.refresh();
    },
    /** Re-renders a data-part region and refreshes derived state. */
    renderPart(name) {
      const target = $(`[data-part="${name}"]`, panel);
      if (target && section.parts?.[name]) {
        render(target, html`${section.parts[name]()}`);
        iconize(target);
        section.afterRender?.(host);
      }
      host.refresh();
    },
    rerender() {
      submitted = false;
      render(form, section.render());
      iconize(form);
      section.afterRender?.(host);
      host.refresh();
    },
    refresh() {
      if (destroyed) return;
      for (const element of $$('[data-show]', panel)) element.hidden = !evaluate(element.dataset.show, section.model);
      for (const element of $$('[data-enable]', panel)) {
        const enabled = evaluate(element.dataset.enable, section.model);
        element.classList.toggle('is-disabled', !enabled);
        for (const control of $$('input, select, textarea, button', element)) control.disabled = !enabled;
      }
      const errors = section.validate();
      for (const slot of $$('[data-error-for]', panel)) {
        const path = slot.dataset.errorFor;
        const message = errors[path];
        const visible = Boolean(message) && (submitted || touched.has(path));
        slot.hidden = !visible;
        slot.textContent = visible ? message : '';
        for (const control of $$(FIELD_SELECTOR, slot.closest('.field, .settings-row') ?? slot.parentElement ?? panel)) {
          if (control.dataset.bind === path) control.setAttribute('aria-invalid', visible ? 'true' : 'false');
        }
      }
      const dirty = host.isDirty();
      saveButton.disabled = !dirty || saveButton.getAttribute('aria-busy') === 'true';
      discardButton.hidden = !dirty;
      dirtyNote.hidden = !dirty;
      options.onDirty(dirty);
      return errors;
    },
    /** Marks the current model as saved. */
    commit() {
      baseline = JSON.stringify(section.model);
      forcedDirty = false;
      submitted = false;
      touched.clear();
      host.refresh();
    },
    /** Shows every validation message now (used before a save or before leaving a sub-form). */
    showErrors() {
      submitted = true;
      return host.refresh();
    },
    destroy() {
      destroyed = true;
      for (const cleanup of cleanups) cleanup();
    },
  };

  const bound = (event, element) => {
    if (element.type === 'radio' && !element.checked) return;
    const path = element.dataset.bind;
    const value = readControl(element);
    setPath(section.model, path, value);
    if (event.type === 'change' || element.type === 'checkbox') touched.add(path);
    section.onChange?.(path, value, host, element);
    host.refresh();
  };
  host.on('input', FIELD_SELECTOR, bound);
  host.on('change', FIELD_SELECTOR, bound);
  host.on('focusout', FIELD_SELECTOR, (_event, element) => {
    touched.add(element.dataset.bind);
    host.refresh();
  });

  const commitChips = (input) => {
    const path = input.dataset.chipsInput;
    const list = getPath(section.model, path) ?? [];
    for (const address of splitAddresses(input.value)) {
      if (!list.some((item) => item.toLowerCase() === address.toLowerCase())) list.push(address);
    }
    setPath(section.model, path, list);
    input.value = '';
    touched.add(path);
    refreshChips(path);
    section.onChange?.(path, list, host, input);
    host.refresh();
  };
  const refreshChips = (path) => {
    const target = $(`[data-part="chips:${path}"]`, panel);
    if (target) {
      render(target, html`${chipItems(getPath(section.model, path) ?? [])}`);
      iconize(target);
    }
  };
  host.on('keydown', '[data-chips-input]', (event, input) => {
    if (['Enter', ',', ';'].includes(event.key) && input.value.trim() !== '') {
      event.preventDefault();
      commitChips(input);
    } else if (event.key === 'Enter') {
      event.preventDefault();
    } else if (event.key === 'Backspace' && input.value === '') {
      const list = getPath(section.model, input.dataset.chipsInput) ?? [];
      if (list.length > 0) {
        list.pop();
        refreshChips(input.dataset.chipsInput);
        section.onChange?.(input.dataset.chipsInput, list, host, input);
        host.refresh();
      }
    }
  });
  host.on('focusout', '[data-chips-input]', (_event, input) => {
    if (input.value.trim() !== '') commitChips(input);
    else {
      touched.add(input.dataset.chipsInput);
      host.refresh();
    }
  });
  host.on('click', '[data-chip-remove]', (_event, button) => {
    const box = button.closest('[data-chips]');
    const path = box.dataset.chips;
    const list = getPath(section.model, path) ?? [];
    list.splice(Number(button.dataset.chipRemove), 1);
    refreshChips(path);
    touched.add(path);
    section.onChange?.(path, list, host, button);
    host.refresh();
  });

  host.on('click', '[data-action]', (event, element) => {
    const action = section.actions?.[element.dataset.action];
    if (!action) return;
    event.preventDefault();
    const result = action(element, event, host);
    if (result && typeof result.then === 'function') {
      void result.then(
        () => host.refresh(),
        (error) => toast(error instanceof Error ? error.message : 'Something went wrong.', 'error'),
      );
    } else host.refresh();
  });

  host.on('click', '[data-discard]', () => {
    section.reset();
    baseline = JSON.stringify(section.model);
    forcedDirty = false;
    submitted = false;
    touched.clear();
    host.rerender();
  });

  const submit = async (event) => {
    event.preventDefault();
    submitted = true;
    const errors = host.refresh();
    if (Object.keys(errors).length > 0) {
      toast('Some fields need attention before saving.', 'error');
      const slot = $$('[data-error-for]', panel).find((element) => !element.hidden);
      slot?.closest('.field, .settings-row')?.querySelector('input, select, textarea')?.focus();
      return;
    }
    await withPending(saveButton, async () => {
      try {
        await options.save(section, host);
      } catch (error) {
        toast(error instanceof Error ? error.message : 'Something went wrong.', 'error');
      }
    });
    host.refresh();
  };
  saveButton.addEventListener('click', (event) => {
    void submit(event);
  });
  form.addEventListener('submit', (event) => {
    void submit(event);
  });

  section.mounted?.(host);
  section.afterRender?.(host);
  host.refresh();
  return host;
}
