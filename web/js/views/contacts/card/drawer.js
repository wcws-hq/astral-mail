/**
 * The shell of the contact card: a panel on the right of wide screens and a sheet from the bottom of narrow ones
 * (the layout is in css/contact-card.css). It is a modal dialog: focus moves into it and stays there, Escape or the
 * scrim closes it, and focus goes back to what opened it. It lives in #modalRoot, so the keyboard shortcuts and the
 * other overlays treat it like a dialog.
 */
import { $, $$ } from '../../../core/dom.js';
import { iconize } from '../../../core/icons.js';

const FOCUSABLE = 'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

const SCAFFOLD = `
  <div class="cc-scrim" data-act="close"></div>
  <aside class="cc-panel" role="dialog" aria-modal="true" aria-labelledby="ccTitle" tabindex="-1">
    <div class="cc-grab" aria-hidden="true"></div>
    <button type="button" class="icon-button cc-close" data-act="close" aria-label="Close contact card"><span data-icon="x"></span></button>
    <div class="cc-scroll">
      <header class="cc-head" data-region="head"></header>
      <section class="cc-section" aria-labelledby="ccMailTitle"><h3 id="ccMailTitle"><span data-icon="mail"></span> Mail</h3><div data-region="mail"></div></section>
      <section class="cc-section" aria-labelledby="ccFilesTitle"><h3 id="ccFilesTitle"><span data-icon="paperclip"></span> Files</h3><div data-region="files"></div></section>
      <section class="cc-section" aria-labelledby="ccMeetingsTitle"><h3 id="ccMeetingsTitle"><span data-icon="calendar"></span> Meetings</h3><div data-region="meetings"></div></section>
      <section class="cc-section" aria-labelledby="ccNotesTitle"><h3 id="ccNotesTitle"><span data-icon="edit"></span> Notes</h3><div data-region="notes"></div></section>
      <p class="cc-privacy"><span data-icon="lock"></span><span>Mail, files and meetings are worked out in your browser from your own mailbox and calendar. Nothing is sent to anyone else.</span></p>
    </div>
  </aside>`;

let current = null;

/** True while a regular dialog (the contact editor, say) is open above the card; that dialog owns the keyboard then. */
const dialogOnTop = () => $('#modalRoot .modal-backdrop') !== null;

/**
 * Opens the card shell. Only one is open at a time: opening another replaces it.
 * @param {{onClose?: () => void}} [options]
 * @returns {{root: HTMLElement, region: (name: string) => HTMLElement, close: (options?: {restoreFocus?: boolean}) => void}}
 */
export function openDrawer({ onClose } = {}) {
  current?.close({ restoreFocus: false });
  const previous = document.activeElement;
  const root = document.createElement('div');
  root.className = 'cc-root';
  root.innerHTML = SCAFFOLD;
  const panel = $('.cc-panel', root);

  const onKeydown = (event) => {
    if (dialogOnTop()) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = $$(FOCUSABLE, panel).filter((element) => element.offsetParent !== null);
    if (focusable.length === 0) {
      event.preventDefault();
      panel.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable.at(-1);
    const outside = !panel.contains(document.activeElement);
    if (event.shiftKey && (document.activeElement === first || document.activeElement === panel || outside)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || outside)) {
      event.preventDefault();
      first.focus();
    }
  };
  // The route changes when a link in the card is followed; the card has done its job then.
  const onHashChange = () => {
    close({ restoreFocus: false });
  };

  function close({ restoreFocus = true } = {}) {
    if (current !== handle) return;
    current = null;
    document.removeEventListener('keydown', onKeydown, true);
    window.removeEventListener('hashchange', onHashChange);
    root.remove();
    if (restoreFocus && previous instanceof HTMLElement && previous.isConnected) previous.focus();
    onClose?.();
  }

  const handle = { root, region: (name) => $(`[data-region="${name}"]`, root), close };
  current = handle;
  document.addEventListener('keydown', onKeydown, true);
  window.addEventListener('hashchange', onHashChange);
  ($('#modalRoot') ?? document.body).appendChild(root);
  iconize(root);
  $('.cc-close', root).focus();
  return handle;
}
