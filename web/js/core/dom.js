/** Small DOM helpers shared by every view. */

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Escapes text for use inside HTML content or attribute values. */
export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ESCAPES[char]);
}

class SafeHtml {
  constructor(value) {
    this.value = value;
  }
  toString() {
    return this.value;
  }
}

/** Marks a string as already-safe markup so html`` does not escape it. Only use on trusted strings. */
export function raw(markup) {
  return new SafeHtml(String(markup));
}

function part(value) {
  if (value instanceof SafeHtml) return value.value;
  if (Array.isArray(value)) return value.map(part).join('');
  return esc(value);
}

/**
 * Tagged template that escapes every interpolated value unless it came from raw() or another html``.
 * Returns a SafeHtml; use render() or String() to get the markup.
 */
export function html(strings, ...values) {
  let out = strings[0];
  for (let index = 0; index < values.length; index += 1) {
    out += part(values[index]) + strings[index + 1];
  }
  return new SafeHtml(out);
}

/** Replaces the children of an element with markup from html``. */
export function render(element, markup) {
  element.innerHTML = String(markup);
  return element;
}

/**
 * Delegated event listener: calls handler(event, matchedElement) when an event
 * originates inside an element matching selector. Returns a function that removes the listener.
 */
export function on(root, type, selector, handler) {
  const listener = (event) => {
    const target = event.target instanceof Element ? event.target.closest(selector) : null;
    if (target && root.contains(target)) handler(event, target);
  };
  root.addEventListener(type, listener);
  return () => root.removeEventListener(type, listener);
}

export function debounce(fn, waitMs) {
  let timer = 0;
  const debounced = (...args) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      fn(...args);
    }, waitMs);
  };
  debounced.cancel = () => {
    window.clearTimeout(timer);
  };
  return debounced;
}
