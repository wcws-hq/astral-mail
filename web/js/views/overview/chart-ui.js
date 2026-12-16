/**
 * Pointer and keyboard behaviour of the volume chart. The chart markup (chart-svg.js) is replaced when the page
 * resizes, so everything is delegated from the card that holds it: a plain-text tooltip on hover and focus, and
 * arrow keys that move between days (one tab stop for the whole chart).
 */
import { on } from '../../core/dom.js';
import { cssRect } from '../../core/ui-scale.js';

const TIP_OFFSET = 10;

function tipFor(point) {
  return point.closest('[data-chart-host]')?.querySelector('.ov-tip') ?? null;
}

function showTip(point) {
  const tip = tipFor(point);
  const host = point.closest('[data-chart-host]');
  if (!tip || !host) return;
  const title = document.createElement('b');
  title.textContent = point.dataset.tipTitle ?? '';
  const body = document.createElement('span');
  body.textContent = point.dataset.tipBody ?? '';
  tip.replaceChildren(title, body);
  tip.hidden = false;
  const hostBox = cssRect(host);
  const hit = cssRect(point.querySelector('.ov-hit') ?? point);
  const center = hit.left - hostBox.left + hit.width / 2;
  const half = tip.offsetWidth / 2;
  const left = Math.min(Math.max(center, half), Math.max(half, hostBox.width - half));
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.max(0, Math.round(hit.top - hostBox.top - tip.offsetHeight - TIP_OFFSET))}px`;
}

function hideTips(root) {
  for (const tip of root.querySelectorAll('.ov-tip')) tip.hidden = true;
}

/** Moves the single tab stop to `point` and focuses it. */
function moveTo(point, points) {
  for (const other of points) other.tabIndex = -1;
  point.tabIndex = 0;
  point.focus();
}

/**
 * @param {HTMLElement} card element that holds the chart host
 * @returns {() => void} removes the listeners
 */
export function attachChartInteractions(card) {
  const offs = [
    on(card, 'pointerover', '.ov-point', (_event, point) => {
      showTip(point);
    }),
    on(card, 'pointerout', '.ov-point', () => {
      if (!card.querySelector('.ov-point:focus-visible')) hideTips(card);
    }),
    on(card, 'focusin', '.ov-point', (_event, point) => {
      showTip(point);
    }),
    on(card, 'focusout', '.ov-point', () => {
      hideTips(card);
    }),
    on(card, 'keydown', '.ov-point', (event, point) => {
      const points = [...card.querySelectorAll('.ov-point')];
      const index = points.indexOf(point);
      const target = { ArrowLeft: points[index - 1], ArrowRight: points[index + 1], Home: points[0], End: points.at(-1) }[event.key];
      if (event.key === 'Escape') {
        hideTips(card);
        return;
      }
      if (!(event.key in { ArrowLeft: 1, ArrowRight: 1, Home: 1, End: 1 })) return;
      event.preventDefault();
      if (target) moveTo(target, points);
    }),
  ];
  return () => {
    for (const off of offs) off();
  };
}
