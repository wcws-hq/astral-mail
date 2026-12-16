/**
 * Keyboard shortcuts. This file is DOM-free: the binding table, the key sequence state machine ("g" then
 * "i"), the "is the person typing" test and the help content. productivity.js wires it to the page.
 */

export const SEQUENCE_TIMEOUT_MS = 1200;
const STORAGE_KEY = 'astral-shortcuts';
/** Input types that take no typed text, so a shortcut key pressed on them is not typing. */
const NON_TEXT_INPUTS = new Set(['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image']);
const TYPING_ROLES = new Set(['textbox', 'searchbox', 'combobox']);

const GROUPS = ['Navigate', 'Act on a message', 'Go to', 'General'];

/**
 * `keys` is the key sequence as typed (a capital letter means Shift is held). `also` lists extra keys that do the same
 * thing but are handled elsewhere (the message list itself reacts to Enter and Delete), shown in the help only.
 * A binding with no `action` is shown in the help but handled elsewhere.
 */
export const BINDINGS = [
  { keys: ['j'], action: 'next', group: 'Navigate', label: 'Next message' },
  { keys: ['k'], action: 'previous', group: 'Navigate', label: 'Previous message' },
  { keys: ['o'], also: [['Enter']], action: 'open', group: 'Navigate', label: 'Open message' },
  { keys: ['u'], action: 'back', group: 'Navigate', label: 'Back to the list' },
  { keys: ['x'], action: 'select', group: 'Navigate', label: 'Select message' },
  { keys: ['Escape'], action: 'clear', group: 'Navigate', label: 'Clear selection' },
  { keys: ['/'], action: 'search', group: 'Navigate', label: 'Search mail' },
  { keys: ['c'], action: 'compose', group: 'Act on a message', label: 'Write a new message' },
  { keys: ['r'], action: 'reply', group: 'Act on a message', label: 'Reply' },
  { keys: ['a'], action: 'replyall', group: 'Act on a message', label: 'Reply all' },
  { keys: ['f'], action: 'forward', group: 'Act on a message', label: 'Forward' },
  { keys: ['e'], action: 'archive', group: 'Act on a message', label: 'Archive' },
  { keys: ['#'], also: [['Delete']], action: 'delete', group: 'Act on a message', label: 'Delete' },
  { keys: ['s'], action: 'star', group: 'Act on a message', label: 'Star or unstar' },
  { keys: ['I'], action: 'read', group: 'Act on a message', label: 'Mark as read' },
  { keys: ['U'], action: 'unread', group: 'Act on a message', label: 'Mark as unread' },
  { keys: ['g', 'i'], action: 'go-inbox', group: 'Go to', label: 'Inbox' },
  { keys: ['g', 's'], action: 'go-starred', group: 'Go to', label: 'Starred' },
  { keys: ['g', 'd'], action: 'go-drafts', group: 'Go to', label: 'Drafts' },
  { keys: ['g', 't'], action: 'go-trash', group: 'Go to', label: 'Trash' },
  { keys: ['?'], action: 'help', group: 'General', label: 'Show keyboard shortcuts' },
  { keys: ['Mod', 'k'], group: 'General', label: 'Open quick actions' },
];

/** Actions that stay available when single-key shortcuts are switched off. */
const ALWAYS_ON = new Set(['help']);

export const isAlwaysOn = (action) => ALWAYS_ON.has(action);

/**
 * The key a keydown event stands for, or null when it is not a shortcut candidate: held Ctrl, Cmd or Alt (those belong
 * to the browser and the palette), text composition, and named keys other than Escape.
 * @param {{key: string, ctrlKey?: boolean, metaKey?: boolean, altKey?: boolean, isComposing?: boolean}} event
 */
export function eventKey(event) {
  if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return null;
  const key = String(event.key ?? '');
  if (key === 'Escape') return key;
  return key.length === 1 && key !== ' ' ? key : null;
}

/**
 * True when keystrokes on this element are text for the person to type, so shortcut keys must be left alone.
 * Takes anything shaped like an element so it can be tested without a DOM.
 * @param {{tagName?: string, type?: string, isContentEditable?: boolean, getAttribute?: (name: string) => string | null} | null | undefined} element
 */
export function isTypingTarget(element) {
  if (!element) return false;
  const tag = String(element.tagName ?? '').toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') return !NON_TEXT_INPUTS.has(String(element.type ?? 'text').toLowerCase());
  if (element.isContentEditable === true) return true;
  const editable = element.getAttribute?.('contenteditable');
  if (editable !== null && editable !== undefined && editable !== 'false') return true;
  return TYPING_ROLES.has(String(element.getAttribute?.('role') ?? ''));
}

/**
 * Key sequence matcher. feed() answers {status: 'match', action}, {status: 'pending'} (a first key is waiting for its
 * second) or {status: 'none'}. A pending key expires after `timeoutMs`. A second key that completes nothing is swallowed,
 * so a stray "g" never turns the next key into an action.
 */
export function createSequenceMatcher(bindings = BINDINGS, timeoutMs = SEQUENCE_TIMEOUT_MS) {
  const table = new Map();
  const prefixes = new Set();
  for (const binding of bindings) {
    if (!binding.action || binding.keys.includes('Mod')) continue;
    table.set(binding.keys.join(' '), binding.action);
    if (binding.keys.length > 1) prefixes.add(binding.keys.slice(0, -1).join(' '));
  }
  let pending = '';
  let startedAt = 0;

  return {
    feed(key, now) {
      if (pending !== '' && now - startedAt > timeoutMs) pending = '';
      if (pending !== '') {
        const action = table.get(`${pending} ${key}`);
        pending = '';
        if (action) return { status: 'match', action };
        if (!prefixes.has(key)) return { status: 'none' };
      }
      if (prefixes.has(key)) {
        pending = key;
        startedAt = now;
        return { status: 'pending' };
      }
      const action = table.get(key);
      return action ? { status: 'match', action } : { status: 'none' };
    },
    reset() {
      pending = '';
    },
    isPending: () => pending !== '',
  };
}

const KEY_NAMES = { Mod: 'Ctrl or Cmd', Escape: 'Esc' };

function keyLabel(key, chord) {
  if (KEY_NAMES[key]) return KEY_NAMES[key];
  if (chord) return key.toUpperCase();
  return /^[A-Z]$/.test(key) ? `Shift ${key}` : key;
}

/**
 * Help content: groups of rows, each row {label, combos} where combos are alternatives and each combo is a list of
 * key names: ['g', 'i'] is typed one after another, ['Ctrl or Cmd', 'K'] is held together (`together`).
 * @returns {{title: string, rows: {label: string, combos: string[][], together: boolean}[]}[]}
 */
export function helpGroups(bindings = BINDINGS) {
  return GROUPS.map((title) => ({
    title,
    rows: bindings
      .filter((binding) => binding.group === title)
      .map((binding) => ({
        label: binding.label,
        together: binding.keys.includes('Mod'),
        combos: [binding.keys, ...(binding.also ?? [])].map((combo) => combo.map((key) => keyLabel(key, combo.includes('Mod')))),
      })),
  })).filter((group) => group.rows.length > 0);
}

/** True unless the person switched single-key shortcuts off in this browser. */
export function readShortcutsEnabled(storage = globalThis.localStorage) {
  try {
    return storage?.getItem(STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function writeShortcutsEnabled(enabled, storage = globalThis.localStorage) {
  try {
    if (enabled) storage?.removeItem(STORAGE_KEY);
    else storage?.setItem(STORAGE_KEY, 'off');
  } catch {
    // storage unavailable (private mode): the choice still applies until the page reloads
  }
}
