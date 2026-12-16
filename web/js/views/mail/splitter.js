/**
 * Draggable divider between the message list card and the preview card (.pane-divider inside .mail-workspace).
 * With the reading pane on the right it moves the list width (--list-width), with the pane below it moves the list
 * height (--list-height); with the pane off the divider is hidden. Pointer events with pointer capture (so dragging
 * over the sandboxed message iframe keeps working), keyboard support and double click to reset. The size is saved as
 * a fraction of the workspace (core/layout-prefs.js, core/layout-store.js): kept in this browser at once and in the
 * user's SOGo settings shortly after the drag ends.
 */
import { $ } from '../../core/dom.js';
import { SPLITS, clampSplit, keyboardSplit, pxToFraction, splitLimits, splitToPx } from '../../core/layout-prefs.js';
import { currentLayout, flushLayout, setLayout, subscribeLayout } from '../../core/layout-store.js';
import { cssRect, screenToCss } from '../../core/ui-scale.js';

const AXIS_FOR_PANE = { right: 'width', below: 'height' };

/**
 * @param {HTMLElement} workspace the .mail-workspace element that contains a .pane-divider
 * @returns {() => void} cleanup
 */
export function mountSplitter(workspace) {
  const divider = $('.pane-divider', workspace);
  if (!divider) return () => undefined;
  let axis = null;
  let size = 0;
  let drag = null;
  const total = () => {
    const rect = cssRect(workspace);
    return axis === 'height' ? rect.height : rect.width;
  };

  function apply(px) {
    const space = total();
    const { min, max } = splitLimits(axis, space);
    size = clampSplit(axis, px, space);
    workspace.style.setProperty(axis === 'height' ? '--list-height' : '--list-width', `${size}px`);
    divider.setAttribute('aria-valuemin', String(min));
    divider.setAttribute('aria-valuemax', String(max));
    divider.setAttribute('aria-valuenow', String(size));
    divider.setAttribute('aria-valuetext', `Message list is ${size} pixels ${axis === 'height' ? 'tall' : 'wide'}`);
  }

  function orient() {
    axis = AXIS_FOR_PANE[currentLayout().pane] ?? null;
    divider.setAttribute('aria-orientation', axis === 'height' ? 'horizontal' : 'vertical');
    if (axis) apply(splitToPx(axis, currentLayout()[SPLITS[axis].key], total()));
  }

  const place = () => {
    if (axis) apply(splitToPx(axis, currentLayout()[SPLITS[axis].key], total()));
  };
  orient();

  const coordinate = (event) => screenToCss(axis === 'height' ? event.clientY : event.clientX);
  const choose = () => setLayout({ [SPLITS[axis].key]: pxToFraction(axis, size, total()) });

  const onDown = (event) => {
    if (event.button !== 0 || !axis) return;
    event.preventDefault();
    divider.setPointerCapture(event.pointerId);
    drag = { start: coordinate(event), size, id: event.pointerId };
    workspace.classList.add('is-resizing');
    document.body.classList.add('is-resizing-panes');
    document.body.classList.toggle('is-resizing-rows', axis === 'height');
  };
  const onMove = (event) => {
    if (drag && event.pointerId === drag.id) apply(drag.size + coordinate(event) - drag.start);
  };
  const onEnd = (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const moved = size !== drag.size;
    drag = null;
    workspace.classList.remove('is-resizing');
    document.body.classList.remove('is-resizing-panes', 'is-resizing-rows');
    if (moved) choose();
  };
  const onKey = (event) => {
    if (!axis) return;
    const next = keyboardSplit(axis, size, event.key, total());
    if (next === null) return;
    event.preventDefault();
    if (next === size) return;
    apply(next);
    choose();
  };
  const onReset = () => {
    if (!axis) return;
    apply(splitToPx(axis, SPLITS[axis].fallback, total()));
    choose();
  };

  divider.addEventListener('pointerdown', onDown);
  divider.addEventListener('pointermove', onMove);
  divider.addEventListener('pointerup', onEnd);
  divider.addEventListener('pointercancel', onEnd);
  divider.addEventListener('keydown', onKey);
  divider.addEventListener('dblclick', onReset);
  const observer = new ResizeObserver(place);
  observer.observe(workspace);
  const unsubscribe = subscribeLayout((next, previous) => {
    if (next.pane !== previous.pane) orient();
  });

  return () => {
    observer.disconnect();
    unsubscribe();
    document.body.classList.remove('is-resizing-panes', 'is-resizing-rows');
    void flushLayout();
  };
}
