/**
 * Loads a whole file for a preview that has to read all of it (a workbook, a document, a presentation): the server's size is checked
 * first, and the download stops at the limit, so a file that is too big is never read to the end. No DOM here.
 */
import { readBytesPreview } from './attachment-model.js';
import { PreviewError } from './table-model.js';

const MB = 1024 * 1024;

/**
 * @param {Response} response
 * @param {number} maxBytes
 * @returns {Promise<Uint8Array>} throws PreviewError for a file that is empty or bigger than `maxBytes`
 */
export async function readWholeFile(response, maxBytes) {
  const tooBig = new PreviewError(`This file is larger than the ${Math.round(maxBytes / MB)} MB that can be previewed. Download it to open it.`);
  if (Number(response.headers.get('content-length')) > maxBytes) throw tooBig;
  const { bytes, truncated } = await readBytesPreview(response, maxBytes);
  if (truncated) throw tooBig;
  if (bytes.length === 0) throw new PreviewError('This file is empty.');
  return bytes;
}
