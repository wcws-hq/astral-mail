/**
 * Colors of mail labels. SOGo stores one color per label (SOGoMailLabelsColors, a hex string such as "#F00" or
 * "#3b82f6"); the app turns it into a quiet chip: a tint of that color for the background and a text color worked out
 * from the tint so the name stays readable (contrast of at least 4.5:1) on the dark and the light theme. Pure and
 * DOM-free, so it is unit tested.
 */

export interface PaletteEntry {
  id: string;
  name: string;
  hex: string;
}

export type Rgb = [number, number, number];
export type Theme = 'dark' | 'light';

/** Twelve muted hues that read well on both themes. The order is the order shown in the pickers. */
export const LABEL_PALETTE: PaletteEntry[] = [
  { id: 'red', name: 'Red', hex: '#d65f5f' },
  { id: 'orange', name: 'Orange', hex: '#d98b4a' },
  { id: 'amber', name: 'Amber', hex: '#c7a03a' },
  { id: 'lime', name: 'Lime', hex: '#8aa83a' },
  { id: 'green', name: 'Green', hex: '#4fa36b' },
  { id: 'teal', name: 'Teal', hex: '#3f9d9a' },
  { id: 'cyan', name: 'Cyan', hex: '#3d9bc2' },
  { id: 'blue', name: 'Blue', hex: '#5a85d6' },
  { id: 'indigo', name: 'Indigo', hex: '#7a74d6' },
  { id: 'violet', name: 'Violet', hex: '#a06cc9' },
  { id: 'pink', name: 'Pink', hex: '#cc6c98' },
  { id: 'slate', name: 'Slate', hex: '#7d8794' },
];

/** Shown for a label whose stored color is not a usable hex color. */
const FALLBACK_COLOR = '#7d8794';

/** Smallest contrast between a chip's text and its tint. WCAG AA for normal text is 4.5; a little extra covers hover and selected rows. */
export const MIN_TEXT_CONTRAST = 4.6;
/** Smallest contrast between a label dot and the surface (WCAG 1.4.11, graphical objects). */
export const MIN_DOT_CONTRAST = 3;

/** Backgrounds a chip can sit on in each theme: the page, the list, hovered and selected rows, the quiet surfaces. */
const SURFACES: Record<Theme, string[]> = {
  dark: ['#141415', '#19191b', '#202022', '#232325', '#2b2b2e', '#242a3a'],
  light: ['#ffffff', '#fafafa', '#f4f4f5', '#ebebed', '#eef2fb', '#e7ecf8'],
};
/** How much of the label color is in the tint. */
const TINT_ALPHA: Record<Theme, number> = { dark: 0.2, light: 0.16 };
const STEP = 0.04;

const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** "#F00", "f00" or "#FF0000" as "#ff0000"; '' when the text is not a hex color. */
export function normalizeHex(text: unknown): string {
  const match = HEX.exec(String(text ?? '').trim());
  if (!match) return '';
  const digits = (match[1] ?? '').toLowerCase();
  return `#${digits.length === 3 ? [...digits].map((digit) => digit + digit).join('') : digits}`;
}

/** The color to draw: the normalized hex, or the fallback grey when the stored value is not a hex color. */
export const usableColor = (text: unknown): string => normalizeHex(text) || FALLBACK_COLOR;

/** 0 to 255 per channel; the input must be a normalized hex color. */
export function rgbOf(hex: string): Rgb {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

const hexOf = (rgb: number[]): string =>
  `#${rgb
    .map((channel) =>
      Math.round(Math.min(255, Math.max(0, channel)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;

/** WCAG relative luminance of a color. */
function luminance(rgb: number[]): number {
  const [r = 0, g = 0, b = 0] = rgb.map((channel) => {
    const unit = channel / 255;
    return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio (1 to 21) between two colors given as rgb triples. */
export function contrastRatio(a: number[], b: number[]): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

/** `top` laid over `bottom` at `alpha`. */
export const blend = (top: number[], bottom: number[], alpha: number): number[] =>
  top.map((channel, index) => channel * alpha + (bottom[index] ?? 0) * (1 - alpha));

const mix = (from: number[], to: number[], amount: number): number[] => blend(to, from, amount);

/** Moves `color` toward `toward` in small steps until `ok` accepts it. */
function nudge(color: number[], toward: number[], ok: (candidate: number[]) => boolean): number[] {
  let amount = 0;
  let current = color;
  while (!ok(current) && amount < 1) {
    amount = Math.min(1, amount + STEP);
    current = mix(color, toward, amount);
  }
  return current;
}

/**
 * The colors of a label chip in one theme: `bg` is a see-through tint (it works on a hovered or selected row too),
 * `text` is the label color moved toward white (dark theme) or black (light theme) until it reaches MIN_TEXT_CONTRAST
 * on the tint over every surface a chip can sit on, and `dot` is the label color moved until it reaches MIN_DOT_CONTRAST.
 * `color` is any stored color.
 */
export function chipTheme(color: unknown, theme: Theme): { bg: string; text: string; dot: string } {
  const base = rgbOf(usableColor(color));
  const alpha = TINT_ALPHA[theme];
  const toward: Rgb = theme === 'dark' ? [255, 255, 255] : [0, 0, 0];
  const surfaces = SURFACES[theme].map(rgbOf);
  const text = nudge(base, toward, (candidate) =>
    surfaces.every((surface) => contrastRatio(candidate, blend(base, surface, alpha)) >= MIN_TEXT_CONTRAST),
  );
  const dot = nudge(base, toward, (candidate) =>
    surfaces.every((surface) => contrastRatio(candidate, surface) >= MIN_DOT_CONTRAST),
  );
  return { bg: `rgba(${base.join(', ')}, ${alpha})`, text: hexOf(text), dot: hexOf(dot) };
}

/** The inline style of a chip, a dot or a row edge: the color for both themes, picked by labels.css. */
export function labelStyle(color: unknown): string {
  const dark = chipTheme(color, 'dark');
  const light = chipTheme(color, 'light');
  return `--lbl:${usableColor(color)};--lbl-bg-d:${dark.bg};--lbl-fg-d:${dark.text};--lbl-dot-d:${dark.dot};--lbl-bg-l:${light.bg};--lbl-fg-l:${light.text};--lbl-dot-l:${light.dot}`;
}

/** The palette color a new label gets: the first one no existing label uses, then the palette again from the start. */
export function nextPaletteColor(used: readonly string[]): string {
  const taken = new Set([...used].map(normalizeHex));
  const free = LABEL_PALETTE.find((entry) => !taken.has(entry.hex));
  return (free ?? LABEL_PALETTE[used.length % LABEL_PALETTE.length] ?? LABEL_PALETTE[0])?.hex ?? '';
}

/** The palette entry whose color this is, when it is one of them. */
export const paletteEntry = (color: unknown): PaletteEntry | undefined =>
  LABEL_PALETTE.find((entry) => entry.hex === normalizeHex(color));
