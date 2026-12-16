import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ACCENT_CHOICES, DEFAULT_LAYOUT, DENSITY_CHOICES, LAYOUT_STYLE_CHOICES, PANE_CHOICES, normalizeLayout, sanitizeLayout, workspaceAttributes } from '../../web/js/core/layout-prefs.js';

test('defaults are the Modern look: avatars off, comfortable rows, the reading pane on the right', () => {
  assert.deepEqual(DEFAULT_LAYOUT, {
    listFraction: 0.54,
    listHeightFraction: 0.5,
    layoutStyle: 'modern',
    density: 'comfortable',
    pane: 'right',
    avatars: false,
    checkboxes: 'hover',
    accent: 'blue',
    textSize: 'default',
    messageSize: 'default',
    messageFont: 'inter',
    lineSpacing: 'default',
    reduceMotion: 'system',
    highContrast: false,
  });
  assert.ok(Object.isFrozen(DEFAULT_LAYOUT));
});

test('sanitize keeps only valid known fields', () => {
  assert.deepEqual(sanitizeLayout({ density: 'compact', pane: 'below', avatars: false, checkboxes: 'always', accent: 'rose', listFraction: 0.4, listHeightFraction: '0.6', extra: 1 }), {
    density: 'compact',
    pane: 'below',
    avatars: false,
    checkboxes: 'always',
    accent: 'rose',
    listFraction: 0.4,
    listHeightFraction: 0.6,
  });
  assert.deepEqual(sanitizeLayout({ layoutStyle: 'classic', density: 'cozy' }), { layoutStyle: 'classic', density: 'cozy' });
  assert.deepEqual(sanitizeLayout({ density: 'huge', pane: 'left', avatars: 'yes', checkboxes: 1, accent: '#ff0000', listFraction: 1.5, listHeightFraction: 0 }), {});
  assert.deepEqual(sanitizeLayout({ textSize: 'xlarge', messageSize: 'large', messageFont: 'readable', lineSpacing: 'relaxed', reduceMotion: 'on', highContrast: true }), {
    textSize: 'xlarge',
    messageSize: 'large',
    messageFont: 'readable',
    lineSpacing: 'relaxed',
    reduceMotion: 'on',
    highContrast: true,
  });
  assert.deepEqual(sanitizeLayout({ textSize: '150%', messageSize: 18, messageFont: 'Comic Sans', lineSpacing: 'tight', reduceMotion: true, highContrast: 'yes' }), {}, 'text options outside their sets are dropped');
  for (const bad of [null, undefined, 'text', 5, [], true]) assert.deepEqual(sanitizeLayout(bad), {});
});

test('layout style: Modern unless the stored value says Classic, and nothing else is accepted', () => {
  assert.deepEqual(LAYOUT_STYLE_CHOICES.map((choice) => choice.id), ['modern', 'classic']);
  assert.equal(normalizeLayout({ density: 'cozy' }).layoutStyle, 'modern', 'a user with no stored style gets the new default');
  assert.equal(normalizeLayout({ layoutStyle: 'classic' }).layoutStyle, 'classic');
  for (const bad of ['Classic', 'card', '', null, 1, true, undefined]) assert.equal(normalizeLayout({ layoutStyle: bad }).layoutStyle, 'modern', `${String(bad)} falls back`);
  assert.equal(normalizeLayout({ layoutStyle: 'classic' }, { layoutStyle: 'bad' }).layoutStyle, 'classic', 'a bad later value does not undo a good earlier one');
});

test('a layout style stored under the old name \'gmail\' reads as modern', () => {
  assert.equal(sanitizeLayout({ layoutStyle: 'gmail' }).layoutStyle, 'modern');
  assert.equal(normalizeLayout({ layoutStyle: 'gmail', density: 'cozy' }).layoutStyle, 'modern');
  assert.equal(workspaceAttributes({ layoutStyle: 'gmail' }).style, 'modern');
  assert.equal(LAYOUT_STYLE_CHOICES.some((choice) => choice.id === 'gmail'), false, 'the old name is not offered');
});

test('normalize fills gaps with defaults and lets later sources win', () => {
  assert.deepEqual(normalizeLayout(), DEFAULT_LAYOUT);
  assert.deepEqual(normalizeLayout({ density: 'cozy' }, { density: 'bad', pane: 'off' }, { accent: 'teal' }), { ...DEFAULT_LAYOUT, density: 'cozy', pane: 'off', accent: 'teal' });
  assert.equal(normalizeLayout({ avatars: false }, { avatars: 'no' }).avatars, false, 'an invalid later value does not undo a valid earlier one');
});

