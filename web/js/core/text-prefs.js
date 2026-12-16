/**
 * Text and accessibility preferences. Everything here is DOM-free and unit tested:
 *  - the choices and their numbers: app text size (a page zoom), message text size, message font, line spacing,
 *    reduce motion and higher contrast, each with a fixed set of allowed values (anything else falls back to the
 *    default, see core/layout-prefs.js);
 *  - what a choice means for the page: the typography of message bodies and the composer, and the data attributes
 *    the stylesheet keys on;
 *  - width media queries rewritten for a page zoom. CSS `zoom` shrinks the layout viewport, but media queries still
 *    look at the real window, so a breakpoint written for 850 px has to fire at 850 * zoom px to mean the same thing.
 * core/layout-store.js applies the result to the page; core/ui-scale.js does the DOM work for the zoom.
 */

export const TEXT_SIZE_CHOICES = [
  { id: 'small', label: 'Small', note: '90%', scale: 0.9 },
  { id: 'default', label: 'Default', note: '100%', scale: 1 },
  { id: 'large', label: 'Large', note: '115%', scale: 1.15 },
  { id: 'xlarge', label: 'Extra large', note: '130%', scale: 1.3 },
];

/** Message text size in pixels, at the default app text size. 14px is what messages always used. */
export const MESSAGE_SIZE_CHOICES = [
  { id: 'small', label: 'Small', px: 13 },
  { id: 'default', label: 'Default', px: 14 },
  { id: 'large', label: 'Large', px: 16 },
];

const SANS = "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";

/**
 * Message fonts. `inter` is the app's own self-hosted face; the others are stacks of fonts already on the device, so
 * nothing is downloaded. `readable` adds letter and word spacing and a taller line (see messageTypography).
 */
export const FONT_CHOICES = [
  { id: 'inter', label: 'Inter', note: 'The font of the app.', family: `'Inter', ${SANS}`, tracking: '0', lineHeight: null },
  { id: 'system', label: 'System UI', note: 'The font your device uses for its own menus.', family: SANS, tracking: '0', lineHeight: null },
  { id: 'serif', label: 'Serif', note: 'A book-style face.', family: "ui-serif, Georgia, 'Iowan Old Style', 'Times New Roman', serif", tracking: '0', lineHeight: null },
  { id: 'readable', label: 'Readable', note: 'Wider spacing and taller lines.', family: SANS, tracking: '0.02em', lineHeight: 1.7 },
];

/** Line height multipliers for message bodies. `default` follows the font (1.6, or 1.7 for Readable). */
export const SPACING_CHOICES = [
  { id: 'compact', label: 'Compact', lineHeight: 1.4 },
  { id: 'default', label: 'Default', lineHeight: null },
  { id: 'relaxed', label: 'Relaxed', lineHeight: 1.85 },
];
const DEFAULT_LINE_HEIGHT = 1.6;

export const MOTION_CHOICES = [
  { id: 'system', label: 'Follow system', note: 'Reduces motion when your device asks for it.' },
  { id: 'off', label: 'Off', note: 'Always allow animations.' },
  { id: 'on', label: 'On', note: 'No transitions or animations.' },
];

export const TEXT_DEFAULTS = Object.freeze({
  textSize: 'default',
  messageSize: 'default',
  messageFont: 'inter',
  lineSpacing: 'default',
  reduceMotion: 'system',
  highContrast: false,
});

const byId = (choices, id) => choices.find((choice) => choice.id === id) ?? choices.find((choice) => choice.id === 'default') ?? choices[0];

/** The page zoom factor for a text size id (1 for anything unknown). */
export function textScale(id) {
  return byId(TEXT_SIZE_CHOICES, id).scale;
}

/**
 * What message bodies and the composer look like for a layout: font stack, size in px (and as a multiple of the
 * default size, for text that has a size of its own), unitless line height and letter spacing. The mail views set these as CSS variables and the message frame (which cannot see the app's
 * stylesheet) gets the same values in its own document, so both always agree.
 */
export function messageTypography(layout) {
  const font = byId(FONT_CHOICES, layout?.messageFont ?? TEXT_DEFAULTS.messageFont);
  const spacing = byId(SPACING_CHOICES, layout?.lineSpacing ?? TEXT_DEFAULTS.lineSpacing);
  const px = byId(MESSAGE_SIZE_CHOICES, layout?.messageSize ?? TEXT_DEFAULTS.messageSize).px;
  return {
    family: font.family,
    px,
    scale: px / byId(MESSAGE_SIZE_CHOICES, 'default').px,
    lineHeight: spacing.lineHeight ?? font.lineHeight ?? DEFAULT_LINE_HEIGHT,
    tracking: font.tracking,
    inter: font.id === 'inter',
  };
}

/** The data attributes on <html> that carry motion and contrast. Absent means the default look. */
export function appearanceAttributes(layout) {
  const motion = layout?.reduceMotion ?? TEXT_DEFAULTS.reduceMotion;
  return { motion, contrast: layout?.highContrast === true ? 'high' : null };
}

const WIDTH_CONDITION = /\((max|min)-width: ?(\d+\.?\d*)px\)/g;
const round = (value) => Math.round(value * 100) / 100;

/**
 * `query` with its width breakpoints moved for a page zoom of `factor`. A `max-width` is multiplied. A `min-width`
 * keeps the one pixel it sits above the matching `max-width` (the app writes pairs like 1260 and 1261), so the two
 * halves still never overlap and never leave a gap. Queries without a width are returned as they were.
 */
export function scaleWidthQuery(query, factor) {
  if (factor === 1) return query;
  return query.replace(WIDTH_CONDITION, (_whole, kind, value) => {
    const width = Number(value);
    return `(${kind}-width: ${round(kind === 'max' ? width * factor : (width - 1) * factor + 1)}px)`;
  });
}
