/**
 * Pinned messages: the pure model. A pin keeps one message at the top of the Inbox list.
 *
 * Where the pin lives. SOGo has one per-message mark that every mail client sees, the \Flagged flag, and that is the
 * Starred mark: pinning with it would make Pinned and Starred the same thing. The other server-side marks are
 * keywords ($label1 to $label5 are the user's own labels). A hidden keyword would work through the same
 * addOrRemoveLabel call, but it is a mark the user never chose, it is limited by the mail server's keyword slots per
 * mailbox, and it can only be listed one folder at a time. So a pin is this app's own record, kept in
 * settings.AstralMail.pinned (see core/astral-settings.js), which follows the user to every device but is not seen
 * by other mail clients.
 *
 * Each entry is {accountId, path, uid, subject, from, time}: the folder, the message's UID in it, a snapshot of the
 * subject and sender, and when it was pinned (epoch milliseconds). SOGo does not expose the folder's UIDVALIDITY, so
 * the subject snapshot is the guard against a UID that now belongs to another message: a pin whose message is gone,
 * moved or no longer has that subject is dropped (reconcilePins). The list keeps newest pin first and holds at most
 * MAX_PINS entries. DOM-free and unit tested.
 */

export const PINNED_PATH = 'pinned';
export const SECTION_PATH = 'pinnedSection';
export const MAX_PINS = 50;
/** Where the Pinned section shows: the inbox only (default), every folder (each folder lists its own pins), or nowhere. */
export const SHOW_CHOICES = [
  { id: 'inbox', label: 'In the inbox' },
  { id: 'all', label: 'In every folder' },
  { id: 'off', label: 'Hidden' },
];
export const DEFAULT_SHOW = 'inbox';

const MAX_PATH = 512;
const MAX_TEXT = 200;
const MAX_UID = 4_294_967_295;
const ACCOUNT_ID = /^\d{1,3}$/;
const DELETE_CODE = 0x7f;
const SPACE_CODE = 0x20;

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

function hasControlCharacters(text) {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < SPACE_CODE || code === DELETE_CODE) return true;
  }
  return false;
}

const squash = (value, max) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** True for a show setting this module knows. */
const isShowChoice = (value) => SHOW_CHOICES.some((choice) => choice.id === value);

/** The stored show setting, or the default when it is missing or unknown. */
export const normalizeShow = (value) => (isShowChoice(value) ? value : DEFAULT_SHOW);

/** Identity of a pinned message, the same for a stored entry and for a (folder, uid) pair. */
export const pinKey = (accountId, path, uid) => `${accountId}/${path}#${uid}`;

/** A clean copy of one stored entry, or null when it is not a usable pin. */
export function normalizePin(raw) {
  if (!isRecord(raw)) return null;
  const accountId = typeof raw.accountId === 'string' || typeof raw.accountId === 'number' ? String(raw.accountId) : '';
  const path = typeof raw.path === 'string' ? raw.path : '';
  const { uid, time } = raw;
  if (!ACCOUNT_ID.test(accountId)) return null;
  if (path === '' || path.length > MAX_PATH || hasControlCharacters(path)) return null;
  if (!Number.isInteger(uid) || uid < 1 || uid > MAX_UID) return null;
  return {
    accountId,
    path,
    uid,
    subject: squash(raw.subject, MAX_TEXT),
    from: squash(raw.from, MAX_TEXT),
    time: Number.isFinite(time) && time > 0 ? Math.floor(time) : 0,
  };
}

/** A clean list from stored data: valid entries only, first occurrence of a message wins, at most MAX_PINS. */
export function normalizePins(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const pins = [];
  for (const candidate of raw) {
    const pin = normalizePin(candidate);
    if (!pin) continue;
    const key = pinKey(pin.accountId, pin.path, pin.uid);
    if (seen.has(key)) continue;
    seen.add(key);
    pins.push(pin);
    if (pins.length === MAX_PINS) break;
  }
  return pins;
}

const keyOfPin = (pin) => pinKey(pin.accountId, pin.path, pin.uid);

/** Whether the message is pinned. */
export const isPinned = (pins, accountId, path, uid) => pins.some((pin) => keyOfPin(pin) === pinKey(accountId, path, uid));

