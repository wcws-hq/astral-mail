/**
 * "Pictures" under Signature designs in Settings: what the person has uploaded for their signatures, how many of the
 * allowed pictures that is, and a way to delete each one. A picture that is deleted is gone from this server for good:
 * mail sent with it, and identities that still carry its address, show a missing picture from then on.
 */
import { html } from '../../core/dom.js';
import { confirmDialog, errorMessage, toast } from '../../core/ui.js';
import { formatBytes } from '../../core/format.js';
import { deletePicture, listPictures, loadDesigns, saveDesigns } from '../signature/store.js';
import { designsUsing, withoutPicture } from '../signature/templates.js';

const DATE_FORMAT = { year: 'numeric', month: 'short', day: 'numeric' };
const formatDate = (timestamp) => new Intl.DateTimeFormat(undefined, DATE_FORMAT).format(new Date(timestamp));

/** @returns {{loading: boolean, error: string, images: object[], limit: number}} */
export const emptyPictures = () => ({ loading: false, error: '', images: [], limit: 0 });

/** Reads the person's pictures into `state` and calls `done` when it has an answer (or an error). */
export async function loadPictures(state, done) {
  state.loading = true;
  state.error = '';
  done();
  try {
    const answer = await listPictures();
    state.images = answer.images;
    state.limit = answer.limit;
  } catch (error) {
    state.error = errorMessage(error, 'Your pictures could not be loaded.');
  }
  state.loading = false;
  done();
}

/** The list, or why there is none yet. */
export function picturesMarkup(state) {
  if (state.loading && state.images.length === 0) return html`<p class="empty-note">Loading your pictures...</p>`;
  if (state.error) return html`<p class="field-error" role="alert">${state.error}</p>`;
  if (state.images.length === 0) return html`<p class="empty-note">No pictures yet. Add one when you design a signature.</p>`;
  const designs = loadDesigns();
  return html`<ul class="row-list" aria-label="Your signature pictures">${state.images.map((image) => {
    const using = designsUsing(designs, image.path);
    return html`<li class="row-item">
      <span class="sig-library-thumb" aria-hidden="true"><img src="${image.path}" alt="" width="44" height="44" loading="lazy"></span>
      <div class="row-main"><b>${formatBytes(image.size)}</b><small>Added ${formatDate(image.uploadedAt)} &middot; ${using.length === 0 ? 'Not used in a design' : `Used in ${using.map((design) => design.label).join(', ')}`}</small></div>
      <div class="row-actions"><button type="button" class="icon-button" aria-label="Delete this picture, added ${formatDate(image.uploadedAt)}" data-action="deletePicture" data-name="${image.name}"><span data-icon="trash"></span></button></div>
    </li>`;
  })}</ul>
  <p class="section-note">${state.images.length} of ${state.limit} pictures used.</p>`;
}

/**
 * Asks, then deletes the picture on the server and takes it out of the designs that showed it.
 * @returns {Promise<boolean>} whether it was deleted
 */
export async function removePicture(state, name) {
  const image = state.images.find((entry) => entry.name === name);
  if (!image) return false;
  const using = designsUsing(loadDesigns(), image.path);
  const consequence = using.length === 0 ? '' : ` It is taken out of ${using.map((design) => design.label).join(', ')}.`;
  const confirmed = await confirmDialog({
    title: 'Delete this picture?',
    message: `It is deleted from this server for good, so any message already sent with it, and any identity whose signature still uses it, will show a missing picture.${consequence}`,
    confirmLabel: 'Delete picture',
    danger: true,
  });
  if (!confirmed) return false;
  await deletePicture(name);
  if (using.length > 0) saveDesigns(withoutPicture(loadDesigns(), image.path));
  state.images = state.images.filter((entry) => entry.name !== name);
  toast('Picture deleted.');
  return true;
}
