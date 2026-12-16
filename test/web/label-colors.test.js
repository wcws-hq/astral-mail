import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  LABEL_PALETTE, MIN_DOT_CONTRAST, MIN_TEXT_CONTRAST, blend, chipTheme, contrastRatio, labelStyle, nextPaletteColor, normalizeHex, paletteEntry, rgbOf, usableColor,
} from '../../web/js/core/label-colors.js';

const DARK_SURFACES = ['#141415', '#19191b', '#202022', '#232325'];
const LIGHT_SURFACES = ['#ffffff', '#fafafa', '#f4f4f5', '#ebebed'];
const SURFACES = { dark: DARK_SURFACES, light: LIGHT_SURFACES };
const TINT = { dark: 0.2, light: 0.16 };
/** SOGo's own default label colors, white, black and the hardest mid-tones. */
const AWKWARD = ['#F00', '#F90', '#0C0', '#00F', '#909', '#ffffff', '#000000', '#ffff00', '#808080', '#7f7f7f', '#00ffff', '#ff00ff', '#123456', '#abcdef'];

/** The contrast the chip really has: its text over its tint over a surface. */
function chipContrast(color, theme, surfaceHex) {
  const { text } = chipTheme(color, theme);
  const base = rgbOf(usableColor(color));
  const surface = rgbOf(surfaceHex);
  return contrastRatio(rgbOf(text), blend(base, surface, TINT[theme]));
}

describe('hex colors', () => {
  it('normalises the forms SOGo and people write', () => {
    assert.equal(normalizeHex('#F00'), '#ff0000');
    assert.equal(normalizeHex('f90'), '#ff9900');
    assert.equal(normalizeHex(' #3B82F6 '), '#3b82f6');
    assert.equal(normalizeHex('#12345'), '');
    assert.equal(normalizeHex('red'), '');
    assert.equal(normalizeHex(undefined), '');
  });

  it('draws a grey for a color that is not hex', () => {
    assert.equal(usableColor('rebeccapurple'), '#7d8794');
    assert.equal(usableColor('#0c0'), '#00cc00');
  });
});

describe('contrast', () => {
  it('matches the WCAG reference values', () => {
    assert.equal(contrastRatio([0, 0, 0], [255, 255, 255]).toFixed(1), '21.0');
    assert.equal(contrastRatio([255, 255, 255], [255, 255, 255]), 1);
    assert.equal(contrastRatio(rgbOf('#767676'), [255, 255, 255]).toFixed(2), '4.54');
  });
});

describe('chip colors', () => {
  for (const theme of ['dark', 'light']) {
    it(`keeps the text readable (at least 4.5:1) on every ${theme} surface, for the palette and awkward colors`, () => {
      for (const color of [...LABEL_PALETTE.map((entry) => entry.hex), ...AWKWARD]) {
        for (const surface of SURFACES[theme]) {
          const ratio = chipContrast(color, theme, surface);
          assert.ok(ratio >= 4.5, `${color} on ${surface} (${theme}) is ${ratio.toFixed(2)}`);
        }
      }
    });

    it(`keeps the dot visible (at least 3:1) on the ${theme} surfaces`, () => {
      for (const color of [...LABEL_PALETTE.map((entry) => entry.hex), ...AWKWARD]) {
        for (const surface of SURFACES[theme]) {
          const ratio = contrastRatio(rgbOf(chipTheme(color, theme).dot), rgbOf(surface));
          assert.ok(ratio >= MIN_DOT_CONTRAST - 0.001, `${color} dot on ${surface} (${theme}) is ${ratio.toFixed(2)}`);
        }
      }
    });
  }

  it('aims above the AA minimum so hovered and selected rows still pass', () => {
    assert.ok(MIN_TEXT_CONTRAST > 4.5);
  });

  it('moves the text toward white in the dark theme and toward black in the light theme', () => {
    const dark = chipTheme('#00f', 'dark');
    const light = chipTheme('#ffff00', 'light');
    assert.ok(rgbOf(dark.text)[0] > 0 && rgbOf(dark.text)[1] > 0);
    assert.ok(rgbOf(light.text)[0] < 255 && rgbOf(light.text)[2] < 100);
  });

  it('makes a see-through tint of the label color', () => {
    assert.equal(chipTheme('#ff0000', 'dark').bg, 'rgba(255, 0, 0, 0.2)');
    assert.equal(chipTheme('#ff0000', 'light').bg, 'rgba(255, 0, 0, 0.16)');
  });

  it('writes the colors of both themes into one style value', () => {
    const style = labelStyle('#F90');
    assert.match(style, /--lbl:#ff9900/);
    for (const name of ['--lbl-bg-d', '--lbl-fg-d', '--lbl-dot-d', '--lbl-bg-l', '--lbl-fg-l', '--lbl-dot-l']) assert.ok(style.includes(`${name}:`), name);
    assert.doesNotMatch(style, /["<>]/);
  });
});

describe('the palette', () => {
  it('has twelve distinct, valid, muted colors', () => {
    assert.equal(LABEL_PALETTE.length, 12);
    assert.equal(new Set(LABEL_PALETTE.map((entry) => entry.hex)).size, 12);
    assert.equal(new Set(LABEL_PALETTE.map((entry) => entry.id)).size, 12);
    for (const entry of LABEL_PALETTE) {
      assert.equal(normalizeHex(entry.hex), entry.hex);
      const [r, g, b] = rgbOf(entry.hex);
      assert.ok(Math.max(r, g, b) - Math.min(r, g, b) < 150, `${entry.id} is not muted`);
    }
  });

  it('hands out the first unused color, then starts again', () => {
    assert.equal(nextPaletteColor([]), LABEL_PALETTE[0].hex);
    assert.equal(nextPaletteColor([LABEL_PALETTE[0].hex, '#D98B4A']), LABEL_PALETTE[2].hex);
    const all = LABEL_PALETTE.map((entry) => entry.hex);
    assert.equal(nextPaletteColor(all), LABEL_PALETTE[0].hex);
  });

  it('finds the palette entry of a color in any spelling', () => {
    assert.equal(paletteEntry('#D65F5F')?.id, 'red');
    assert.equal(paletteEntry('#123456'), undefined);
  });
});