/**
 * Pins a message at the front of the list.
 * @returns {{pins: object[], status: 'added' | 'exists' | 'full' | 'invalid'}} `pins` is the same array unless added
 */
export function addPin(pins, raw) {
  const pin = normalizePin(raw);
  if (!pin) return { pins, status: 'invalid' };
  if (pins.some((entry) => keyOfPin(entry) === keyOfPin(pin))) return { pins, status: 'exists' };
  if (pins.length >= MAX_PINS) return { pins, status: 'full' };
  return { pins: [pin, ...pins], status: 'added' };
}

/** The list without one message. The same array when it was not pinned. */
export function removePin(pins, accountId, path, uid) {
  const key = pinKey(accountId, path, uid);
  return pins.some((pin) => keyOfPin(pin) === key) ? pins.filter((pin) => keyOfPin(pin) !== key) : pins;
}

/** The list without these messages ({accountId, path, uid} each), for messages moved, deleted or marked as spam. */
export function removePins(pins, refs) {
  const doomed = new Set(refs.map((ref) => pinKey(ref.accountId, ref.path, ref.uid)));
  return pins.some((pin) => doomed.has(keyOfPin(pin))) ? pins.filter((pin) => !doomed.has(keyOfPin(pin))) : pins;
}

/**
 * The pins a folder's list shows. The inbox of an account shows all of that account's pins (a priority strip, so a
 * message pinned in Archive stays in reach); with "every folder" any other folder shows the pins made in it.
 * @param {{accountId: string, path: string, type: string}} folder
 * @param {string} show a show setting
 */
export function pinsForFolder(pins, folder, show) {
  if (show === 'off') return [];
  const own = pins.filter((pin) => pin.accountId === folder.accountId);
  if (folder.type === 'inbox') return own;
  return show === 'all' ? own.filter((pin) => pin.path === folder.path) : [];
}

/** Pins grouped by folder, in list order: [{accountId, path, pins}]. */
export function groupByFolder(pins) {
  const groups = new Map();
  for (const pin of pins) {
    const key = `${pin.accountId}/${pin.path}`;
    const group = groups.get(key) ?? { accountId: pin.accountId, path: pin.path, pins: [] };
    group.pins.push(pin);
    groups.set(key, group);
  }
  return [...groups.values()];
}

const fold = (text) => text.replace(/\s+/g, ' ').trim().toLowerCase();

/** Two subjects name the same message unless both are known and differ. */
const sameSubject = (stored, found) => stored === '' || found === '' || fold(stored) === fold(found);

/**
 * Checks pins against what the server says. `seen` maps a UID of the folder to {subject, from} when the message was
 * found, or to null when it is known to be gone; a UID that is not in the map was not checked and is kept as it is.
 * A gone message, or one whose subject no longer matches the snapshot (its UID was reused), drops the pin; a found
 * one gets a fresh snapshot. Returns the same array when nothing changed.
 * @param {object[]} pins
 * @param {{accountId: string, path: string}} scope the folder that was checked
 * @param {Map<number, {subject: string, from: string} | null>} seen
 */
export function reconcilePins(pins, scope, seen) {
  let changed = false;
  const next = [];
  for (const pin of pins) {
    if (pin.accountId !== scope.accountId || pin.path !== scope.path || !seen.has(pin.uid)) {
      next.push(pin);
      continue;
    }
    const found = seen.get(pin.uid);
    if (!found || !sameSubject(pin.subject, found.subject)) {
      changed = true;
      continue;
    }
    const subject = squash(found.subject, MAX_TEXT) || pin.subject;
    const from = squash(found.from, MAX_TEXT) || pin.from;
    if (subject !== pin.subject || from !== pin.from) {
      changed = true;
      next.push({ ...pin, subject, from });
    } else {
      next.push(pin);
    }
  }
  return changed ? next : pins;
}

/**
 * The entry for pinning a message.
 * @param {{accountId: string, path: string}} folder
 * @param {number} uid
 * @param {{subject?: string, from?: Array<{name?: string, email?: string}>}} [message] list header of the message, when known
 * @param {number} [now] epoch milliseconds
 */
export function pinFor(folder, uid, message, now = Date.now()) {
  const sender = message?.from?.[0];
  return { accountId: folder.accountId, path: folder.path, uid, subject: message?.subject ?? '', from: sender?.name || sender?.email || '', time: now };
}
