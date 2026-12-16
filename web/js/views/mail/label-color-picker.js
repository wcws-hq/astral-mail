/**
 * The color choice for a label: the twelve palette colors as a radio group and a box for a custom hex color. Used by the
 * "Create new label" form of the label menu and by the color popover of Settings, Labels.
 */
import { $, $$, html } from '../../core/dom.js';
import { LABEL_PALETTE, labelStyle, normalizeHex, paletteEntry } from '../../core/label-colors.js';
import { cssRect, viewportSize } from '../../core/ui-scale.js';
import { iconize } from '../../core/icons.js';

/** The picker markup for `value` (any stored color). `idPrefix` keeps ids unique when two pickers are on the page. */
export function colorPickerMarkup(value, idPrefix) {
  const current = normalizeHex(value);
  const known = paletteEntry(current);
  return html`<div class="lbl-colors" role="radiogroup" aria-label="Label color">
    ${LABEL_PALETTE.map((color) => html`<button type="button" class="lbl-pick" role="radio" aria-checked="${color.hex === current}" tabindex="${color.hex === current || (!known && color === LABEL_PALETTE[0]) ? 0 : -1}" data-hex="${color.hex}" aria-label="${color.name}" title="${color.name}" style="${labelStyle(color.hex)}"></button>`)}
  </div>
  <div class="lbl-hex"><label for="${idPrefix}Hex">Custom color</label><span class="lbl-hex-box"><span class="lbl-dot" data-hex-preview style="${labelStyle(current)}" aria-hidden="true"></span><input id="${idPrefix}Hex" class="text-field" type="text" maxlength="7" spellcheck="false" autocomplete="off" placeholder="#3b82f6" value="${known ? '' : current}" data-hex-input aria-describedby="${idPrefix}HexError"></span><span class="field-error" id="${idPrefix}HexError" role="alert" hidden>Use a color such as #3b82f6.</span></div>`;
}

/**
 * Wires the picker inside `root`. `onPick(hex)` runs for every valid choice (a swatch or a typed hex color).
 * @returns {() => void} removes the listeners
 */
export function bindColorPicker(root, onPick) {
  const picks = () => $$('.lbl-pick', root);
  const show = (hex) => {
    for (const button of picks()) {
      const on = button.dataset.hex === hex;
      button.setAttribute('aria-checked', String(on));
      button.tabIndex = on ? 0 : -1;
    }
    if (!picks().some((button) => button.tabIndex === 0)) picks()[0]?.setAttribute('tabindex', '0');
    $('[data-hex-preview]', root)?.setAttribute('style', labelStyle(hex));
  };
  const onClick = (event) => {
    const button = event.target instanceof Element ? event.target.closest('.lbl-pick') : null;
    if (!button) return;
    const input = $('[data-hex-input]', root);
    if (input) input.value = '';
    $('.field-error', root)?.setAttribute('hidden', '');
    show(button.dataset.hex);
    onPick(button.dataset.hex);
  };
  const onKey = (event) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    const group = event.target instanceof Element ? event.target.closest('.lbl-colors') : null;
    if (step === undefined || !group) return;
    const buttons = picks();
    const index = buttons.indexOf(document.activeElement);
    if (index < 0) return;
    event.preventDefault();
    event.stopPropagation();
    const next = buttons[(index + step + buttons.length) % buttons.length];
    if (!next) return;
    next.focus();
    next.click();
  };
  const onInput = (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.matches('[data-hex-input]')) return;
    const hex = normalizeHex(input.value);
    const error = $('.field-error', root);
    if (input.value.trim() === '') {
      error?.setAttribute('hidden', '');
      input.removeAttribute('aria-invalid');
      return;
    }
    if (hex === '') {
      input.setAttribute('aria-invalid', 'true');
      error?.removeAttribute('hidden');
      return;
    }
    input.removeAttribute('aria-invalid');
    error?.setAttribute('hidden', '');
    show(hex);
    onPick(hex);
  };
  root.addEventListener('click', onClick);
  root.addEventListener('keydown', onKey);
  root.addEventListener('input', onInput);
  return () => {
    root.removeEventListener('click', onClick);
    root.removeEventListener('keydown', onKey);
    root.removeEventListener('input', onInput);
  };
}

const POPOVER_ID = 'labelColorPopover';

/**
 * A small popover with the picker, for the swatch of a label row in Settings. Choosing a color calls `onPick` and keeps
 * the popover open so the custom box can be used; Escape, a click outside or the Done button close it.
 */
export function openColorPopover(anchor, value, onPick) {
  document.getElementById(POPOVER_ID)?.dispatchEvent(new Event('lbl:close'));
  const popover = document.createElement('div');
  popover.className = 'menu-popover lbl-color-popover';
  popover.id = POPOVER_ID;
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', 'Label color');
  popover.innerHTML = String(html`${colorPickerMarkup(value, 'lblPop')}<div class="lbl-pop-foot"><button type="button" class="btn small" data-done>Done</button></div>`);
  document.body.appendChild(popover);
  iconize(popover);
  const rect = cssRect(anchor);
  const view = viewportSize();
  const left = Math.min(Math.max(8, rect.left), view.width - popover.offsetWidth - 8);
  const below = rect.bottom + 6;
  popover.style.left = `${left}px`;
  popover.style.top = `${below + popover.offsetHeight > view.height - 8 ? Math.max(8, rect.top - popover.offsetHeight - 6) : below}px`;
  const unbind = bindColorPicker(popover, onPick);
  let closed = false;
  const close = (restore) => {
    if (closed) return;
    closed = true;
    unbind();
    document.removeEventListener('pointerdown', onOutside, true);
    popover.remove();
    if (restore) anchor.focus();
  };
  const onOutside = (event) => {
    if (!popover.contains(event.target) && !anchor.contains(event.target)) close(false);
  };
  popover.addEventListener('lbl:close', () => close(false));
  popover.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('[data-done]')) close(true);
  });
  popover.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }
  });
  document.addEventListener('pointerdown', onOutside, true);
  ($('.lbl-pick[tabindex="0"]', popover) ?? $('.lbl-pick', popover))?.focus();
}
