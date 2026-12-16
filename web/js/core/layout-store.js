/**
 * The shared display preferences: the mail layout (list size, density, reading pane, avatars, checkboxes), the accent
 * color and the text and accessibility options (text size, message text, motion, contrast). One source of truth for
 * the mail list, its splitter, the View popover, the message view and the Display settings card. Values are stored per
 * field under settings.AstralMail.layout through core/astral-settings.js, which keeps the small display copy in
 * localStorage and the debounced, non-clobbering save; this module validates them (layout-prefs.js) and tells subscribers what changed.
 */
import { flushAstralSettings, getAstralSetting, onAstralSettingsSaved, setAstralSetting } from './astral-settings.js';
import { DEFAULT_LAYOUT, normalizeLayout, sanitizeLayout } from './layout-prefs.js';
import { TEXT_DEFAULTS, appearanceAttributes, messageTypography, textScale } from './text-prefs.js';
import { setUiZoom } from './ui-scale.js';

let layout = null;
const listeners = new Set();

/**
 * Puts the look-and-feel options on <html>: the accent, motion and contrast as data attributes, the app text size
 * as a page zoom (core/ui-scale.js) and the message typography as variables the mail stylesheet reads.
 */
function paint(next) {
  const root = document.documentElement;
  root.dataset.accent = next.accent;
  const { motion, contrast } = appearanceAttributes(next);
  root.dataset.motion = motion;
  if (contrast === null) delete root.dataset.contrast;
  else root.dataset.contrast = contrast;
  const type = messageTypography(next);
  root.style.setProperty('--msg-font', type.family);
  root.style.setProperty('--msg-size', `${type.px}px`);
  root.style.setProperty('--msg-scale', String(type.scale));
  root.style.setProperty('--msg-leading', String(type.lineHeight));
  root.style.setProperty('--msg-tracking', type.tracking);
  setUiZoom(textScale(next.textSize));
}

/**
 * Applies the look (accent, text size, motion, contrast, message text). Call it at startup, next to applyTheme(),
 * before anything is drawn: the settings are not loaded yet, so it reads the display copy in localStorage of what this browser
 * last used. Call it again once the settings are loaded, for a browser that has no copy yet.
 */
export function applyStoredLayout() {
  paint(normalizeLayout(getAstralSetting('layout', {})));
}

/** The current layout, complete and valid. Needs the preferences to be loaded (the mail and settings areas are). */
export function currentLayout() {
  if (layout === null) {
    const stored = getAstralSetting('layout', {});
    layout = normalizeLayout(stored);
    // A style stored under an older name is saved again under the current one.
    if (typeof stored?.layoutStyle === 'string' && stored.layoutStyle !== layout.layoutStyle) setAstralSetting('layout.layoutStyle', layout.layoutStyle);
    paint(layout);
  }
  return layout;
}

/**
 * Changes some layout fields. Invalid values are ignored; unchanged fields cost nothing. Applies at once and saves
 * shortly after. Subscribers get (next, previous) when anything changed.
 */
export function setLayout(patch) {
  const previous = currentLayout();
  const changed = Object.entries(sanitizeLayout(patch)).filter(([key, value]) => previous[key] !== value);
  if (changed.length === 0) return;
  layout = { ...previous, ...Object.fromEntries(changed) };
  for (const [key, value] of changed) setAstralSetting(`layout.${key}`, value);
  paint(layout);
  for (const listener of listeners) listener(layout, previous);
}

/** Puts every display and text choice and both list sizes back to the defaults. */
export function resetLayout() {
  setLayout(DEFAULT_LAYOUT);
}

/** Puts the text and accessibility choices back to the defaults and leaves the rest of the layout alone. */
export function resetText() {
  setLayout(TEXT_DEFAULTS);
}

/** Calls `listener(next, previous)` after every change. Returns an unsubscribe function. */
export function subscribeLayout(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Calls `listener()` after a layout save reached SOGo. Returns an unsubscribe function. */
export const onLayoutSaved = onAstralSettingsSaved;

/** Saves anything still waiting (called when a screen that changed the layout goes away). */
export const flushLayout = flushAstralSettings;
