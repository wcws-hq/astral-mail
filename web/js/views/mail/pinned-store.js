/**
 * Pinned messages in the interface: reads and writes settings.AstralMail.pinned through core/astral-settings.js
 * (the model and the reasons for keeping pins there are in pinned.js), and the two section preferences: where the
 * section shows and whether it is collapsed.
 */
import { getAstralSetting, onAstralSettingChange, setAstralSetting } from '../../core/astral-settings.js';
import { toast } from '../../core/ui.js';
import { MAX_PINS, PINNED_PATH, SECTION_PATH, addPin, isPinned, normalizePins, normalizeShow, pinFor, reconcilePins, removePin, removePins } from './pinned.js';

const SHOW_PATH = `${SECTION_PATH}.show`;
const COLLAPSED_PATH = `${SECTION_PATH}.collapsed`;

/** The stored pins, newest first, with anything invalid left out. */
export const readPins = () => normalizePins(getAstralSetting(PINNED_PATH, []));

const writePins = (pins) => setAstralSetting(PINNED_PATH, pins);

/** Whether the message in `folder` ({accountId, path}) is pinned. */
export const isPinnedMessage = (folder, uid) => isPinned(readPins(), folder.accountId, folder.path, uid);

/**
 * Pins the message, or unpins it when it is pinned.
 * @param {{accountId: string, path: string}} folder
 * @param {number} uid
 * @param {object} [message] its list header, for the snapshot
 * @returns {'pinned' | 'unpinned' | 'full' | 'invalid'}
 */
export function togglePin(folder, uid, message) {
  const pins = readPins();
  if (isPinned(pins, folder.accountId, folder.path, uid)) {
    writePins(removePin(pins, folder.accountId, folder.path, uid));
    return 'unpinned';
  }
  const { pins: next, status } = addPin(pins, pinFor(folder, uid, message));
  if (status !== 'added') return status === 'full' ? 'full' : 'invalid';
  writePins(next);
  return 'pinned';
}

/** Tells the person when a pin was refused because the list is full. Pass the result of togglePin(). */
export function announcePin(result) {
  if (result === 'full') toast(`You can pin up to ${MAX_PINS} messages. Unpin one to make room.`, 'error');
}

/** Drops the pins of messages that left their folder (moved, deleted, marked as spam). `items` are {folder, uid}. */
export function forgetPinned(items) {
  const pins = readPins();
  const next = removePins(pins, items.map((item) => ({ accountId: item.folder.accountId, path: item.folder.path, uid: item.uid })));
  if (next !== pins) writePins(next);
}

/** Applies what a folder check found (see reconcilePins) and saves when it changed anything. */
export function reconcileStored(scope, seen) {
  const pins = readPins();
  const next = reconcilePins(pins, scope, seen);
  if (next !== pins) writePins(next);
}

export const pinnedShow = () => normalizeShow(getAstralSetting(SHOW_PATH, undefined));
export const setPinnedShow = (show) => setAstralSetting(SHOW_PATH, normalizeShow(show));

export const pinnedCollapsed = () => getAstralSetting(COLLAPSED_PATH, false) === true;
export const setPinnedCollapsed = (collapsed) => setAstralSetting(COLLAPSED_PATH, collapsed === true);

/** Calls `listener` after the pins or the section preferences change. Returns an unsubscribe function. */
export function onPinnedChange(listener) {
  return onAstralSettingChange((segments) => {
    if (segments[0] === PINNED_PATH || segments[0] === SECTION_PATH) listener();
  });
}
