/**
 * Label changes that cross views: creating a label (saved through the same path as Settings, Labels), the "Color rows
 * by label" choice, and the request from the sidebar to show only one label in the list.
 */
import { getAstralSetting, onAstralSettingChange, setAstralSetting } from '../../core/astral-settings.js';
import { loadPreferences, savePreferences } from '../../core/prefs.js';
import { addLabelTo } from '../settings/model/labels.js';
import { buildSavePayload, describeSaveError } from '../settings/model/save.js';

export const LABELS_CHANGED = 'mail:labels-changed';
const FILTER_EVENT = 'mail:label-filter';
const COLOR_ROWS_PATH = 'labels.colorRows';

/**
 * Adds a label and saves it. The save starts from the preferences as they are on the server right now and changes only
 * SOGoMailLabelsColors, because SOGo replaces the whole preferences on save.
 * @param {{name: string, color?: string}} entry
 * @returns {Promise<{id: string, name: string, color: string}>} the label as stored
 */
export async function createLabel({ name, color }) {
  const latest = await loadPreferences(true);
  let created = null;
  const payload = buildSavePayload(latest, (defaults) => {
    created = addLabelTo(defaults, { name, color });
  });
  try {
    await savePreferences(payload);
  } catch (error) {
    throw new Error(describeSaveError(error), { cause: error });
  }
  window.dispatchEvent(new CustomEvent(LABELS_CHANGED));
  return { id: created.key, name: created.name, color: created.color };
}

/** Whether list rows get a colored edge for their first label. Off until the person turns it on. */
export const colorRowsEnabled = () => getAstralSetting(COLOR_ROWS_PATH, false) === true;
export const setColorRows = (on) => setAstralSetting(COLOR_ROWS_PATH, Boolean(on));

/** Calls `listener` when the choice changes. Returns an unsubscribe function. */
export function onColorRowsChange(listener) {
  return onAstralSettingChange((segments) => {
    if (segments[0] === 'labels') listener();
  });
}

let pendingFilter = null;

/**
 * Asks the mail list to show only the messages with this label.
 * @returns {boolean} true when a list that is open took the request; otherwise it waits for the next list that opens
 */
export function requestLabelFilter(labelId) {
  pendingFilter = labelId;
  window.dispatchEvent(new CustomEvent(FILTER_EVENT));
  return pendingFilter === null;
}

/** The label a list should filter by when it opens, once. */
export function takeLabelFilter() {
  const id = pendingFilter;
  pendingFilter = null;
  return id;
}

/** Calls `listener` when a filter by label was requested while the list is open. Returns an unsubscribe function. */
export function onLabelFilterRequest(listener) {
  const handler = () => {
    const id = takeLabelFilter();
    if (id !== null) listener(id);
  };
  window.addEventListener(FILTER_EVENT, handler);
  return () => window.removeEventListener(FILTER_EVENT, handler);
}