test('workspace attributes: class names the stylesheet keys on', () => {
  assert.deepEqual(workspaceAttributes(DEFAULT_LAYOUT), { style: 'modern', density: 'comfortable', pane: 'right', avatars: 'off', checks: 'hover' });
  assert.deepEqual(workspaceAttributes({ layoutStyle: 'classic', density: 'cozy', pane: 'below', avatars: false, checkboxes: 'always' }), { style: 'classic', density: 'cozy', pane: 'below', avatars: 'off', checks: 'always' });
  assert.equal(workspaceAttributes({ avatars: true }).avatars, 'on', 'avatars are an option of the default look');
  assert.equal(workspaceAttributes({ density: 'compact', avatars: true }).avatars, 'off', 'compact rows never show avatars');
  assert.deepEqual(workspaceAttributes({ density: 'nonsense', pane: 'nonsense', layoutStyle: 'nonsense' }), { style: 'modern', density: 'comfortable', pane: 'right', avatars: 'off', checks: 'hover' });
  assert.deepEqual(workspaceAttributes(undefined), workspaceAttributes(DEFAULT_LAYOUT));
});

test('every choice list has unique ids and the default is one of them', () => {
  for (const [choices, fallback] of [[LAYOUT_STYLE_CHOICES, DEFAULT_LAYOUT.layoutStyle], [DENSITY_CHOICES, DEFAULT_LAYOUT.density], [PANE_CHOICES, DEFAULT_LAYOUT.pane], [ACCENT_CHOICES, DEFAULT_LAYOUT.accent]]) {
    const ids = choices.map((choice) => choice.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(ids.includes(fallback));
    assert.ok(choices.every((choice) => choice.label.length > 0));
  }
  assert.equal(ACCENT_CHOICES.length, 6);
});

// ---- Accent contrast, read from the stylesheet that actually ships ----

const css = readFileSync(new URL('../../web/css/mail.css', import.meta.url), 'utf8');
const themeCss = readFileSync(new URL('../../web/css/theme.css', import.meta.url), 'utf8');

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16) / 255).map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** The --accent, --accent-hover and --on-accent a preset declares for a theme, from its rule in mail.css. */
function preset(id, theme) {
  const selector = theme === 'light' ? `:root[data-theme='light'][data-accent='${id}'],` : `[data-accent='${id}']{`;
  const start = css.indexOf(`\n${selector}`);
  assert.notEqual(start, -1, `${id} ${theme} rule exists`);
  const body = css.slice(css.indexOf('{', start + 1), css.indexOf('}', start + 1));
  const read = (name) => body.match(new RegExp(`${name}:(#[0-9a-f]{6})!important`))?.[1];
  return { accent: read('--accent'), hover: read('--accent-hover'), on: read('--on-accent') };
}

function token(theme, name) {
  const block = theme === 'light' ? themeCss.slice(themeCss.indexOf(":root[data-theme='light']")) : themeCss.slice(0, themeCss.indexOf(":root[data-theme='light']"));
  return block.match(new RegExp(`${name}:\\s*(#[0-9a-f]{6})`))?.[1];
}

for (const theme of ['dark', 'light']) {
  test(`accent presets are readable in ${theme}: text on accent and accent as text are at least 4.5:1`, () => {
    const surfaces = [token(theme, '--surface'), token(theme, '--surface-2'), token(theme, '--bg')];
    assert.ok(surfaces.every(Boolean), 'theme surfaces found');
    for (const { id } of ACCENT_CHOICES) {
      const { accent, hover, on } = preset(id, theme);
      assert.ok(accent && hover && on, `${id} ${theme} declares accent, hover and on-accent`);
      assert.ok(contrast(accent, on) >= 4.5, `${id} ${theme}: on-accent ${contrast(accent, on).toFixed(2)}`);
      assert.ok(contrast(hover, on) >= 4.5, `${id} ${theme}: hover on-accent ${contrast(hover, on).toFixed(2)}`);
      for (const surface of surfaces) {
        assert.ok(contrast(accent, surface) >= 4.5, `${id} ${theme}: accent on ${surface} ${contrast(accent, surface).toFixed(2)}`);
        assert.ok(contrast(hover, surface) >= 4.5, `${id} ${theme}: hover on ${surface} ${contrast(hover, surface).toFixed(2)}`);
      }
    }
  });
}

test('the blue preset repeats the theme default so the default look does not change', () => {
  assert.equal(preset('blue', 'dark').accent, token('dark', '--accent'));
  assert.equal(preset('blue', 'light').accent, token('light', '--accent'));
});
