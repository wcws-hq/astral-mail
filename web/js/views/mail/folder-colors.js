/**
 * Folder colors. SOGo has no folder colors, so this app keeps them in settings.AstralMail.folderColors as a map
 * from folder key to a palette id. The key is the IMAP path ("INBOX/Receipts"); folders of an extra mail account are
 * prefixed with "@<account id>/" because their paths can repeat the primary account's. Pure and DOM-free: the actual
 * colors live in folders.css (data-fc="<id>") so dark and light themes can tune them.
 */

export const FOLDER_COLORS_PATH = 'folderColors';
export const NO_COLOR = 'none';
/** Ten muted hues that stay readable on both themes. The order is the order shown in the picker. */
export const PALETTE = [
  { id: 'red', label: 'Red' },
  { id: 'orange', label: 'Orange' },
  { id: 'amber', label: 'Amber' },
  { id: 'green', label: 'Green' },
  { id: 'teal', label: 'Teal' },
  { id: 'blue', label: 'Blue' },
  { id: 'indigo', label: 'Indigo' },
  { id: 'violet', label: 'Violet' },
  { id: 'pink', label: 'Pink' },
  { id: 'slate', label: 'Slate' },
];
const IDS = new Set(PALETTE.map((color) => color.id));
const MAX_ENTRIES = 1000;
const PRIMARY_ACCOUNT = '0';

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

export const isPaletteId = (value) => typeof value === 'string' && IDS.has(value);

/** Storage key for a folder: slashes at the ends and doubled slashes are removed, extra accounts get "@id/". */
export function folderKey(accountId, path) {
  const clean = String(path).split('/').filter(Boolean).join('/');
  if (clean === '') return '';
  return String(accountId) === PRIMARY_ACCOUNT ? clean : `@${accountId}/${clean}`;
}

/** A clean copy of a stored map: only non-empty keys with a known palette id, at most MAX_ENTRIES. */
export function normalizeColors(raw) {
  if (!isRecord(raw)) return {};
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    if (Object.keys(out).length >= MAX_ENTRIES) break;
    if (key !== '' && key === key.split('/').filter(Boolean).join('/') && isPaletteId(value)) out[key] = value;
  }
  return out;
}

/** The palette id of a folder, or '' when it has none. */
export function colorOf(colors, key) {
  const value = colors[key];
  return isPaletteId(value) ? value : '';
}

/** Map with `key` set to `colorId`; NO_COLOR removes it. An unknown id or key returns the map unchanged. */
export function setFolderColor(colors, key, colorId) {
  if (key === '') return colors;
  if (colorId === NO_COLOR) return dropFolderColors(colors, key, false);
  if (!isPaletteId(colorId) || colors[key] === colorId) return colors;
  return { ...colors, [key]: colorId };
}

const isInside = (candidate, key) => candidate === key || candidate.startsWith(`${key}/`);

/** Removes the color of a folder, and of its subfolders unless `withChildren` is false. */
export function dropFolderColors(colors, key, withChildren = true) {
  const doomed = Object.keys(colors).filter((candidate) => (withChildren ? isInside(candidate, key) : candidate === key));
  if (doomed.length === 0) return colors;
  const out = { ...colors };
  for (const candidate of doomed) delete out[candidate];
  return out;
}

/** Moves the color of a folder and of its subfolders to a new key (after a rename or move). Existing colors at the target are replaced. */
export function moveFolderColors(colors, fromKey, toKey) {
  if (fromKey === '' || toKey === '' || fromKey === toKey) return colors;
  const moving = Object.keys(colors).filter((candidate) => isInside(candidate, fromKey));
  if (moving.length === 0) return colors;
  const out = { ...colors };
  for (const candidate of moving) delete out[candidate];
  for (const candidate of moving) out[`${toKey}${candidate.slice(fromKey.length)}`] = colors[candidate];
  return out;
}

/** Path of a folder after renaming it to `name`. */
export function renamedPath(path, name) {
  return [...String(path).split('/').filter(Boolean).slice(0, -1), name].join('/');
}

/** Path of a folder after moving it below `parentPath`. */
export function movedPath(path, parentPath) {
  const name = String(path).split('/').filter(Boolean).at(-1) ?? '';
  return [...String(parentPath).split('/').filter(Boolean), name].join('/');
}
