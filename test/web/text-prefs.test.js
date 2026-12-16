import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { DEFAULT_LAYOUT, normalizeLayout } from '../../web/js/core/layout-prefs.js';
import {
  FONT_CHOICES,
  MESSAGE_SIZE_CHOICES,
  MOTION_CHOICES,
  SPACING_CHOICES,
  TEXT_DEFAULTS,
  TEXT_SIZE_CHOICES,
  appearanceAttributes,
  messageTypography,
  scaleWidthQuery,
  textScale,
} from '../../web/js/core/text-prefs.js';
import { frameDocument } from '../../web/js/views/mail/sanitize.js';

test('every text choice list has unique ids, labels, and its default among them', () => {
  const lists = [
    [TEXT_SIZE_CHOICES, TEXT_DEFAULTS.textSize],
    [MESSAGE_SIZE_CHOICES, TEXT_DEFAULTS.messageSize],
    [FONT_CHOICES, TEXT_DEFAULTS.messageFont],
    [SPACING_CHOICES, TEXT_DEFAULTS.lineSpacing],
    [MOTION_CHOICES, TEXT_DEFAULTS.reduceMotion],
  ];
  for (const [choices, fallback] of lists) {
    const ids = choices.map((choice) => choice.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(ids.includes(fallback));
    assert.ok(choices.every((choice) => choice.label.length > 0 && !choice.label.includes('\u2014')));
  }
  assert.deepEqual(TEXT_SIZE_CHOICES.map((choice) => choice.scale), [0.9, 1, 1.15, 1.3]);
  assert.deepEqual(MESSAGE_SIZE_CHOICES.map((choice) => choice.px), [13, 14, 16]);
  assert.deepEqual(MOTION_CHOICES.map((choice) => choice.id), ['system', 'off', 'on']);
  assert.ok(Object.isFrozen(TEXT_DEFAULTS));
});

test('stored text options that are unknown or out of range fall back to the defaults', () => {
  const stored = { textSize: 'huge', messageSize: 99, messageFont: 'wingdings', lineSpacing: null, reduceMotion: 'sometimes', highContrast: 1 };
  assert.deepEqual(normalizeLayout(stored), DEFAULT_LAYOUT);
  assert.equal(normalizeLayout({ textSize: 'large' }, { textSize: 'enormous' }).textSize, 'large', 'a bad later value does not undo a good earlier one');
  assert.equal(normalizeLayout({ highContrast: true }).highContrast, true);
});

test('text size is a zoom factor, 1 for anything unknown', () => {
  assert.equal(textScale('small'), 0.9);
  assert.equal(textScale('default'), 1);
  assert.equal(textScale('large'), 1.15);
  assert.equal(textScale('xlarge'), 1.3);
  for (const bad of ['', 'huge', undefined, null, 2]) assert.equal(textScale(bad), 1);
});

test('message typography: the defaults are what messages always looked like, plus Inter', () => {
  const type = messageTypography(DEFAULT_LAYOUT);
  assert.equal(type.px, 14);
  assert.equal(type.scale, 1);
  assert.equal(type.lineHeight, 1.6);
  assert.equal(type.tracking, '0');
  assert.equal(type.inter, true);
  assert.match(type.family, /^'Inter'/);
  assert.deepEqual(messageTypography(undefined), type);
  assert.deepEqual(messageTypography({ messageFont: 'nope', messageSize: 'nope', lineSpacing: 'nope' }), type);
});

test('message typography: sizes, spacing and fonts', () => {
  assert.equal(messageTypography({ messageSize: 'small' }).px, 13);
  assert.equal(messageTypography({ messageSize: 'large' }).px, 16);
  assert.ok(messageTypography({ messageSize: 'small' }).scale < 1);
  assert.ok(messageTypography({ messageSize: 'large' }).scale > 1);
  assert.equal(messageTypography({ lineSpacing: 'compact' }).lineHeight, 1.4);
  assert.equal(messageTypography({ lineSpacing: 'relaxed' }).lineHeight, 1.85);
  assert.match(messageTypography({ messageFont: 'system' }).family, /^ui-sans-serif, system-ui/);
  assert.match(messageTypography({ messageFont: 'serif' }).family, /serif$/);
  assert.equal(messageTypography({ messageFont: 'system' }).inter, false);
});

test('the Readable font spaces letters and lines more, from a system font stack', () => {
  const readable = messageTypography({ messageFont: 'readable' });
  assert.equal(readable.lineHeight, 1.7);
  assert.equal(readable.tracking, '0.02em');
  assert.doesNotMatch(readable.family, /Inter/);
  assert.equal(messageTypography({ messageFont: 'readable', lineSpacing: 'relaxed' }).lineHeight, 1.85, 'an explicit spacing choice wins');
  assert.equal(messageTypography({ messageFont: 'readable', lineSpacing: 'compact' }).lineHeight, 1.4);
});

test('no font choice downloads anything', () => {
  for (const font of FONT_CHOICES) assert.doesNotMatch(font.family, /url\(|https?:/);
});

test('appearance attributes carry motion and contrast', () => {
  assert.deepEqual(appearanceAttributes(DEFAULT_LAYOUT), { motion: 'system', contrast: null });
  assert.deepEqual(appearanceAttributes({ reduceMotion: 'on', highContrast: true }), { motion: 'on', contrast: 'high' });
  assert.deepEqual(appearanceAttributes({ reduceMotion: 'off', highContrast: false }), { motion: 'off', contrast: null });
  assert.deepEqual(appearanceAttributes(undefined), { motion: 'system', contrast: null });
});

test('width breakpoints move with the zoom, and keep their pairs apart by one pixel', () => {
  assert.equal(scaleWidthQuery('(max-width: 850px)', 1), '(max-width: 850px)');
  assert.equal(scaleWidthQuery('(max-width:850px)', 1.3), '(max-width: 1105px)');
  assert.equal(scaleWidthQuery('(max-width: 590px)', 0.9), '(max-width: 531px)');
  assert.equal(scaleWidthQuery('(min-width: 1261px)', 1.3), '(min-width: 1639px)');
  assert.equal(scaleWidthQuery('(hover: none)', 1.3), '(hover: none)');
  assert.equal(scaleWidthQuery('screen and (min-width:591px) and (max-width:850px)', 1.15), 'screen and (min-width: 679.5px) and (max-width: 977.5px)');
  for (const factor of TEXT_SIZE_CHOICES.map((choice) => choice.scale)) {
    const max = Number.parseFloat(/max-width: ([\d.]+)px/.exec(scaleWidthQuery('(max-width: 1260px)', factor))[1]);
    const min = Number.parseFloat(/min-width: ([\d.]+)px/.exec(scaleWidthQuery('(min-width: 1261px)', factor))[1]);
    assert.ok(Math.abs(min - max - 1) < 0.001, `a gap of one pixel at ${factor}`);
  }
});

// ---- The stylesheets that ship ----

const CSS_DIR = new URL('../../web/css/', import.meta.url);
const sheets = readdirSync(CSS_DIR).filter((name) => name.endsWith('.css')).map((name) => ({ name, text: readFileSync(new URL(name, CSS_DIR), 'utf8') }));

test('every width media query in the stylesheets is one scaleWidthQuery understands', () => {
  let seen = 0;
  for (const { name, text } of sheets) {
    for (const [, prelude] of text.matchAll(/@media([^{]*)\{/g)) {
      if (!/width/.test(prelude)) continue;
      seen += 1;
      const rest = prelude.replace(/\((?:max|min)-width: ?\d+\.?\d*px\)/g, '').replace(/\band\b/g, '').trim();
      assert.equal(rest, '', `${name}: "${prelude.trim()}" would not move with the text size`);
    }
  }
  assert.ok(seen > 20, 'the breakpoints were found');
});

test('viewport units are divided by the page zoom (the sign-in page, which is never zoomed, keeps its own)', () => {
  const signIn = ['min-height:100vh', 'clamp(39px,4vw,62px)'];
  let zoomed = 0;
  for (const { name, text } of sheets) {
    for (const [declaration] of text.matchAll(/[^;{}]*\d(?:vh|vw|dvh)[^;{}]*/g)) {
      const compact = declaration.replace(/\s+/g, '');
      if (compact.includes('--ui-zoom')) {
        zoomed += 1;
        continue;
      }
      assert.ok(signIn.some((allowed) => compact.includes(allowed)), `${name}: "${declaration.trim()}" is not divided by --ui-zoom`);
    }
  }
  assert.ok(zoomed > 15);
});

test('reduce motion: the stylesheet follows the attribute, and the device only when it is "system"', () => {
  const theme = sheets.find((sheet) => sheet.name === 'theme.css').text;
  assert.match(theme, /:root\[data-motion='on'\] \*/);
  assert.match(theme, /@media \(prefers-reduced-motion: reduce\) \{\s*:root:not\(\[data-motion='off'\]\)/);
  for (const { name, text } of sheets) if (name !== 'theme.css') assert.doesNotMatch(text, /prefers-reduced-motion/, `${name} would ignore the Reduce motion setting`);
});

// ---- Higher contrast, read from the stylesheet that ships ----

const themeCss = sheets.find((sheet) => sheet.name === 'theme.css').text;

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16) / 255).map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
};

/** The custom properties declared by the first rule that starts with `selector`. */
function tokens(selector) {
  const start = themeCss.indexOf(`\n${selector} {`);
  assert.notEqual(start, -1, `${selector} exists`);
  const body = themeCss.slice(themeCss.indexOf('{', start) + 1, themeCss.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})/g)].map(([, name, value]) => [name, value]));
}

