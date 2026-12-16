/**
 * Design tokens, mirrored from web/css/theme.css: flat graphite neutrals (dark first, light too), one blue accent,
 * hairline borders, no gradients, glows or glass. A 4px grid, radius 8 for controls and 14 for cards.
 */

export interface Palette {
  bg: string;
  sidebar: string;
  surface: string;
  surface2: string;
  surface3: string;
  hover: string;
  border: string;
  borderSoft: string;
  text: string;
  text2: string;
  muted: string;
  accent: string;
  accentHover: string;
  accentSoft: string;
  accentBorder: string;
  /** Text and icons placed on a solid accent fill. */
  onAccent: string;
  /** The primary button is the inverse of the page: text color as fill, page color as label. */
  primary: string;
  onPrimary: string;
  green: string;
  orange: string;
  danger: string;
  input: string;
  scrim: string;
}

export const darkPalette: Palette = {
  bg: '#141415',
  sidebar: '#0f0f10',
  surface: '#19191b',
  surface2: '#232325',
  surface3: '#2b2b2e',
  hover: '#202022',
  border: 'rgba(237, 237, 237, 0.1)',
  borderSoft: 'rgba(237, 237, 237, 0.07)',
  text: '#ededed',
  text2: '#a1a1a6',
  muted: '#8e8e94',
  accent: '#7ba3f5',
  accentHover: '#93b4f7',
  accentSoft: 'rgba(123, 163, 245, 0.12)',
  accentBorder: 'rgba(123, 163, 245, 0.3)',
  onAccent: '#0f0f10',
  primary: '#ededed',
  onPrimary: '#141415',
  green: '#4cc38a',
  orange: '#d29a5c',
  danger: '#f2686c',
  input: '#19191b',
  scrim: 'rgba(0, 0, 0, 0.6)',
};

export const lightPalette: Palette = {
  bg: '#fafafa',
  sidebar: '#ffffff',
  surface: '#ffffff',
  surface2: '#f4f4f5',
  surface3: '#ebebed',
  hover: '#f4f4f5',
  border: 'rgba(23, 23, 23, 0.1)',
  borderSoft: 'rgba(23, 23, 23, 0.07)',
  text: '#171717',
  text2: '#525252',
  muted: '#6b6b6b',
  accent: '#2f5fd0',
  accentHover: '#264fb3',
  accentSoft: 'rgba(47, 95, 208, 0.08)',
  accentBorder: 'rgba(47, 95, 208, 0.25)',
  onAccent: '#ffffff',
  primary: '#171717',
  onPrimary: '#fafafa',
  green: '#157a3c',
  orange: '#9a5f1f',
  danger: '#c62828',
  input: '#ffffff',
  scrim: 'rgba(0, 0, 0, 0.4)',
};

export type SchemeName = 'dark' | 'light';
export const palettes: Record<SchemeName, Palette> = { dark: darkPalette, light: lightPalette };

/** The 4px grid. */
export const space = { 1: 4, 2: 8, 3: 12, 4: 16, 5: 20, 6: 24, 8: 32, 10: 40, 12: 48 } as const;
export const radius = { control: 8, card: 14, pill: 999 } as const;
/** Smallest touch target, in points. */
export const MIN_TARGET = 44;
export const HAIRLINE = 1;

export const fontFamily = { regular: 'Inter_400Regular', medium: 'Inter_500Medium' } as const;

export type TextVariant = 'display' | 'title' | 'heading' | 'body' | 'bodyMedium' | 'label' | 'caption';
/** Sizes and line heights in points. Only weights 400 and 500 are used. */
export const typography: Record<
  TextVariant,
  { fontSize: number; lineHeight: number; weight: 'regular' | 'medium'; letterSpacing: number }
> = {
  display: { fontSize: 28, lineHeight: 32, weight: 'medium', letterSpacing: -0.3 },
  title: { fontSize: 20, lineHeight: 28, weight: 'medium', letterSpacing: -0.1 },
  heading: { fontSize: 17, lineHeight: 24, weight: 'medium', letterSpacing: 0 },
  body: { fontSize: 15, lineHeight: 22, weight: 'regular', letterSpacing: 0 },
  bodyMedium: { fontSize: 15, lineHeight: 22, weight: 'medium', letterSpacing: 0 },
  label: { fontSize: 13, lineHeight: 18, weight: 'medium', letterSpacing: 0 },
  caption: { fontSize: 12, lineHeight: 16, weight: 'regular', letterSpacing: 0 },
};

/** Largest factor the OS font size setting may scale text by, so layouts keep their shape. */
export const MAX_FONT_SCALE = 1.5;
