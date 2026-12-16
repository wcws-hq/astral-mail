import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DIVIDER_PX, KEY_STEP_PX, SPLITS, clampSplit, keyboardSplit, parseFraction, pxToFraction, splitLimits, splitToPx } from '../../web/js/core/layout-prefs.js';

const WIDTH = 1100;
const HEIGHT = 700;
const { minList: MIN_LIST_PX, minPreview: MIN_PREVIEW_PX, fallback: DEFAULT_FRACTION } = SPLITS.width;

test('limits keep the list and preview above their minimums', () => {
  assert.deepEqual(splitLimits('width', WIDTH), { min: MIN_LIST_PX, max: WIDTH - DIVIDER_PX - MIN_PREVIEW_PX });
  assert.equal(clampSplit('width', 10, WIDTH), MIN_LIST_PX);
  assert.equal(clampSplit('width', 5000, WIDTH), WIDTH - DIVIDER_PX - MIN_PREVIEW_PX);
  assert.equal(clampSplit('width', 500.4, WIDTH), 500);
  assert.equal(clampSplit('width', Number.NaN, WIDTH), MIN_LIST_PX);
});

test('the height axis has its own limits', () => {
  assert.deepEqual(splitLimits('height', HEIGHT), { min: SPLITS.height.minList, max: HEIGHT - DIVIDER_PX - SPLITS.height.minPreview });
  assert.equal(clampSplit('height', 10, HEIGHT), SPLITS.height.minList);
  assert.equal(clampSplit('height', 5000, HEIGHT), HEIGHT - DIVIDER_PX - SPLITS.height.minPreview);
  assert.equal(pxToFraction('height', 100, 0), SPLITS.height.fallback);
});

test('limits are never inverted in a tiny workspace', () => {
  for (const axis of ['width', 'height']) {
    const { min, max } = splitLimits(axis, 300);
    assert.ok(max >= min);
    assert.equal(clampSplit(axis, 900, 300), min);
  }
});

test('fraction and pixels convert both ways and re-clamp on resize', () => {
  assert.equal(splitToPx('width', 0.5, WIDTH), 550);
  assert.equal(pxToFraction('width', 550, WIDTH), 0.5);
  assert.equal(splitToPx('width', 0.9, WIDTH), WIDTH - DIVIDER_PX - MIN_PREVIEW_PX);
  assert.equal(splitToPx('width', 0.1, WIDTH), MIN_LIST_PX);
  const narrower = 800;
  assert.ok(splitToPx('width', 0.5, narrower) >= MIN_LIST_PX);
  assert.ok(narrower - DIVIDER_PX - splitToPx('width', 0.7, narrower) >= MIN_PREVIEW_PX);
  assert.equal(pxToFraction('width', 100, 0), DEFAULT_FRACTION);
  assert.equal(splitToPx('height', 0.5, HEIGHT), 350);
});

test('parseFraction only accepts values between 0 and 1', () => {
  assert.equal(parseFraction(0.4), 0.4);
  assert.equal(parseFraction('0.6'), 0.6);
  for (const bad of [0, 1, -0.2, 3, '', ' ', 'abc', null, undefined, Number.NaN, {}, [], true]) assert.equal(parseFraction(bad), null);
});

test('keyboard steps and limits on the width axis', () => {
  assert.equal(keyboardSplit('width', 500, 'ArrowRight', WIDTH), 500 + KEY_STEP_PX);
  assert.equal(keyboardSplit('width', 500, 'ArrowLeft', WIDTH), 500 - KEY_STEP_PX);
  assert.equal(keyboardSplit('width', MIN_LIST_PX, 'ArrowLeft', WIDTH), MIN_LIST_PX);
  assert.equal(keyboardSplit('width', splitLimits('width', WIDTH).max, 'ArrowRight', WIDTH), splitLimits('width', WIDTH).max);
  assert.equal(keyboardSplit('width', 500, 'Home', WIDTH), MIN_LIST_PX);
  assert.equal(keyboardSplit('width', 500, 'End', WIDTH), splitLimits('width', WIDTH).max);
  assert.equal(keyboardSplit('width', 500, 'Tab', WIDTH), null);
  assert.equal(keyboardSplit('width', 500, 'ArrowDown', WIDTH), null, 'vertical arrows do nothing on a vertical divider');
});

test('keyboard steps on the height axis use the vertical arrows', () => {
  assert.equal(keyboardSplit('height', 300, 'ArrowDown', HEIGHT), 300 + KEY_STEP_PX);
  assert.equal(keyboardSplit('height', 300, 'ArrowUp', HEIGHT), 300 - KEY_STEP_PX);
  assert.equal(keyboardSplit('height', 300, 'ArrowLeft', HEIGHT), null);
  assert.equal(keyboardSplit('height', 300, 'Home', HEIGHT), SPLITS.height.minList);
  assert.equal(keyboardSplit('height', 300, 'End', HEIGHT), splitLimits('height', HEIGHT).max);
});

test('a stored fraction is always valid, even in a workspace smaller than the list minimum', () => {
  for (const axis of ['width', 'height']) {
    for (const total of [1, 100, 300, 5000]) {
      for (const px of [0, 50, 4000, Number.NaN]) {
        const fraction = pxToFraction(axis, px, total);
        assert.notEqual(parseFraction(fraction), null, `${axis} ${total} ${px} -> ${fraction}`);
      }
    }
  }
  assert.equal(pxToFraction('width', 900, 300), 0.9999);
});
