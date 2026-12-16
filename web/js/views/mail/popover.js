/**
 * The menu that opens above a composer button (Snippets, Signature): placed next to the button, kept inside the window,
 * closed by Escape, Tab or a click outside, with the arrow keys moving between its buttons. The caret and selection stay
 * in the editor while the button is pressed.
 */
import { $$ } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { cssRect, viewportSize } from '../../core/ui-scale.js';

const GAP = 6;
const EDGE = 8;

/**
 * @param {{button: HTMLButtonElement, id: string, label: string, className: string, markup: () => unknown, onChoose: (target: HTMLButtonElement) => void}} options
 *   `markup` gives the menu's content (html``) each time it opens; every <button> in it is a menu item, and `onChoose`
 *   is called with the one that was chosen, after the menu has closed.
 * @returns {() => void} cleanup
 */
export function mountPopoverButton({ button, id, label, className, markup, onChoose }) {
  const close = () => {
    document.getElementById(id)?.remove();
    button.setAttribute('aria-expanded', 'false');
  };

  function open() {
    close();
    const popover = document.createElement('div');
    popover.className = `menu-popover ${className}`;
    popover.id = id;
    popover.setAttribute('role', 'menu');
    popover.setAttribute('aria-label', label);
    popover.innerHTML = String(markup());
    document.body.appendChild(popover);
    iconize(popover);
    button.setAttribute('aria-expanded', 'true');
    const rect = cssRect(button);
    const view = viewportSize();
    const width = popover.offsetWidth;
    const above = rect.top - popover.offsetHeight - GAP;
    popover.style.left = `${Math.min(Math.max(EDGE, rect.left), view.width - width - EDGE)}px`;
    popover.style.top = `${above >= EDGE ? above : Math.min(rect.bottom + GAP, view.height - popover.offsetHeight - EDGE)}px`;

    const items = () => $$('button', popover);
    const dismiss = (refocus) => {
      popover.remove();
      document.removeEventListener('click', onOutside, true);
      button.setAttribute('aria-expanded', 'false');
      if (refocus) button.focus();
    };
    const onOutside = (event) => {
      if (!popover.contains(event.target) && event.target !== button && !button.contains(event.target)) dismiss(false);
    };
    popover.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target.closest('button') : null;
      if (!target) return;
      dismiss(false);
      onChoose(target);
    });
    popover.addEventListener('keydown', (event) => {
      const list = items();
      const index = list.indexOf(document.activeElement);
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        dismiss(true);
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        list[(index + 1) % list.length]?.focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        list[(index - 1 + list.length) % list.length]?.focus();
      } else if (event.key === 'Tab') {
        dismiss(false);
      }
    });
    window.setTimeout(() => document.addEventListener('click', onOutside, true), 0);
    items()[0]?.focus();
    new MutationObserver((records, observer) => {
      if (popover.isConnected) return;
      document.removeEventListener('click', onOutside, true);
      observer.disconnect();
    }).observe(document.body, { childList: true });
  }

  const keepSelection = (event) => event.preventDefault();
  const toggle = () => {
    if (document.getElementById(id)) close();
    else open();
  };
  button.addEventListener('mousedown', keepSelection);
  button.addEventListener('click', toggle);
  return () => {
    button.removeEventListener('mousedown', keepSelection);
    button.removeEventListener('click', toggle);
    close();
  };
}
