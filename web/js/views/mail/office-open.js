/**
 * Opens a file for the preview by its kind and gives back one of three shapes, whatever the format:
 *  - { type: 'sheets', sheets: [{ name }], readSheet(index) }: .xlsx, .xls and .ods, drawn as a table
 *  - { type: 'document', blocks, cut, imagesSkipped }: .docx and .odt, drawn as a page of text
 *  - { type: 'slides', count, slidesCut, readSlide(index) }: .pptx and .odp, drawn slide by slide
 * Nothing here touches the page: this is the work that the worker (office-worker.js) does off the main thread, and the same
 * function runs in the page itself where workers are not available. Throws PreviewError for a file that cannot be shown.
 */
import { readDocx } from './docx-read.js';
import { openOds, openOdp, readOdt } from './odf-read.js';
import { openPresentation } from './pptx-read.js';
import { PreviewError } from './table-model.js';
import { openWorkbook } from './xlsx-read.js';
import { openXls } from './xls-read.js';

/**
 * @param {string} kind 'xlsx', 'xls', 'ods', 'docx', 'odt', 'pptx' or 'odp'
 * @param {Uint8Array} bytes
 */
export async function openOffice(kind, bytes) {
  switch (kind) {
    case 'xlsx': return { type: 'sheets', ...(await openWorkbook(bytes)) };
    // A file called .xls is often really a newer workbook, and the reader for the format it is takes it.
    case 'xls': return { type: 'sheets', ...(await (bytes[0] === 0x50 && bytes[1] === 0x4b ? openWorkbook(bytes) : openXls(bytes))) };
    case 'ods': return { type: 'sheets', ...(await openOds(bytes)) };
    case 'docx': return { type: 'document', ...(await readDocx(bytes)) };
    case 'odt': return { type: 'document', ...(await readOdt(bytes)) };
    case 'pptx': return { type: 'slides', ...(await openPresentation(bytes)) };
    case 'odp': return { type: 'slides', ...(await openOdp(bytes)) };
    default: throw new PreviewError('This kind of file cannot be previewed here.');
  }
}
