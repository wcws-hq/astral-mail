/** Reading and writing editor model fields by dotted path, so form controls can name the field they edit. */

const FORBIDDEN = new Set(['__proto__', 'prototype', 'constructor']);

function segments(path) {
  const parts = String(path).split('.');
  if (parts.some((part) => part === '' || FORBIDDEN.has(part))) throw new Error(`Invalid field path: ${path}`);
  return parts;
}

/** Reads `model.a.b`. */
export function getPath(model, path) {
  return segments(path).reduce((value, key) => (value === undefined || value === null ? undefined : value[key]), model);
}

/**
 * Writes `model.a.b` and returns the model. The parent objects must already exist.
 * @param {object} model
 * @param {string} path
 * @param {unknown} value
 */
export function setPath(model, path, value) {
  const parts = segments(path);
  const last = parts.pop();
  const parent = parts.reduce((object, key) => object[key], model);
  parent[last] = value;
  return model;
}

/**
 * The model value for a form control: booleans from checkboxes, numbers for `data-type="number"`
 * (empty gives an empty string so half-typed values are not turned into 0), text otherwise.
 */
export function controlValue(control) {
  if (control.dataset.type === 'flag') return control.checked ? 1 : 0;
  if (control instanceof HTMLInputElement && control.type === 'checkbox') return control.checked;
  if (control.dataset.type === 'number') return control.value === '' ? '' : Number(control.value);
  return control.value;
}
