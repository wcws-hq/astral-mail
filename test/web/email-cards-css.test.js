import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { ACCENTS } from '../../web/js/views/mail/cards/registry.js';

const read = (name) => readFileSync(new URL(`../../web/css/${name}`, import.meta.url), 'utf8');
const cardsCss = read('email-cards.css');
const themeCss = read('theme.css');

const rgb = (hex) => [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16));
const luminance = (hex) => {
  const [r, g, b] = rgb(hex).map((value) => value / 255).map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
};
/** color-mix(in srgb, top share%, bottom): a plain mix of the three channels, as css does it. */
const mix = (top, share, bottom) => `#${rgb(top).map((value, index) => Math.round(value * share + rgb(bottom)[index] * (1 - share)).toString(16).padStart(2, '0')).join('')}`;

/** The custom properties with a plain hex value in the first rule that starts with `selector`. */
function tokens(css, selector) {
  const start = css.indexOf(`\n${selector} {`);
  assert.notEqual(start, -1, `${selector} exists`);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*(#[0-9a-fA-F]{6})/g)].map(([, name, value]) => [name, value]));
}

const THEMES = { dark: ':root', light: ":root[data-theme='light']" };
const TINT = 0.07;

describe('the card palette', () => {
  it('defines every name in the registry, in both themes, and nothing else', () => {
    for (const [theme, selector] of Object.entries(THEMES)) {
      const palette = tokens(cardsCss, selector);
      const names = [...new Set(Object.keys(palette).map((name) => /^--ec-([a-z]+)(?:-text|-on)?$/.exec(name)?.[1]).filter((name) => name && name !== 'bad'))];
      assert.deepEqual([...names].sort(), [...ACCENTS].sort(), `${theme} names`);
      for (const name of ACCENTS) {
        for (const property of [`--ec-${name}`, `--ec-${name}-text`, `--ec-${name}-on`]) assert.ok(palette[property], `${theme} ${property}`);
      }
      assert.ok(palette['--ec-bad-text'], `${theme} --ec-bad-text`);
    }
    for (const name of ACCENTS) assert.match(cardsCss, new RegExp(`\\.ec-card\\[data-accent='${name}'\\] \\{ --card-accent: var\\(--ec-${name}\\); --card-accent-text: var\\(--ec-${name}-text\\);`), `${name} rule`);
    assert.equal(ACCENTS.length, 12);
  });

  it('tints the card with 7% of its accent over the surface, which is what the contrast below assumes', () => {
    assert.match(cardsCss, /background: color-mix\(in srgb, var\(--card-accent\) 7%, var\(--surface\)\);/);
    assert.doesNotMatch(cardsCss.replace(/\/\*[\s\S]*?\*\//g, ''), /gradient|box-shadow\s*:\s*[^n]/, 'flat: no gradients or shadows');
  });

  for (const [theme, selector] of Object.entries(THEMES)) {
    it(`reads at 4.5:1 or better in the ${theme} theme`, () => {
      const palette = tokens(cardsCss, selector);
      const base = theme === 'dark' ? tokens(themeCss, ':root') : tokens(themeCss, ":root[data-theme='light']");
      const surface = base['--surface'];
      assert.ok(surface, 'the theme has a surface');
      for (const name of ACCENTS) {
        const tint = mix(palette[`--ec-${name}`], TINT, surface);
        const text = palette[`--ec-${name}-text`];
        assert.ok(contrast(text, tint) >= 4.5, `${theme} ${name} text on its tint: ${contrast(text, tint).toFixed(2)}`);
        assert.ok(contrast(text, surface) >= 4.5, `${theme} ${name} text on the surface: ${contrast(text, surface).toFixed(2)}`);
        assert.ok(contrast(palette[`--ec-${name}-on`], palette[`--ec-${name}`]) >= 4.5, `${theme} ${name} text on its fill: ${contrast(palette[`--ec-${name}-on`], palette[`--ec-${name}`]).toFixed(2)}`);
        // whatever the accent, the theme's own text and the red of a cancelled badge stay readable on this card
        for (const other of ['--text', '--text-2']) assert.ok(contrast(base[other], tint) >= 4.5, `${theme} ${other} on ${name} tint: ${contrast(base[other], tint).toFixed(2)}`);
        assert.ok(contrast(palette['--ec-bad-text'], tint) >= 4.5, `${theme} bad text on ${name} tint: ${contrast(palette['--ec-bad-text'], tint).toFixed(2)}`);
      }
    });
  }

  it('is brought in by the theme, outside the layer so it wins over the base styles', () => {
    assert.match(themeCss, /^@import url\('email-cards\.css'\);$/m);
    assert.equal(themeCss.split('\n').filter((line) => line.includes('email-cards.css')).length, 1, 'one import');
  });
});
