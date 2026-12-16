/**
 * The worker behind the Office previews (office-client.js starts it). A file is untrusted, and a crafted one can keep a reader busy for
 * a long time, so the reading happens here, off the page's main thread: the page stays responsive, and the client can stop this worker
 * if a file takes too long. It does nothing else: no DOM, no network, no storage. One worker holds one open file.
 *
 * Messages in: { id, op: 'open', kind, bytes } | { id, op: 'sheet' | 'slide', index }.
 * Messages out: { id, ok: true, value } | { id, ok: false, error: { preview: boolean, message } }.
 */
import { openOffice } from './office-open.js';
import { PreviewError } from './table-model.js';

let source = null;

self.addEventListener('message', async ({ data }) => {
  const { id, op } = data;
  try {
    let value;
    if (op === 'open') {
      const { readSheet, readSlide, ...opened } = await openOffice(data.kind, data.bytes);
      source = { readSheet, readSlide };
      value = opened;
    } else if (source === null) {
      throw new PreviewError('No file is open.');
    } else if (op === 'sheet' && source.readSheet !== undefined) {
      value = await source.readSheet(data.index);
    } else if (op === 'slide' && source.readSlide !== undefined) {
      value = await source.readSlide(data.index);
    } else {
      throw new PreviewError('That is not something this file has.');
    }
    self.postMessage({ id, ok: true, value });
  } catch (error) {
    self.postMessage({ id, ok: false, error: { preview: error instanceof PreviewError, message: error instanceof Error ? error.message : '' } });
  }
});
