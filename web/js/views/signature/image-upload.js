/**
 * Pictures for a signature: the person's file is shrunk in the browser to the size the templates need (twice the size it
 * is shown at, for sharp screens) and uploaded to this site's server, which hosts it at a public https address that mail
 * programs fetch (docs/reference.md, "Signature images", says why links were chosen over inline attachments). The design stores
 * only that address and the picture's size.
 */
import { request } from '../../core/api.js';

/** What a person may choose. The browser turns any of these into a PNG or a JPEG before uploading, which every mail program can show. */
export const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const TYPE_OF_EXTENSION = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
const SVG = /\.svgz?$/i;
const MAX_SOURCE_BYTES = 12 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 380 * 1024;
/** Longest side (logo), square side (photo) or width (banner) of what is uploaded. */
const LIMITS = { logo: 400, photo: 360, banner: 1080 };
const JPEG_QUALITIES = [0.9, 0.82, 0.72, 0.6];
const PNG_SHRINK = 0.75;
const MAX_ATTEMPTS = 6;

/**
 * The size a picture is uploaded at, and the part of the source it is cut from (a photo is cropped to a centred square;
 * the other kinds keep their whole picture). Never larger than the source.
 * @returns {{w: number, h: number, sx: number, sy: number, sw: number, sh: number}}
 */
export function targetSize(kind, width, height) {
  const limit = LIMITS[kind];
  if (kind === 'photo') {
    const side = Math.min(width, height);
    const out = Math.min(side, limit);
    return { w: out, h: out, sx: Math.floor((width - side) / 2), sy: Math.floor((height - side) / 2), sw: side, sh: side };
  }
  const scale = Math.min(1, kind === 'banner' ? limit / width : limit / Math.max(width, height));
  return { w: Math.max(1, Math.round(width * scale)), h: Math.max(1, Math.round(height * scale)), sx: 0, sy: 0, sw: width, sh: height };
}

function canvasBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('That picture could not be processed.'))), type, quality);
  });
}

/** The picture as a PNG (logo, keeps transparency) or JPEG (photo, banner) that fits the upload limit. */
async function encode(kind, bitmap) {
  let target = targetSize(kind, bitmap.width, bitmap.height);
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const canvas = document.createElement('canvas');
    canvas.width = target.w;
    canvas.height = target.h;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('That picture could not be processed.');
    if (kind !== 'logo') {
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, target.w, target.h);
    }
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, target.sx, target.sy, target.sw, target.sh, 0, 0, target.w, target.h);
    if (kind === 'logo') {
      const blob = await canvasBlob(canvas, 'image/png');
      if (blob.size <= MAX_UPLOAD_BYTES) return { blob, w: target.w, h: target.h };
      target = { ...target, w: Math.max(1, Math.round(target.w * PNG_SHRINK)), h: Math.max(1, Math.round(target.h * PNG_SHRINK)) };
      continue;
    }
    for (const quality of JPEG_QUALITIES) {
      const blob = await canvasBlob(canvas, 'image/jpeg', quality);
      if (blob.size <= MAX_UPLOAD_BYTES) return { blob, w: target.w, h: target.h };
    }
    target = { ...target, w: Math.max(1, Math.round(target.w * PNG_SHRINK)), h: Math.max(1, Math.round(target.h * PNG_SHRINK)) };
  }
  throw new Error('That picture is too detailed to use in a signature. Try a smaller or simpler one.');
}

/**
 * What is wrong with a file someone chose or dropped, or '' when it can be used: only PNG, JPEG, WebP and GIF pictures,
 * up to 12 MB. SVG gets its own words, because it is the one people try: it can carry script, so it is refused.
 * @param {{name: string, type: string, size: number}} file
 */
export function pictureProblem(file) {
  if (file.type === 'image/svg+xml' || SVG.test(file.name)) return 'SVG pictures are not accepted, because they can carry script and many mail programs refuse them. Use a PNG, JPEG, WebP or GIF.';
  const type = file.type || TYPE_OF_EXTENSION[file.name.split('.').pop()?.toLowerCase() ?? ''];
  if (!PICTURE_TYPES.includes(type)) return 'Choose a PNG, JPEG, WebP or GIF picture.';
  if (file.size > MAX_SOURCE_BYTES) return 'That picture is larger than 12 MB.';
  return '';
}

/**
 * Prepares and uploads a picture.
 * @param {File} file chosen by the person
 * @param {'logo'|'photo'|'banner'} kind
 * @returns {Promise<{path: string, w: number, h: number}>}
 */
export async function uploadSignatureImage(file, kind) {
  const problem = pictureProblem(file);
  if (problem) throw new Error(problem);
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error('That file could not be read as a picture.');
  }
  try {
    const { blob, w, h } = await encode(kind, bitmap);
    const answer = await request('/api/signature-images', { method: 'POST', body: blob, headers: { 'Content-Type': blob.type } });
    return { path: String(answer.path), w, h };
  } finally {
    bitmap.close();
  }
}
