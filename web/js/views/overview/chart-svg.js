/**
 * Hand-built SVG for the main chart: messages per day as stacked bars, still-unread on top in the accent colour and
 * the rest in a neutral step. Returns markup strings; sizing is the caller's job (it passes the pixel width).
 * Every day is a keyboard-focusable point (one tab stop, arrow keys move) with a plain-text description.
 */
import { esc } from '../../core/dom.js';
import { busiestDay } from './aggregate.js';
import { barPath, bandLayout, labelIndexes, linearScale, niceScale, rectPath, round } from './chart-math.js';
import { plural } from './highlights.js';

const MARGIN = { top: 8, right: 12, bottom: 24, left: 34 };
const LABEL_GAP = 58;
const MIN_PLOT_WIDTH = 120;

/** What a day says to a screen reader and in the tooltip. */
export function describeDay(bucket, formatDayLong) {
  const day = formatDayLong(bucket.date);
  if (bucket.total === 0) return `${day}: no messages`;
  return `${day}: ${plural(bucket.total, 'message')}, ${bucket.unread} still unread`;
}

/** One sentence that stands in for the chart. */
export function volumeSummary(buckets, formatDayLong) {
  if (buckets.length === 0) return 'No days to show.';
  const total = buckets.reduce((sum, bucket) => sum + bucket.total, 0);
  const unread = buckets.reduce((sum, bucket) => sum + bucket.unread, 0);
  const first = formatDayLong(buckets[0].date);
  const last = formatDayLong(buckets[buckets.length - 1].date);
  const span = `Messages received per day in your inbox, ${first} to ${last}.`;
  if (total === 0) return `${span} There are no messages in this period.`;
  const busiest = busiestDay(buckets);
  const peak = busiest ? ` The busiest day was ${formatDayLong(busiest.date)} with ${plural(busiest.total, 'message')}.` : '';
  return `${span} ${plural(total, 'message')} in total, ${unread} still unread.${peak}`;
}

/**
 * @param {ReturnType<typeof import('./aggregate.js').bucketDays>} buckets
 * @param {{width: number, height: number, formatDay: (date: Date) => string, formatDayLong: (date: Date) => string}} options
 */
export function volumeChart(buckets, { width, height, formatDay, formatDayLong }) {
  const plotWidth = Math.max(MIN_PLOT_WIDTH, width - MARGIN.left - MARGIN.right);
  const w = plotWidth + MARGIN.left + MARGIN.right;
  const baseline = height - MARGIN.bottom;
  const scale = niceScale(Math.max(0, ...buckets.map((bucket) => bucket.total)));
  const y = linearScale([0, scale.max], [baseline, MARGIN.top]);
  const layout = bandLayout(buckets.length, plotWidth, 0.34);

  const grid = scale.ticks
    .map((tick) => {
      const at = round(y(tick));
      return `<line class="ov-grid${tick === 0 ? ' base' : ''}" x1="${MARGIN.left}" x2="${round(MARGIN.left + plotWidth)}" y1="${at}" y2="${at}"/><text class="ov-axis" x="${MARGIN.left - 8}" y="${round(at + 4)}" text-anchor="end">${tick}</text>`;
    })
    .join('');

  const points = buckets
    .map((bucket, index) => {
      const left = MARGIN.left + layout.x(index);
      const readTop = y(bucket.read);
      const topOfStack = y(bucket.total);
      const readHeight = baseline - readTop;
      const unreadHeight = readTop - topOfStack;
      const read = bucket.unread > 0 ? rectPath(left, readTop, layout.bar, readHeight) : barPath(left, readTop, layout.bar, readHeight, 3);
      const unread = barPath(left, topOfStack, layout.bar, unreadHeight, 3);
      const label = describeDay(bucket, formatDayLong);
      const body = bucket.total === 0 ? 'No messages' : `${plural(bucket.total, 'message')} received, ${bucket.unread} still unread`;
      return `<g class="ov-point" tabindex="${index === buckets.length - 1 ? 0 : -1}" role="img" aria-label="${esc(label)}" data-tip-title="${esc(formatDayLong(bucket.date))}" data-tip-body="${esc(body)}"><rect class="ov-hit" x="${round(MARGIN.left + layout.band * index)}" y="${MARGIN.top}" width="${round(layout.band)}" height="${round(baseline - MARGIN.top)}"/>${read ? `<path class="ov-read" d="${read}"/>` : ''}${unread ? `<path class="ov-unread" d="${unread}"/>` : ''}</g>`;
    })
    .join('');

  const ticks = labelIndexes(buckets.length, layout.band, LABEL_GAP)
    .map((index) => `<text class="ov-axis" x="${round(MARGIN.left + layout.band * index + layout.band / 2)}" y="${height - 6}" text-anchor="middle">${esc(formatDay(buckets[index].date))}</text>`)
    .join('');

  return `<svg class="ov-chart" style="font-family:var(--font-mono)" viewBox="0 0 ${w} ${height}" width="${w}" height="${height}" role="group" aria-label="${esc(volumeSummary(buckets, formatDayLong))}">${grid}${points}${ticks}</svg>`;
}