const SURFACES = ['--bg', '--sidebar', '--surface', '--surface-2', '--surface-3', '--surface-hover'];
const TEXT = ['--text', '--text-2', '--muted', '--muted-2'];
const COLORS = ['--pink', '--cyan', '--green', '--orange', '--danger'];

for (const theme of ['dark', 'light']) {
  test(`higher contrast in ${theme}: text is at least 7:1 on every surface, colors 4.5:1, borders 3:1`, () => {
    const base = theme === 'dark' ? tokens(':root') : tokens(":root[data-theme='light']");
    const high = { ...base, ...(theme === 'dark' ? tokens(":root[data-contrast='high']") : tokens(":root[data-theme='light'][data-contrast='high']")) };
    for (const surface of SURFACES) {
      assert.ok(high[surface], `${surface} is defined for ${theme}`);
      for (const name of TEXT) assert.ok(contrast(high[name], high[surface]) >= 7, `${theme} ${name} on ${surface}: ${contrast(high[name], high[surface]).toFixed(2)}`);
      for (const name of COLORS) assert.ok(contrast(high[name], high[surface]) >= 4.5, `${theme} ${name} on ${surface}: ${contrast(high[name], high[surface]).toFixed(2)}`);
    }
    for (const name of ['--border', '--border-soft']) {
      for (const surface of ['--bg', '--surface', '--surface-2']) {
        assert.ok(contrast(high[name], high[surface]) >= 3, `${theme} ${name} on ${surface}: ${contrast(high[name], high[surface]).toFixed(2)}`);
      }
    }
    const normal = TEXT.map((name) => contrast(base[name], base['--surface']));
    const stronger = TEXT.map((name) => contrast(high[name], high['--surface']));
    stronger.forEach((value, index) => assert.ok(value >= normal[index], `${theme} ${TEXT[index]} is stronger than the default`));
  });
}

