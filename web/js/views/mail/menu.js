/** Small anchored popup menu used by folder, message and filter actions. */
import { esc } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { cssRect, viewportSize } from '../../core/ui-scale.js';

const MENU_ID = 'mailMenu';
const GAP = 6;
const EDGE = 8;

function closeMenu() {
  document.getElementById(MENU_ID)?.remove();
}

/**
 * Opens a menu below `anchor`. Each item is {label, icon?, onSelect(), danger?, disabled?, checked?, popup?} or the string 'divider'.
 * `popup` ('dialog' or 'menu') marks an item that opens something more: it gets an arrow and opens on the Right arrow key too.
 * Arrow keys move, Enter or Space selects, Escape and outside clicks close it.
 */
export function openMenu(anchor, items) {
  closeMenu();
  const menu = document.createElement('div');
  menu.className = 'menu-popover mail-menu';
  menu.id = MENU_ID;
  menu.setAttribute('role', 'menu');
  const actions = [];
  for (const item of items) {
    if (item === 'divider') {
      menu.insertAdjacentHTML('beforeend', '<div class="menu-divider" role="separator"></div>');
      continue;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('role', item.checked === undefined ? 'menuitem' : 'menuitemcheckbox');
    if (item.checked !== undefined) button.setAttribute('aria-checked', String(item.checked));
    button.disabled = Boolean(item.disabled);
    if (item.danger) button.classList.add('danger-item');
    if (item.popup) button.setAttribute('aria-haspopup', item.popup);
    button.innerHTML = `<span ${item.icon ? `data-icon="${esc(item.icon)}"` : 'class="icon"'}></span><span class="menu-label">${esc(item.label)}</span>${item.checked ? '<span data-icon="check" class="sm menu-check"></span>' : ''}${item.popup ? '<span data-icon="chevron-right" class="xs menu-more"></span>' : ''}`;
    button.addEventListener('click', () => {
      closeMenu();
      void item.onSelect();
    });
    menu.appendChild(button);
    actions.push(button);
  }
  document.body.appendChild(menu);
  iconize(menu);
  const rect = cssRect(anchor);
  const view = viewportSize();
  const width = menu.offsetWidth;
  const left = Math.min(Math.max(EDGE, rect.left), view.width - width - EDGE);
  const below = rect.bottom + GAP;
  const top = below + menu.offsetHeight > view.height - EDGE ? Math.max(EDGE, rect.top - menu.offsetHeight - GAP) : below;
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;

  const enabled = () => actions.filter((button) => !button.disabled);
  const onKey = (event) => {
    const list = enabled();
    const index = list.indexOf(document.activeElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu();
      anchor.focus();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      list[(index + 1) % list.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      list[(index - 1 + list.length) % list.length]?.focus();
    } else if (event.key === 'ArrowRight' && document.activeElement?.hasAttribute('aria-haspopup')) {
      event.preventDefault();
      document.activeElement.click();
    }
  };
  const onOutside = (event) => {
    if (!menu.contains(event.target)) closeMenu();
  };
  menu.addEventListener('keydown', onKey);
  window.setTimeout(() => {
    // A menu closed before this runs (a key command picks its entry at once) must not leave a listener that closes the next menu.
    if (menu.isConnected) document.addEventListener('click', onOutside, { once: true });
  }, 0);
  new MutationObserver((records, observer) => {
    if (!menu.isConnected) {
      document.removeEventListener('click', onOutside);
      observer.disconnect();
    }
  }).observe(document.body, { childList: true });
  enabled()[0]?.focus();
  return menu;
}
