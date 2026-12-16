/**
 * Signature designs, kept in the person's SOGo settings under settings.AstralMail.signatures (core/astral-settings.js), so
 * they follow the person to every device. A design holds text, colours and the addresses of the pictures the person
 * uploaded (the pictures themselves live on this site's server, see image-upload.js), never the pictures.
 */
import { request } from '../../core/api.js';
import { getAstralSetting, setAstralSetting } from '../../core/astral-settings.js';
import { getSession } from '../../core/session.js';
import { normalizeDesigns } from './templates.js';

const SETTINGS_PATH = 'signatures';
const IMAGES_URL = '/api/signature-images';

/** Whether the server can host the pictures of a signature (SIGNATURE_IMAGE_PATH). Without it designs have no pictures. */
export const signatureImagesEnabled = () => getSession()?.signatureImages === true;

/** The saved designs. */
export const loadDesigns = () => normalizeDesigns(getAstralSetting(SETTINGS_PATH, []));

/** Saves the whole list; an empty list removes the key. */
export function saveDesigns(list) {
  setAstralSetting(SETTINGS_PATH, list.length === 0 ? undefined : list);
}

/**
 * The pictures the signed-in person has uploaded.
 * @returns {Promise<{images: {name: string, path: string, size: number, uploadedAt: string}[], limit: number, maxBytes: number}>}
 */
export const listPictures = () => request(IMAGES_URL);

/** Deletes one of the person's pictures for good, by the name in its address. */
export function deletePicture(name) {
  return request(`${IMAGES_URL}/${encodeURIComponent(name)}`, { method: 'DELETE' });
}
