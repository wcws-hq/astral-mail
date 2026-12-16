/** DOM-free chart math: scales, ticks, label thinning and SVG path strings. Every function is pure. */

const STEP_MULTIPLES = [1, 2, 5, 10];
const DEFAULT_TICKS = 4;
const PRECISION = 100;

/** Rounds to two decimals so path strings stay short and stable. */
export function round(value) {
  return Math.round(value * PRECISION) / PRECISION;
}

/**
 * Axis for whole-number data: a "nice" step (1, 2, 5 times a power of ten) and the ticks from 0 up to the first
 * multiple of the step at or above `max`. Empty or all-zero data gives the axis 0 to 1 so charts still draw.
 * @param {number} max largest value in the data
 * @param {number} [targetTicks] about how many intervals to aim for
 * @returns {{max: number, step: number, ticks: number[]}}
 */
export function niceScale(max, targetTicks = DEFAULT_TICKS) {
  const top = Number.isFinite(max) && max > 0 ? max : 0;
  if (top === 0) return { max: 1, step: 1, ticks: [0, 1] };
  const raw = top / Math.max(1, targetTicks);
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const multiple = STEP_MULTIPLES.find((candidate) => candidate * magnitude >= raw) ?? 10;
  const step = Math.max(1, multiple * magnitude);
  const ceiling = Math.ceil(top / step) * step;
  const ticks = [];
  for (let value = 0; value <= ceiling; value += step) ticks.push(value);
  return { max: ceiling, step, ticks };
}

/** Maps a value from a domain to a range (both [a, b]); a flat domain maps to the range start. */
export function linearScale([d0, d1], [r0, r1]) {
  const span = d1 - d0;
  return (value) => (span === 0 ? r0 : r0 + ((value - d0) / span) * (r1 - r0));
}

/**
 * Evenly spaced bands across a width. `gap` is the share of each band left empty (0 to 1).
 * @returns {{band: number, bar: number, x: (index: number) => number}} x() gives the left edge of the bar in a band
 */
export function bandLayout(count, width, gap = 0.3) {
  const band = count > 0 ? width / count : 0;
  const bar = band * (1 - gap);
  return { band, bar, x: (index) => band * index + (band - bar) / 2 };
}

/**
 * Indexes of the labels to draw along an axis so none overlap: every `stride`-th band counted back from the last one
 * (the most recent day is always labelled), where the stride is the smallest that leaves `minGap` pixels.
 */
export function labelIndexes(count, band, minGap) {
  if (count <= 0) return [];
  const stride = Math.max(1, Math.ceil(minGap / Math.max(band, 1)));
  const out = [];
  for (let index = count - 1; index >= 0; index -= stride) out.unshift(index);
  return out;
}

/** "M x y L x y ..." through the points. */
export function linePath(points) {
  return points.map(([x, y], index) => `${index === 0 ? 'M' : 'L'}${round(x)} ${round(y)}`).join(' ');
}

/** A closed area between a line and a baseline, for filled series. */
export function areaPath(points, baseline) {
  if (points.length === 0) return '';
  const first = points[0];
  const last = points[points.length - 1];
  return `${linePath(points)} L${round(last[0])} ${round(baseline)} L${round(first[0])} ${round(baseline)} Z`;
}

/**
 * A bar with rounded top corners and a square base (so stacked segments meet cleanly). The radius shrinks for bars
 * that are short or narrow. Height 0 gives an empty string.
 */
export function barPath(x, y, width, height, radius = 3) {
  if (width <= 0 || height <= 0) return '';
  const r = Math.min(radius, width / 2, height);
  const right = x + width;
  const bottom = y + height;
  return `M${round(x)} ${round(bottom)} V${round(y + r)} Q${round(x)} ${round(y)} ${round(x + r)} ${round(y)} H${round(right - r)} Q${round(right)} ${round(y)} ${round(right)} ${round(y + r)} V${round(bottom)} Z`;
}

/** A plain rectangle path, for stacked segments below the top one. */
export function rectPath(x, y, width, height) {
  if (width <= 0 || height <= 0) return '';
  return `M${round(x)} ${round(y)} H${round(x + width)} V${round(y + height)} H${round(x)} Z`;
}
