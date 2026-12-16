/**
 * Form control markup for the settings sections. Every control carries `data-bind="<path in the section model>"`;
 * binder.js reads it back. Visibility and enabled state are declared with data-show / data-enable (see binder.js).
 */
import { esc, html, raw } from '../../core/dom.js';
import { getPath } from './model/util.js';

function attrs(map) {
  return raw(
    Object.entries(map)
      .filter(([, value]) => value !== undefined && value !== null && value !== false)
      .map(([key, value]) => (value === true ? key : `${key}="${esc(value)}"`))
      .join(' '),
  );
}

function errorSlot(path) {
  return html`<span class="field-error" role="alert" data-error-for="${path}" hidden></span>`;
}

function hintLine(hint) {
  return hint ? html`<small class="field-hint">${hint}</small>` : '';
}

function wrap(path, { show, enable, className = '' }, content) {
  return html`<div class="field ${className}" ${attrs({ 'data-show': show, 'data-enable': enable })}>${content}</div>`;
}

function idFor(path) {
  return `f-${path.replace(/[^\w-]/g, '-')}`;
}

/** Returns control builders bound to one section model. */
export function controls(model) {
  const read = (path) => getPath(model, path);

  return {
    text(path, { label, type = 'text', placeholder, hint, list, autocomplete = 'off', show, enable, required, min, max, step, inputmode, className } = {}) {
      const id = idFor(path);
      return wrap(path, { show, enable, className }, html`
        <label class="field-label" for="${id}">${label}</label>
        <input class="text-field" id="${id}" ${attrs({ type, placeholder, list, autocomplete, required, min, max, step, inputmode, value: read(path) ?? '', 'data-bind': path, 'data-type': type === 'number' ? 'number' : undefined })}>
        ${hintLine(hint)}${errorSlot(path)}`);
    },

    textarea(path, { label, rows = 4, hint, show, enable, placeholder } = {}) {
      const id = idFor(path);
      return wrap(path, { show, enable }, html`
        <label class="field-label" for="${id}">${label}</label>
        <textarea class="text-field" id="${id}" ${attrs({ rows, placeholder, spellcheck: false, 'data-bind': path })}>${read(path) ?? ''}</textarea>
        ${hintLine(hint)}${errorSlot(path)}`);
    },

    select(path, options, { label, hint, show, enable, type, className, ariaLabel } = {}) {
      const id = idFor(path);
      const current = String(read(path) ?? '');
      const known = options.some((option) => String(option.value) === current);
      const shown = known || current === '' ? options : [...options, { value: current, label: current }];
      return wrap(path, { show, enable, className }, html`
        ${label ? html`<label class="field-label" for="${id}">${label}</label>` : ''}
        <select class="text-field" id="${id}" ${attrs({ 'data-bind': path, 'data-type': type, 'aria-label': label ? undefined : ariaLabel })}>
          ${current === '' && !known ? html`<option value="" selected disabled>Choose...</option>` : ''}
          ${shown.map((option) => html`<option value="${option.value}" ${attrs({ selected: String(option.value) === current })}>${option.label}</option>`)}
        </select>
        ${hintLine(hint)}${errorSlot(path)}`);
    },

    toggle(path, { label, description, show, enable } = {}) {
      const id = idFor(path);
      return html`<div class="settings-row" ${attrs({ 'data-show': show, 'data-enable': enable })}>
        <div><b><label for="${id}">${label}</label></b>${description ? html`<p>${description}</p>` : ''}${errorSlot(path)}</div>
        <input type="checkbox" class="switch" id="${id}" ${attrs({ checked: Boolean(read(path)), 'data-bind': path })}>
      </div>`;
    },

    check(path, { label, hint, show, enable } = {}) {
      const id = idFor(path);
      return html`<div class="field" ${attrs({ 'data-show': show, 'data-enable': enable })}>
        <label class="inline-check" for="${id}"><input type="checkbox" id="${id}" ${attrs({ checked: Boolean(read(path)), 'data-bind': path })}><span>${label}</span></label>
        ${hintLine(hint)}${errorSlot(path)}
      </div>`;
    },

    radios(path, options, { label, show, enable, name = path } = {}) {
      const current = String(read(path) ?? '');
      return html`<fieldset class="field radio-group" ${attrs({ 'data-show': show, 'data-enable': enable })}>
        <legend class="field-label">${label}</legend>
        <div class="radio-row">
          ${options.map((option, index) => html`<label class="inline-check"><input type="radio" name="${name}" value="${option.value}" ${attrs({ checked: String(option.value) === current, 'data-bind': path, id: `${idFor(path)}-${index}` })}><span>${option.label}</span></label>`)}
        </div>${errorSlot(path)}
      </fieldset>`;
    },

    /** Email list: chips with an add box. The model value is an array of strings. */
    chips(path, { label, placeholder = 'Add an address', hint, show, enable } = {}) {
      const id = idFor(path);
      return wrap(path, { show, enable, className: 'chips-field' }, html`
        <label class="field-label" for="${id}">${label}</label>
        <div class="chips-box" data-chips="${path}">
          <span data-part="chips:${path}">${chipItems(read(path) ?? [])}</span>
          <input class="chips-input" id="${id}" type="text" autocomplete="off" placeholder="${placeholder}" data-chips-input="${path}">
        </div>
        ${hintLine(hint)}${errorSlot(path)}`);
    },

    colour(path, { label, error } = {}) {
      return html`<input class="color-input" type="color" aria-label="${label}" ${attrs({ value: toHex(read(path)), 'data-bind': path, 'data-error-input': error })}>`;
    },
  };
}

/** Chip list markup, also used to refresh the list after a change. */
export function chipItems(values) {
  return values.map((value, index) => html`<span class="chip">${value}<button type="button" class="chip-remove" data-chip-remove="${index}" aria-label="Remove ${value}"><span data-icon="x" class="xs"></span></button></span>`);
}

/** <input type="color"> only accepts #rrggbb; SOGo stores values such as "#F00" as well. */
function toHex(value) {
  const text = String(value ?? '').trim();
  if (/^#[0-9a-f]{6}$/i.test(text)) return text.toLowerCase();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(text);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toLowerCase();
  return '#aaaaaa';
}

/** A notice box: tone is 'info' or 'warn'. */
export function notice(tone, content) {
  return html`<div class="notice ${tone}" role="note">${content}</div>`;
}

/** Link that opens the mailcow web interface in a new tab. */
export function externalLink(url, label, className = 'btn small') {
  return html`<a class="${className}" href="${url}" target="_blank" rel="noopener noreferrer">${label}<span data-icon="external-link" class="sm"></span></a>`;
}
