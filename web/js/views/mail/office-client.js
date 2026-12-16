/**
 * Opens an Office file for the preview in a worker (office-worker.js), so reading a big or hostile file never freezes the page.
 * The result has the shape of office-open.js plus `destroy()`, which stops the worker; the viewer calls it when the file is closed
 * or another is opened. A worker that does not answer within CALL_TIMEOUT_MS is stopped and the file is reported as taking too long.
 * Where workers cannot be started at all, the file is read in the page itself, which is slower but gives the same result.
 */
import { openOffice } from './office-open.js';
import { PreviewError } from './table-model.js';

export const CALL_TIMEOUT_MS = 30_000;

const tookTooLong = () => new PreviewError('This file took too long to read, so it was not opened. Download it to open it.');

/**
 * @param {string} kind from previewKind(): 'xlsx', 'xls', 'ods', 'docx', 'odt', 'pptx' or 'odp'
 * @param {Uint8Array} bytes
 * @returns {Promise<Awaited<ReturnType<typeof openOffice>> & {destroy: () => void}>}
 */
export async function openInWorker(kind, bytes) {
  const inPage = async () => ({ ...(await openOffice(kind, bytes)), destroy() {} });
  if (typeof Worker !== 'function') return inPage();
  let worker;
  try {
    worker = new Worker(new URL('./office-worker.js', import.meta.url), { type: 'module' });
  } catch {
    return inPage();
  }
  const pending = new Map();
  let nextId = 0;
  let failure = null;
  let started = false;
  let startFailed = false;

  const stop = (error) => {
    failure ??= error;
    worker.terminate();
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(failure);
    }
    pending.clear();
  };
  worker.addEventListener('message', ({ data }) => {
    started = true;
    const entry = pending.get(data.id);
    if (entry === undefined) return;
    pending.delete(data.id);
    clearTimeout(entry.timer);
    if (data.ok) entry.resolve(data.value);
    else entry.reject(data.error.preview ? new PreviewError(data.error.message) : new Error(data.error.message));
  });
  worker.addEventListener('error', (event) => {
    event.preventDefault();
    startFailed = !started;
    stop(new PreviewError('This file could not be read in the browser.'));
  });

  const call = (message) => {
    if (failure !== null) return Promise.reject(failure);
    return new Promise((resolve, reject) => {
      nextId += 1;
      const timer = setTimeout(() => stop(tookTooLong()), CALL_TIMEOUT_MS);
      pending.set(nextId, { resolve, reject, timer });
      worker.postMessage({ id: nextId, ...message });
    });
  };

  let opened;
  try {
    opened = await call({ op: 'open', kind, bytes });
  } catch (error) {
    // A file that cannot be opened has no use for its worker.
    stop(error);
    // A worker that never started (blocked by the browser, or no module workers) is not the file's fault.
    if (startFailed) return inPage();
    throw error;
  }
  return {
    ...opened,
    readSheet: (index) => call({ op: 'sheet', index }),
    readSlide: (index) => call({ op: 'slide', index }),
    destroy() {
      stop(new PreviewError('This preview was closed.'));
    },
  };
}