test('the message frame follows the typography it is given', () => {
  const plain = frameDocument('<p>x</p>', { allowRemote: false, paper: true });
  assert.match(plain, /font:14px\/1\.6 'Inter'/);
  assert.doesNotMatch(plain, /@font-face/, 'no font is embedded unless one is passed');
  const face = 'data:font/woff2;base64,AAAA';
  const withFace = frameDocument('<p>x</p>', { allowRemote: false, paper: true, text: messageTypography(DEFAULT_LAYOUT), fontFace: face });
  assert.match(withFace, /@font-face\{font-family:'Inter'[^}]*src:url\(data:font\/woff2;base64,AAAA\)/);
  const readable = frameDocument('<p>x</p>', { allowRemote: false, paper: false, text: messageTypography({ messageFont: 'readable', messageSize: 'large' }), fontFace: face });
  assert.match(readable, /font:16px\/1\.7 ui-sans-serif/);
  assert.match(readable, /letter-spacing:0\.02em/);
  assert.doesNotMatch(readable, /@font-face/, 'a system font never embeds Inter');
  const high = frameDocument('<p>x</p>', { allowRemote: false, paper: false, highContrast: true });
  assert.match(high, /body\{color:#fff\}/);
  assert.doesNotMatch(plain, /body\{color:#fff\}/);
});
