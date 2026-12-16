/** A small popover menu anchored to a button, used for the per-calendar and per-address-book actions. */
import { esc } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { cssRect, viewportSize } from '../../core/ui-scale.js';

const MENU_ID = 'davMenu';
const EDGE_GAP = 8;

/** Closes the open menu, if any. */
function closeMenu() {
  document.getElementById(MENU_ID)?.remove();
}

/**
 * Opens a menu below an anchor element. Items are {label, icon?, danger?, disabled?, separator?, onSelect}.
 * The menu closes on selection, outside click, Escape or scroll of the page.
 * @param {HTMLElement} anchor
 * @param {Array<{label?: string, icon?: string, danger?: boolean, disabled?: boolean, separator?: boolean, onSelect?: () => void}>} items
 */
export function openMenu(anchor, items) {
  closeMenu();
  const menu = document.createElement('div');
  menu.className = 'menu-popover dav-menu';
  menu.id = MENU_ID;
  menu.setAttribute('role', 'menu');
  menu.innerHTML = items
    .map((item, index) =>
      item.separator
        ? '<div class="sidebar-link-sep" role="separator"></div>'
        : `<button type="button" role="menuitem" data-index="${index}" class="${item.danger ? 'danger-item' : ''}" ${item.disabled ? 'disabled' : ''}>${item.icon ? `<span data-icon="${esc(item.icon)}"></span>` : ''}${esc(item.label)}</button>`,
    )
    .join('');
  document.body.appendChild(menu);
  iconize(menu);
  const rect = cssRect(anchor);
  const view = viewportSize();
  const width = menu.offsetWidth;
  const left = Math.min(Math.max(rect.right - width, EDGE_GAP), view.width - width - EDGE_GAP);
  const top = rect.bottom + EDGE_GAP / 2;
  menu.style.left = `${left}px`;
  menu.style.top = `${Math.min(top, view.height - menu.offsetHeight - EDGE_GAP)}px`;

  const teardown = () => {
    closeMenu();
    document.removeEventListener('click', dismiss, true);
    document.removeEventListener('keydown', dismiss, true);
    window.removeEventListener('resize', teardown);
  };
  function dismiss(event) {
    if (event.type === 'keydown' && event.key !== 'Escape') return;
    if (event.type === 'click' && menu.contains(event.target)) return;
    teardown();
  }
  menu.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('[data-index]') : null;
    if (!button) return;
    teardown();
    items[Number(button.dataset.index)].onSelect?.();
  });
  window.setTimeout(() => {
    document.addEventListener('click', dismiss, true);
    document.addEventListener('keydown', dismiss, true);
    window.addEventListener('resize', teardown);
  }, 0);
  menu.querySelector('button:not([disabled])')?.focus();
}
