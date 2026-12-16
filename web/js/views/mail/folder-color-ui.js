/**
 * Folder colors in the interface: the stored map (settings.AstralMail.folderColors through core/astral-settings.js),
 * the sidebar dot, the picker, and the decoration of what the list draws (the folder chip of Starred rows and the
 * edge of the open folder's heading), done from outside because the list view is built elsewhere.
 */
import { getAstralSetting, onAstralSettingChange, setAstralSetting } from '../../core/astral-settings.js';
import { $, $$, html, on } from '../../core/dom.js';
import { parseHash } from '../../core/router.js';
import { openModal } from '../../core/ui.js';
import { FOLDER_COLORS_PATH, NO_COLOR, PALETTE, colorOf, dropFolderColors, folderKey, movedPath, moveFolderColors, normalizeColors, renamedPath, setFolderColor } from './folder-colors.js';
import { flattenTree } from './folders.js';
import { parseMailRoute } from './route.js';
import { trees } from './store.js';

const colors = () => normalizeColors(getAstralSetting(FOLDER_COLORS_PATH, {}));
const write = (next) => setAstralSetting(FOLDER_COLORS_PATH, next);

/** Palette id of a folder node, or ''. */
export const colorIdOf = (node) => colorOf(colors(), folderKey(node.accountId, node.path));

/** The small dot shown next to a folder in the sidebar. */
export function colorDot(node) {
  const id = colorIdOf(node);
  return id ? html`<span class="folder-dot" data-fc="${id}" title="${PALETTE.find((entry) => entry.id === id)?.label} folder" aria-hidden="true"></span>` : '';
}

/** Calls `listener` whenever a folder color changes. Returns an unsubscribe function. */
export function onFolderColorsChange(listener) {
  return onAstralSettingChange((segments) => {
    if (segments[0] === FOLDER_COLORS_PATH) listener();
  });
}

export function setColor(node, colorId) {
  const current = colors();
  const next = setFolderColor(current, folderKey(node.accountId, node.path), colorId);
  if (next !== current) write(next);
}

/** Keeps colors with a folder the app renamed. */
export function colorFollowsRename(node, newName) {
  const current = colors();
  const next = moveFolderColors(current, folderKey(node.accountId, node.path), folderKey(node.accountId, renamedPath(node.path, newName)));
  if (next !== current) write(next);
}

/** Keeps colors with a folder the app moved below `parentPath` (the path the server returned wins when given). */
export function colorFollowsMove(node, parentPath, newPath) {
  const current = colors();
  const next = moveFolderColors(current, folderKey(node.accountId, node.path), folderKey(node.accountId, newPath || movedPath(node.path, parentPath)));
  if (next !== current) write(next);
}

export function colorFollowsDelete(node) {
  const current = colors();
  const next = dropFolderColors(current, folderKey(node.accountId, node.path));
  if (next !== current) write(next);
}

/** Radio group of swatches; `selected` is a palette id or ''. */
export function swatchGroup(selected, label = 'Folder color') {
  return html`<div class="swatches" role="radiogroup" aria-label="${label}">
    <button type="button" class="swatch none" role="radio" data-color="${NO_COLOR}" aria-checked="${selected === ''}" aria-label="No color" title="No color" tabindex="${selected === '' ? 0 : -1}"><span data-icon="x" class="xs"></span></button>
    ${PALETTE.map((color) => html`<button type="button" class="swatch" role="radio" data-fc="${color.id}" data-color="${color.id}" aria-checked="${selected === color.id}" aria-label="${color.label}" title="${color.label}" tabindex="${selected === color.id ? 0 : -1}"></button>`)}
  </div>`;
}

/** Arrow-key movement inside a swatch group (roving focus), as for any radio group. */
export function swatchKeys(event, group) {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
  if (step === undefined) return;
  const buttons = $$('.swatch', group);
  const index = buttons.indexOf(document.activeElement);
  if (index < 0) return;
  event.preventDefault();
  const next = buttons[(index + step + buttons.length) % buttons.length];
  for (const button of buttons) button.tabIndex = button === next ? 0 : -1;
  next.focus();
}

/** Dialog with the palette; choosing a swatch applies it and closes the dialog. */
export function openColorPicker(node, label) {
  const dialog = openModal({ title: `Color for ${label}`, body: html`<p class="modal-message">The color shows next to the folder in the sidebar. It is kept in your mail settings and is only used by this app.</p>${swatchGroup(colorIdOf(node))}`, actions: [{ label: 'Cancel' }] });
  on(dialog.form, 'click', '[data-color]', (event, button) => {
    setColor(node, button.dataset.color);
    dialog.close();
  });
  dialog.form.addEventListener('keydown', (event) => {
    const group = event.target instanceof Element ? event.target.closest('.swatches') : null;
    if (group) swatchKeys(event, group);
  });
}

/**
 * Colors the folder chips of Starred rows and the open folder's heading. The list draws these elements, so this
 * watches `root` (the view container) and sets data-fc on them. Returns a cleanup function.
 */
export function watchFolderColors(root) {
  let frame = 0;
  const run = () => {
    frame = 0;
    const route = parseHash();
    const known = new Map();
    for (const roots of trees().values()) for (const node of flattenTree(roots, true)) known.set(node.id, node);
    const target = route.area === 'mail' ? parseMailRoute(route.path, (accountId, path) => [...known.values()].some((node) => node.accountId === accountId && node.path === path)) : { kind: 'none' };
    const heading = $('.page-heading', root);
    if (heading) {
      const own = target.kind === 'folder' ? colorOf(colors(), folderKey(target.accountId, target.path)) : '';
      if (own) heading.dataset.fc = own;
      else delete heading.dataset.fc;
    }
    if (target.kind !== 'starred') return;
    // A Starred row's key is "<folder id>:<uid>" (list.js keyOf); its first chip is the folder name.
    for (const row of $$('.mail-row[data-key]', root)) {
      const chip = $('.mail-row-bottom > .mail-tag:first-child:not([style])', row);
      if (!chip) continue;
      const node = known.get(row.dataset.key.slice(0, row.dataset.key.lastIndexOf(':')));
      const id = node ? colorIdOf(node) : '';
      if (id) chip.dataset.fc = id;
      else delete chip.dataset.fc;
    }
  };
  const schedule = () => {
    if (frame === 0) frame = window.requestAnimationFrame(run);
  };
  const observer = new MutationObserver(schedule);
  observer.observe(root, { childList: true, subtree: true });
  window.addEventListener('hashchange', schedule);
  const off = onFolderColorsChange(schedule);
  schedule();
  return () => {
    observer.disconnect();
    window.removeEventListener('hashchange', schedule);
    off();
    if (frame !== 0) window.cancelAnimationFrame(frame);
  };
}

