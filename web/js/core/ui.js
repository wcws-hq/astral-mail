/** Shared UI building blocks: toasts, modals, confirmation, and loading/empty/error states. */
import { $, $$, esc, html, render } from './dom.js';
import { folderArt } from './empty-art.js';
import { iconize, iconSvg } from './icons.js';

const TOAST_MS = 3600;
let modalCounter = 0;

/** Shows a short message in the corner. type: 'success' | 'error'. */
export function toast(message, type = 'success') {
  const stack = $('#toastStack');
  if (!stack) return;
  const node = document.createElement('div');
  node.className = `toast${type === 'error' ? ' error' : ''}`;
  node.setAttribute('role', type === 'error' ? 'alert' : 'status');
  node.innerHTML = `<span class="icon">${iconSvg(type === 'error' ? 'alert-triangle' : 'check-circle')}</span><span>${esc(message)}</span>`;
  stack.appendChild(node);
  window.setTimeout(() => {
    node.remove();
  }, TOAST_MS);
}

/** Turns any thrown value into a message that is safe to show people. */
export function errorMessage(error, fallback = 'Something went wrong. Try again.') {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * Opens a dialog. `body` is an element or html`` markup. Each action is
 * {label, kind?: 'primary'|'danger'|'default', onClick?(event, dialog) => void|Promise<void>|false, closes?: boolean}.
 * An action that throws keeps the dialog open and shows the error; returning false also keeps it open.
 * @returns {{root: HTMLElement, form: HTMLFormElement, close: () => void}}
 */
export function openModal({ title, body, actions = [], size = 'normal', onClose }) {
  const root = $('#modalRoot');
  modalCounter += 1;
  const titleId = `modalTitle${modalCounter}`;
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop show';
  backdrop.innerHTML = String(html`
    <div class="modal-panel ${size === 'wide' ? 'wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="${titleId}">
      <div class="modal-head"><h3 id="${titleId}">${title}</h3>
        <button type="button" class="icon-button" data-modal-dismiss aria-label="Close"><span data-icon="x"></span></button>
      </div>
      <form class="form-stack" novalidate>
        <div class="modal-body"></div>
        <div class="modal-error" role="alert" hidden></div>
        <div class="form-actions"></div>
      </form>
    </div>`);
  const form = $('form', backdrop);
  const bodyHost = $('.modal-body', form);
  if (body instanceof Node) bodyHost.appendChild(body);
  else if (body !== undefined) bodyHost.innerHTML = String(body);
  const errorBox = $('.modal-error', form);
  const actionHost = $('.form-actions', form);
  const previouslyFocused = document.activeElement;

  const close = () => {
    backdrop.remove();
    document.removeEventListener('keydown', onKeydown);
    if (previouslyFocused instanceof HTMLElement) previouslyFocused.focus();
    onClose?.();
  };
  const onKeydown = (event) => {
    if (backdrop !== root.lastElementChild) return;
    if (event.key === 'Escape') close();
    if (event.key !== 'Tab') return;
    const stops = $$('button, input, select, textarea, a[href]', backdrop).filter((el) => !el.disabled && el.type !== 'hidden' && el.getClientRects().length > 0);
    const first = stops[0];
    const last = stops[stops.length - 1];
    if (first === undefined || last === undefined) return;
    if (event.shiftKey && (document.activeElement === first || !backdrop.contains(document.activeElement))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !backdrop.contains(document.activeElement))) {
      event.preventDefault();
      first.focus();
    }
  };
  const dialog = { root: backdrop, form, close };

  for (const action of actions) {
    const button = document.createElement('button');
    button.type = action.kind === 'primary' || action.kind === 'danger' ? 'submit' : 'button';
    button.className = `btn${action.kind === 'primary' ? ' primary' : ''}${action.kind === 'danger' ? ' danger' : ''}`;
    button.textContent = action.label;
    if (button.type === 'button') {
      button.addEventListener('click', (event) => {
        void run(action, button, event);
      });
    } else {
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        void run(action, button, event);
      });
    }
    actionHost.appendChild(button);
  }

  async function run(action, button, event) {
    errorBox.hidden = true;
    button.disabled = true;
    try {
      const result = await action.onClick?.(event, dialog);
      if (result !== false && action.closes !== false) close();
    } catch (error) {
      errorBox.textContent = errorMessage(error);
      errorBox.hidden = false;
    } finally {
      button.disabled = false;
    }
  }

  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop || event.target.closest('[data-modal-dismiss]')) close();
  });
  document.addEventListener('keydown', onKeydown);
  root.appendChild(backdrop);
  iconize(backdrop);
  const first = $('input, select, textarea, button:not([data-modal-dismiss])', form);
  const checked = first instanceof HTMLInputElement && first.type === 'radio' ? $(`input[type="radio"][name="${first.name}"]:checked`, form) : null;
  (checked ?? first)?.focus();
  return dialog;
}

/** Asks for confirmation. Resolves true when the person confirms. */
export function confirmDialog({ title, message, confirmLabel = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    openModal({
      title,
      body: html`<p class="modal-message">${message}</p>`,
      actions: [
        { label: 'Cancel', onClick: () => finish(false) },
        { label: confirmLabel, kind: danger ? 'danger' : 'primary', onClick: () => finish(true) },
      ],
      onClose: () => finish(false),
    });
  });
}

/** Runs an async function while the button is disabled, so double clicks do nothing. */
export async function withPending(button, task) {
  if (button.disabled) return undefined;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    return await task();
  } finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
  }
}

export function showLoading(container, label = 'Loading') {
  render(container, html`<div class="state-block" role="status"><span class="spinner" aria-hidden="true"></span><p>${label}...</p></div>`);
}

/** `art: 'folder'` draws the folder picture in place of the small icon (a folder with nothing in it). */
export function showEmpty(container, { icon = 'inbox', title, text = '', art = '' }) {
  const picture = art === 'folder' ? folderArt() : html`<span class="empty-icon"><span data-icon="${icon}"></span></span>`;
  render(container, html`<div class="empty-state">${picture}<b>${title}</b>${text ? html`<p>${text}</p>` : ''}</div>`);
  iconize(container);
}

/** Shows an error with an optional retry button. */
export function showError(container, error, retry) {
  render(
    container,
    html`<div class="state-block error" role="alert"><span class="empty-icon"><span data-icon="alert-triangle"></span></span><b>We could not load this</b><p>${errorMessage(error)}</p>${retry ? html`<button type="button" class="btn small" data-retry>Try again</button>` : ''}</div>`,
  );
  iconize(container);
  if (retry) $('[data-retry]', container)?.addEventListener('click', retry);
}
