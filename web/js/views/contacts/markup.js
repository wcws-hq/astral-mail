/** Small markup helpers shared by the card table and the detail view. */
import { html } from '../../core/dom.js';
import { avatarColor, initials } from '../../core/format.js';
import { sogoUrl } from '../../core/api.js';

/**
 * Avatar for a card or list. A photo is laid over the initials, so when the image cannot load it is removed (see
 * watchAvatarErrors) and the initials show.
 * @param {{name: string, isList?: boolean, hasPhoto?: boolean, bookId?: string, id?: string}} item
 * @param {''|'large'|'xlarge'} [size]
 */
export function avatarMarkup(item, size = '') {
  const photo = item.hasPhoto && item.bookId && item.id ? sogoUrl(['Contacts', item.bookId, item.id, 'photo']) : '';
  return html`<span class="avatar contact-avatar ${avatarColor(item.name)} ${size}" aria-hidden="true">${item.isList ? html`<span class="icon" data-icon="users"></span>` : initials(item.name)}${photo ? html`<img src="${photo}" alt="" loading="lazy">` : ''}</span>`;
}

/**
 * Removes avatar photos that fail to load. Image errors do not bubble, so this listens in the capture phase.
 * @param {HTMLElement} root
 */
export function watchAvatarErrors(root) {
  root.addEventListener(
    'error',
    (event) => {
      if (event.target instanceof HTMLImageElement && event.target.closest('.contact-avatar')) event.target.remove();
    },
    true,
  );
}

/** Link to the composer for the given addresses. `field` is 'to', 'cc' or 'bcc'. */
export function composeHref(addresses, field = 'to') {
  return `#/compose?${new URLSearchParams({ [field]: addresses.join(', ') }).toString()}`;
}

/** Category pills for a table row or the detail view. */
export function categoryPills(categories) {
  return categories.map((name) => html`<span class="contact-pill">${name}</span>`);
}
