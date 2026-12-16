/** Dialog listing the DAV and feed URLs of a calendar or address book, with a copy button each. */
import { html } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { openModal, toast } from '../../core/ui.js';

/**
 * Shows copyable links. Entries with an empty url are skipped; the dialog explains when none remain.
 * @param {{title: string, links: Array<{label: string, url: string, hint?: string}>}} options
 */
export function openLinksDialog({ title, links }) {
  const shown = links.filter((link) => link.url);
  const body = document.createElement('div');
  body.className = 'links-dialog';
  body.innerHTML = String(
    shown.length === 0
      ? html`<p class="modal-message">SOGo did not provide any links for this folder.</p>`
      : html`${shown.map(
          (link, index) => html`<div>
            <label class="field-label" for="linkField${index}">${link.label}</label>
            <div class="copy-row">
              <input id="linkField${index}" class="text-field" type="text" readonly value="${link.url}">
              <button type="button" class="icon-button outlined" data-copy="${index}" aria-label="Copy ${link.label}" title="Copy"><span data-icon="copy"></span></button>
            </div>
            ${link.hint ? html`<span class="field-hint">${link.hint}</span>` : ''}
          </div>`,
        )}`,
  );
  iconize(body);
  body.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('[data-copy]') : null;
    if (!button) return;
    const field = body.querySelector(`#linkField${button.dataset.copy}`);
    field.select();
    navigator.clipboard.writeText(field.value).then(
      () => {
        toast('Link copied');
      },
      () => {
        toast('Press Ctrl+C or Cmd+C to copy the selected link', 'error');
      },
    );
  });
  openModal({ title, body, actions: [{ label: 'Close' }] });
}
