import {
  LABEL_PALETTE,
  MIN_DOT_CONTRAST,
  MIN_TEXT_CONTRAST,
  blend,
  chipTheme,
  contrastRatio,
  labelStyle,
  nextPaletteColor,
  normalizeHex,
  paletteEntry,
  rgbOf,
  usableColor,
} from './label-colors';
import type { Theme } from './label-colors';

const DARK_SURFACES = ['#141415', '#19191b', '#202022', '#232325'];
const LIGHT_SURFACES = ['#ffffff', '#fafafa', '#f4f4f5', '#ebebed'];
const SURFACES: Record<Theme, string[]> = { dark: DARK_SURFACES, light: LIGHT_SURFACES };
const TINT: Record<Theme, number> = { dark: 0.2, light: 0.16 };
/** SOGo's own default label colors, white, black and the hardest mid-tones. */
const AWKWARD = [
  '#F00',
  '#F90',
  '#0C0',
  '#00F',
  '#909',
  '#ffffff',
  '#000000',
  '#ffff00',
  '#808080',
  '#7f7f7f',
  '#00ffff',
  '#ff00ff',
  '#123456',
  '#abcdef',
];

/** The contrast the chip really has: its text over its tint over a surface. */
function chipContrast(color: string, theme: Theme, surfaceHex: string): number {
  const { text } = chipTheme(color, theme);
  const base = rgbOf(usableColor(color));
  const surface = rgbOf(surfaceHex);
  return contrastRatio(rgbOf(text), blend(base, surface, TINT[theme]));
}

describe('hex colors', () => {
  it('normalises the forms SOGo and people write', () => {
    expect(normalizeHex('#F00')).toBe('#ff0000');
    expect(normalizeHex('f90')).toBe('#ff9900');
    expect(normalizeHex(' #3B82F6 ')).toBe('#3b82f6');
    expect(normalizeHex('#12345')).toBe('');
    expect(normalizeHex('red')).toBe('');
    expect(normalizeHex(undefined)).toBe('');
  });

  it('draws a grey for a color that is not hex', () => {
    expect(usableColor('rebeccapurple')).toBe('#7d8794');
    expect(usableColor('#0c0')).toBe('#00cc00');
  });
});

describe('contrast', () => {
  it('matches the WCAG reference values', () => {
    expect(contrastRatio([0, 0, 0], [255, 255, 255]).toFixed(1)).toBe('21.0');
    expect(contrastRatio([255, 255, 255], [255, 255, 255])).toBe(1);
    expect(contrastRatio(rgbOf('#767676'), [255, 255, 255]).toFixed(2)).toBe('4.54');
  });
});

describe('chip colors', () => {
  for (const theme of ['dark', 'light'] as const) {
    it(`keeps the text readable (at least 4.5:1) on every ${theme} surface, for the palette and awkward colors`, () => {
      for (const color of [...LABEL_PALETTE.map((entry) => entry.hex), ...AWKWARD]) {
        for (const surface of SURFACES[theme]) {
          const ratio = chipContrast(color, theme, surface);
          expect(ratio >= 4.5).toBeTruthy();
        }
      }
    });

    it(`keeps the dot visible (at least 3:1) on the ${theme} surfaces`, () => {
      for (const color of [...LABEL_PALETTE.map((entry) => entry.hex), ...AWKWARD]) {
        for (const surface of SURFACES[theme]) {
          const ratio = contrastRatio(rgbOf(chipTheme(color, theme).dot), rgbOf(surface));
          expect(ratio >= MIN_DOT_CONTRAST - 0.001).toBeTruthy();
        }
      }
    });
  }

  it('aims above the AA minimum so hovered and selected rows still pass', () => {
    expect(MIN_TEXT_CONTRAST > 4.5).toBeTruthy();
  });

  it('moves the text toward white in the dark theme and toward black in the light theme', () => {
    const dark = chipTheme('#00f', 'dark');
    const light = chipTheme('#ffff00', 'light');
    expect(rgbOf(dark.text)[0] > 0 && rgbOf(dark.text)[1] > 0).toBeTruthy();
    expect(rgbOf(light.text)[0] < 255 && rgbOf(light.text)[2] < 100).toBeTruthy();
  });

  it('makes a see-through tint of the label color', () => {
    expect(chipTheme('#ff0000', 'dark').bg).toBe('rgba(255, 0, 0, 0.2)');
    expect(chipTheme('#ff0000', 'light').bg).toBe('rgba(255, 0, 0, 0.16)');
  });

  it('writes the colors of both themes into one style value', () => {
    const style = labelStyle('#F90');
    expect(style).toMatch(/--lbl:#ff9900/);
    for (const name of ['--lbl-bg-d', '--lbl-fg-d', '--lbl-dot-d', '--lbl-bg-l', '--lbl-fg-l', '--lbl-dot-l'])
      expect(style.includes(`${name}:`)).toBeTruthy();
    expect(style).not.toMatch(/["<>]/);
  });
});

describe('the palette', () => {
  it('has twelve distinct, valid, muted colors', () => {
    expect(LABEL_PALETTE.length).toBe(12);
    expect(new Set(LABEL_PALETTE.map((entry) => entry.hex)).size).toBe(12);
    expect(new Set(LABEL_PALETTE.map((entry) => entry.id)).size).toBe(12);
    for (const entry of LABEL_PALETTE) {
      expect(normalizeHex(entry.hex)).toBe(entry.hex);
      const [r, g, b] = rgbOf(entry.hex);
      expect(Math.max(r, g, b) - Math.min(r, g, b) < 150).toBeTruthy();
    }
  });

  it('hands out the first unused color, then starts again', () => {
    expect(nextPaletteColor([])).toBe(LABEL_PALETTE[0]?.hex);
    expect(nextPaletteColor([LABEL_PALETTE[0]?.hex ?? '', '#D98B4A'])).toBe(LABEL_PALETTE[2]?.hex);
    const all = LABEL_PALETTE.map((entry) => entry.hex);
    expect(nextPaletteColor(all)).toBe(LABEL_PALETTE[0]?.hex);
  });

  it('finds the palette entry of a color in any spelling', () => {
    expect(paletteEntry('#D65F5F')?.id).toBe('red');
    expect(paletteEntry('#123456')).toBe(undefined);
  });
});
