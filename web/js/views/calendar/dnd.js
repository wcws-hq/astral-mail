/**
 * Drag and drop rescheduling. Month view uses the browser's drag events (mouse); the hour grid uses pointer
 * events for moving (days and time) and resizing (duration). The result goes to SOGo's adjust action.
 */
import { cssRect, screenToCss } from '../../core/ui-scale.js';
import { HOUR_PX, SNAP_MINUTES } from './time-grid.js';
import { dayOfWall, diffDays, parseDay } from './dates.js';
import { dragDeltas } from './layout.js';

const DRAG_THRESHOLD_PX = 5;

/**
 * Attaches drag handlers inside `root`.
 * @param {HTMLElement} root element containing the grid (events are delegated, so re-rendering is fine)
 * @param {{find: (key: string) => object|undefined, move: (event: object, deltas: {days: number, start: number, duration: number}) => Promise<void>}} handlers
 * @returns {() => void} removes the handlers
 */
export function attachDnd(root, { find, move }) {
  let dragKey = null;
  let suppressClick = false;

  const onDragStart = (event) => {
    const chip = event.target instanceof Element ? event.target.closest('.calendar-event-chip[draggable="true"]') : null;
    if (!chip) return;
    dragKey = chip.dataset.open;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', dragKey);
  };
  const cellOf = (event) => (event.target instanceof Element ? event.target.closest('[data-cell]') : null);
  const onDragOver = (event) => {
    const cell = cellOf(event);
    if (!cell || !dragKey) return;
    event.preventDefault();
    for (const other of root.querySelectorAll('.drop-target')) other.classList.remove('drop-target');
    cell.classList.add('drop-target');
  };
  const onDragEnd = () => {
    dragKey = null;
    for (const other of root.querySelectorAll('.drop-target')) other.classList.remove('drop-target');
  };
  const onDrop = (event) => {
    const cell = cellOf(event);
    const source = dragKey ? find(dragKey) : undefined;
    onDragEnd();
    if (!cell || !source) return;
    event.preventDefault();
    const target = parseDay(cell.dataset.cell);
    const days = diffDays(dayOfWall(source.startWall), target);
    if (days !== 0) void move(source, { days, start: 0, duration: 0 });
  };

  const onPointerDown = (event) => {
    if (event.button !== 0 || !(event.target instanceof Element)) return;
    const block = event.target.closest('.tg-block[data-movable="true"]');
    if (!block) return;
    const resizing = Boolean(event.target.closest('[data-resize]'));
    const column = block.closest('.tg-col');
    const columns = block.closest('.tg-body').querySelectorAll('.tg-col');
    const columnWidth = cssRect(column).width;
    const startX = event.clientX;
    const startY = event.clientY;
    const baseHeight = cssRect(block).height;
    let dragging = false;
    let deltas = { days: 0, minutes: 0 };

    const onMove = (moveEvent) => {
      const dx = screenToCss(moveEvent.clientX - startX);
      const dy = screenToCss(moveEvent.clientY - startY);
      if (!dragging && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      dragging = true;
      deltas = dragDeltas({ dx: resizing ? 0 : dx, dy, columnWidth, hourPx: HOUR_PX, snapMinutes: SNAP_MINUTES });
      const maxDays = columns.length - 1;
      const index = [...columns].indexOf(column);
      deltas.days = Math.max(-index, Math.min(deltas.days, maxDays - index));
      block.classList.add('dragging');
      if (resizing) block.style.height = `${Math.max(baseHeight + (deltas.minutes / 60) * HOUR_PX, (SNAP_MINUTES / 60) * HOUR_PX)}px`;
      else block.style.transform = `translate(${deltas.days * columnWidth}px, ${(deltas.minutes / 60) * HOUR_PX}px)`;
    };
    const onUp = () => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onUp);
      if (!dragging) return;
      suppressClick = true;
      window.setTimeout(() => {
        suppressClick = false;
      }, 0);
      block.classList.remove('dragging');
      block.style.transform = '';
      block.style.height = '';
      const source = find(block.dataset.open);
      if (!source || (deltas.days === 0 && deltas.minutes === 0)) return;
      void move(source, resizing ? { days: 0, start: 0, duration: deltas.minutes } : { days: deltas.days, start: deltas.minutes, duration: 0 });
    };
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onUp);
    if (resizing) event.stopPropagation();
  };
  const onClickCapture = (event) => {
    if (suppressClick) {
      event.stopPropagation();
      event.preventDefault();
    }
  };

  root.addEventListener('dragstart', onDragStart);
  root.addEventListener('dragover', onDragOver);
  root.addEventListener('dragend', onDragEnd);
  root.addEventListener('drop', onDrop);
  root.addEventListener('pointerdown', onPointerDown);
  root.addEventListener('click', onClickCapture, true);
  return () => {
    root.removeEventListener('dragstart', onDragStart);
    root.removeEventListener('dragover', onDragOver);
    root.removeEventListener('dragend', onDragEnd);
    root.removeEventListener('drop', onDrop);
    root.removeEventListener('pointerdown', onPointerDown);
    root.removeEventListener('click', onClickCapture, true);
  };
}

