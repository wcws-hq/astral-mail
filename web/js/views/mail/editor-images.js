/**
 * Remote images in the text the composer edits (a quoted message, a signature, a snippet, a stored draft). The composer
 * never loads them: while editing each one shows a placeholder and keeps its address in data-orig-src, and the address
 * is put back when the draft is saved.
 *
 * A browser starts loading an <img> as soon as the element belongs to the page's document, attached or not. So both
 * steps work in a document that loads nothing: the sanitiser's own (the fragment it returns still belongs to it) on the
 * way in, and one made with document.implementation.createHTMLDocument() on the way out. Nothing here touches the
 * page's document, which keeps the module DOM-free for the unit tests.
 */
import { isRemoteUrl } from './sanitize.js';
import { ownPictureOrigins } from '../signature/origin.js';

const ORIGINAL_SOURCE = 'data-orig-src';
const PLACEHOLDER = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';
/** The pictures this site hosts for signatures (server/signature-routes.ts): loading them contacts no other server. */
const OWN_PICTURE = /^\/sig\/(?:i|icons)\/[\w.-]+$/;

/** Whether `source` is one of this site's own signature pictures. `origins` are the addresses this site is known by: the page's own and the public one. */
export function isOwnSignaturePicture(source, origins) {
  try {
    const url = new URL(source);
    return origins.includes(url.origin) && OWN_PICTURE.test(url.pathname);
  } catch {
    return false;
  }
}

/**
 * Markup for the editor from sanitised content. Remote image sources are swapped for the placeholder; a source that is
 * neither remote nor an inline image is removed.
 * @param {DocumentFragment} fragment what the sanitiser returned, still owned by its inert document
 */
export function heldImagesMarkup(fragment, origins = ownPictureOrigins()) {
  const holder = fragment.ownerDocument.createElement('div');
  holder.appendChild(fragment);
  for (const image of holder.querySelectorAll('img')) {
    const source = image.getAttribute('src') ?? '';
    if (isOwnSignaturePicture(source, origins)) continue;
    if (isRemoteUrl(source)) {
      image.setAttribute(ORIGINAL_SOURCE, source);
      image.setAttribute('src', PLACEHOLDER);
    } else if (!source.startsWith('data:image/')) {
      image.removeAttribute('src');
    }
  }
  return holder.innerHTML;
}

/**
 * Markup of the editor's content with the original remote sources back in place, for saving.
 * @param {Element} element the editor
 * @param {Document} inert a document without a window; the copy is made there, so restoring a source loads nothing
 */
export function restoredImagesMarkup(element, inert) {
  const copy = inert.importNode(element, true);
  for (const image of copy.querySelectorAll(`img[${ORIGINAL_SOURCE}]`)) {
    image.setAttribute('src', image.getAttribute(ORIGINAL_SOURCE) ?? '');
    image.removeAttribute(ORIGINAL_SOURCE);
  }
  return copy.innerHTML;
}
