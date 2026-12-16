/**
 * Mail screen layout preferences. Everything here is DOM-free and unit tested:
 *  - split geometry: the size of the message list as a fraction of the workspace, for a list beside the preview
 *    ("width") and a list above it ("height"), with clamping, pixel/fraction conversion and keyboard steps;
 *  - display options: layout style, density, reading pane position, avatars, checkboxes and accent color, plus the text and
 *    accessibility options of core/text-prefs.js, each with a fixed set of allowed values (anything else falls back
 *    to the default);
 * Persistence is core/astral-settings.js (settings.AstralMail.layout in SOGo's user settings, with a small copy in
 * localStorage); core/layout-store.js wires these pure parts to it.
 */

import { FONT_CHOICES, MESSAGE_SIZE_CHOICES, MOTION_CHOICES, SPACING_CHOICES, TEXT_DEFAULTS, TEXT_SIZE_CHOICES } from './text-prefs.js';

/** Width of the divider between the list and the preview, in the direction of the split. */
export const DIVIDER_PX = 16;
export const KEY_STEP_PX = 16;

const MIN_FRACTION = 0.0001;
const MAX_FRACTION = 0.9999;

/** Geometry per split direction. `key` is the stored field, `back` and `forward` are the divider's arrow keys. */
export const SPLITS = {
  width: { key: 'listFraction', minList: 320, minPreview: 360, fallback: 0.54, back: 'ArrowLeft', forward: 'ArrowRight' },
  height: { key: 'listHeightFraction', minList: 240, minPreview: 240, fallback: 0.5, back: 'ArrowUp', forward: 'ArrowDown' },
};

export const LAYOUT_STYLE_CHOICES = [
  { id: 'modern', label: 'Modern', note: 'One toolbar, one line per message and a full height reading pane.' },
  { id: 'classic', label: 'Classic', note: 'A heading, then the list and the message in cards.' },
];
export const DENSITY_CHOICES = [
  { id: 'comfortable', label: 'Comfortable', note: 'The most room around each message.' },
  { id: 'cozy', label: 'Cozy', note: 'Tighter spacing.' },
  { id: 'compact', label: 'Compact', note: 'The most messages on screen. Avatars are hidden.' },
];
export const PANE_CHOICES = [
  { id: 'right', label: 'Right of the list', note: 'Read next to the list.' },
  { id: 'below', label: 'Below the list', note: 'Read under the list.' },
  { id: 'off', label: 'No reading pane', note: 'A message opens on its own page.' },
];
const CHECKBOX_CHOICES = [
  { id: 'hover', label: 'On hover' },
  { id: 'always', label: 'Always' },
];
export const ACCENT_CHOICES = [
  { id: 'blue', label: 'Blue' },
  { id: 'teal', label: 'Teal' },
  { id: 'green', label: 'Green' },
  { id: 'amber', label: 'Amber' },
  { id: 'rose', label: 'Rose' },
  { id: 'graphite', label: 'Graphite' },
];

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Accepts a number or numeric string strictly between 0 and 1; anything else is null. */
export function parseFraction(value) {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) && number > 0 && number < 1 ? number : null;
}

const oneOf = (choices) => {
  const ids = new Set(choices.map((choice) => choice.id));
  return (value) => (typeof value === 'string' && ids.has(value) ? value : null);
};
const parseBoolean = (value) => (typeof value === 'boolean' ? value : null);

/** The layout style. 'gmail' is what the Modern layout was called while it was new; a stored 'gmail' reads as 'modern' and is written back that way. */
const parseLayoutStyle = (value) => oneOf(LAYOUT_STYLE_CHOICES)(value === 'gmail' ? 'modern' : value);

/** One validator per stored field; each returns the clean value or null. */
const VALIDATORS = {
  listFraction: parseFraction,
  listHeightFraction: parseFraction,
  layoutStyle: parseLayoutStyle,
  density: oneOf(DENSITY_CHOICES),
  pane: oneOf(PANE_CHOICES),
  avatars: parseBoolean,
  checkboxes: oneOf(CHECKBOX_CHOICES),
  accent: oneOf(ACCENT_CHOICES),
  textSize: oneOf(TEXT_SIZE_CHOICES),
  messageSize: oneOf(MESSAGE_SIZE_CHOICES),
  messageFont: oneOf(FONT_CHOICES),
  lineSpacing: oneOf(SPACING_CHOICES),
  reduceMotion: oneOf(MOTION_CHOICES),
  highContrast: parseBoolean,
};

export const DEFAULT_LAYOUT = Object.freeze({
  listFraction: SPLITS.width.fallback,
  listHeightFraction: SPLITS.height.fallback,
  layoutStyle: 'modern',
  density: 'comfortable',
  pane: 'right',
  avatars: false,
  checkboxes: 'hover',
  accent: 'blue',
  ...TEXT_DEFAULTS,
});

/** The valid fields of `raw`, as a partial layout. Unknown fields and out of range values are dropped. */
export function sanitizeLayout(raw) {
  const clean = {};
  if (!isRecord(raw)) return clean;
  for (const [key, validate] of Object.entries(VALIDATORS)) {
    const value = validate(raw[key]);
    if (value !== null) clean[key] = value;
  }
  return clean;
}

/** A complete layout: the defaults, then each source in turn (later sources win), each reduced to its valid fields. */
export function normalizeLayout(...sources) {
  return Object.assign({ ...DEFAULT_LAYOUT }, ...sources.map(sanitizeLayout));
}

/**
 * The attributes the mail workspace carries, which the stylesheet keys on (the layout style, density, reading pane, avatars and checkboxes). Compact rows never show avatars,
 * whatever the avatar option says.
 */
export function workspaceAttributes(layout) {
  const { layoutStyle, density, pane, avatars, checkboxes } = normalizeLayout(layout);
  return { style: layoutStyle, density, pane, avatars: avatars && density !== 'compact' ? 'on' : 'off', checks: checkboxes };
}

// ---- Split geometry ----

/** Smallest and largest list size in pixels for a workspace this big. Never inverted, even in a tiny workspace. */
export function splitLimits(axis, total) {
  const { minList, minPreview } = SPLITS[axis];
  return { min: minList, max: Math.max(minList, total - DIVIDER_PX - minPreview) };
}

export function clampSplit(axis, px, total) {
  const { min, max } = splitLimits(axis, total);
  const value = Number.isFinite(px) ? px : min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** List size in pixels for a stored fraction. */
export function splitToPx(axis, fraction, total) {
  return clampSplit(axis, fraction * total, total);
}

/**
 * Fraction of the workspace for a list size, rounded to 4 decimals to keep the stored value short and always strictly
 * between 0 and 1 (a workspace smaller than the list's minimum would otherwise give 1 or more, which is not stored).
 */
export function pxToFraction(axis, px, total) {
  if (!(total > 0)) return SPLITS[axis].fallback;
  const fraction = Math.round((clampSplit(axis, px, total) / total) * 10_000) / 10_000;
  return Math.min(MAX_FRACTION, Math.max(MIN_FRACTION, fraction));
}

/**
 * New list size after a key on the divider, or null when the key does nothing.
 * The arrow keys of the axis move KEY_STEP_PX, Home and End jump to the limits.
 */
export function keyboardSplit(axis, current, key, total) {
  const { min, max } = splitLimits(axis, total);
  const { back, forward } = SPLITS[axis];
  if (key === back) return clampSplit(axis, current - KEY_STEP_PX, total);
  if (key === forward) return clampSplit(axis, current + KEY_STEP_PX, total);
  if (key === 'Home') return min;
  if (key === 'End') return max;
  return null;
}
