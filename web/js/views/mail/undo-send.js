/**
 * Undo send. After Send the message is held in the browser for a few seconds; nothing is posted to SOGo until the delay
 * ends. The controller is module-level, so a held message survives the composer closing and any route change.
 *
 * Leaving the page while a message is held must not lose it, so the pending sends go out at once when the page is being
 * closed (beforeunload, pagehide) and, on touch devices where a hidden tab can be frozen or discarded, when the tab is
 * hidden. On a desktop a hidden tab keeps running its timers, so switching tabs does not cut the undo window short.
 *
 * Scheduled sends never come through here: they hand the request to the backend and have their own cancel.
 */

export const UNDO_CHOICES = [0, 5, 10, 20, 30];
export const DEFAULT_UNDO_SECONDS = 10;
const STORAGE_KEY = 'astral-undo-send-seconds';
const MS = 1000;

/** The delay in seconds for a stored or chosen value: one of UNDO_CHOICES, else the default. */
export function parseUndoSeconds(value) {
  const seconds = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return UNDO_CHOICES.includes(seconds) ? seconds : DEFAULT_UNDO_SECONDS;
}

export function readUndoSeconds(storage = globalThis.localStorage) {
  try {
    return parseUndoSeconds(storage?.getItem(STORAGE_KEY));
  } catch {
    return DEFAULT_UNDO_SECONDS;
  }
}

export function writeUndoSeconds(seconds, storage = globalThis.localStorage) {
  try {
    storage?.setItem(STORAGE_KEY, String(parseUndoSeconds(seconds)));
  } catch {
    // storage unavailable (private mode): the choice still applies until the page reloads
  }
}

/** "Off", "5 seconds" for the options selector. */
export const undoLabel = (seconds) => (seconds === 0 ? 'Off' : `${seconds} seconds`);

/**
 * Holds sends for a delay. A held send is {state: 'pending' | 'sending'} until it ends as sent, failed or undone.
 * `begin` takes {delayMs, send(): Promise, onUndo?(), onSent?(result), onFailed?(error)} and returns the id.
 * Listeners get {type: 'queued' | 'undone' | 'sending' | 'sent' | 'failed', id, delayMs?, error?}.
 * @param {{setTimer?: typeof setTimeout, clearTimer?: typeof clearTimeout}} [timers]
 */
export function createUndoController({ setTimer = (...args) => setTimeout(...args), clearTimer = (id) => clearTimeout(id) } = {}) {
  const held = new Map();
  const listeners = new Set();
  let counter = 0;

  const emit = (event) => {
    for (const listener of listeners) listener(event);
  };

  async function run(id) {
    const entry = held.get(id);
    if (!entry || entry.state !== 'pending') return;
    clearTimer(entry.timer);
    entry.state = 'sending';
    emit({ type: 'sending', id });
    let result;
    try {
      result = await entry.send();
    } catch (error) {
      held.delete(id);
      emit({ type: 'failed', id, error });
      entry.onFailed?.(error);
      return;
    }
    held.delete(id);
    emit({ type: 'sent', id });
    entry.onSent?.(result);
  }

  return {
    begin({ delayMs, send, onUndo, onSent, onFailed }) {
      counter += 1;
      const id = counter;
      const timer = setTimer(() => {
        void run(id);
      }, delayMs);
      held.set(id, { state: 'pending', timer, send, onUndo, onSent, onFailed });
      emit({ type: 'queued', id, delayMs });
      return id;
    },
    /** Cancels a held send. False when it is no longer waiting (already on its way or finished). */
    undo(id) {
      const entry = held.get(id);
      if (!entry || entry.state !== 'pending') return false;
      clearTimer(entry.timer);
      held.delete(id);
      emit({ type: 'undone', id });
      entry.onUndo?.();
      return true;
    },
    /** Sends every message that is still waiting, now. Resolves when they have all been answered. */
    flush() {
      return Promise.all([...held].filter(([, entry]) => entry.state === 'pending').map(([id]) => run(id))).then(() => undefined);
    },
    /** Messages waiting or being sent: leaving the page now could lose them. */
    activeCount: () => held.size,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

const undoSend = createUndoController();

/** Shows one toast per held message, with an Undo button, in the shared toast stack. */
function mountUndoToasts(controller, { document: doc = document } = {}) {
  const nodes = new Map();
  return controller.subscribe((event) => {
    if (event.type === 'queued') {
      const stack = doc.getElementById('toastStack') ?? doc.body;
      const node = doc.createElement('div');
      node.className = 'toast undo-toast';
      node.setAttribute('role', 'status');
      node.innerHTML = `<span class="undo-text">Message will be sent</span><button type="button" class="undo-button">Undo</button><span class="undo-bar" aria-hidden="true"></span>`;
      node.style.setProperty('--undo-ms', `${event.delayMs}ms`);
      node.querySelector('.undo-button')?.addEventListener('click', () => {
        controller.undo(event.id);
      });
      stack.appendChild(node);
      nodes.set(event.id, node);
    } else if (event.type === 'sending') {
      const node = nodes.get(event.id);
      if (!node) return;
      node.classList.add('is-sending');
      node.querySelector('.undo-text').textContent = 'Sending...';
      node.querySelector('.undo-button')?.remove();
    } else {
      nodes.get(event.id)?.remove();
      nodes.delete(event.id);
    }
  });
}

let runtimeStarted = false;

/** Attaches the toasts and the page-leaving safety net, once. */
function startRuntime() {
  if (runtimeStarted) return;
  runtimeStarted = true;
  mountUndoToasts(undoSend);
  window.addEventListener('beforeunload', (event) => {
    if (undoSend.activeCount() === 0) return;
    void undoSend.flush();
    // The prompt keeps the page, and so the request, alive if the person changes their mind about leaving.
    event.preventDefault();
    event.returnValue = '';
  });
  window.addEventListener('pagehide', () => {
    void undoSend.flush();
  });
  const touch = window.matchMedia('(pointer: coarse)');
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && touch.matches) void undoSend.flush();
  });
}

/**
 * Holds a send for `seconds`, with the toast and the safety net. `send` is the real SOGo call.
 * @returns {number} id
 */
export function holdSend({ seconds, send, onUndo, onSent, onFailed }) {
  startRuntime();
  return undoSend.begin({ delayMs: seconds * MS, send, onUndo, onSent, onFailed });
}

/** Text for the options selector's accessible description. */
export const undoHint = (seconds) => (seconds === 0 ? 'Messages are sent right away.' : `After you press Send you have ${seconds} seconds to undo.`);
