/**
 * Turns a downloaded CSV, TSV, .xlsx, .xls or .ods into what the table view draws. This is where the size limits meet the network: a
 * CSV is read up to CSV_PREVIEW_LIMIT bytes and a workbook up to XLSX_MAX_BYTES (and refused when the server already says it is
 * bigger). The workbook formats are opened by `open` (a worker in the viewer, see office-client.js; in the page by default).
 * No DOM here, and nothing is sent anywhere.
 */
import { readTextPreview } from './attachment-model.js';
import { parseCsvTable } from './csv-parse.js';
import { readWholeFile } from './file-load.js';
import { openOffice } from './office-open.js';
import { CSV_PREVIEW_LIMIT, PreviewError, XLSX_MAX_BYTES } from './table-model.js';

/**
 * @typedef {{rows: string[][], columnCount: number, rowsCut: boolean, columnsCut: boolean}} SheetData
 * @typedef {{sheets: {name: string}[], loadSheet: (index: number) => Promise<SheetData>, firstRowHeader: boolean, bytesCut: number, destroy: () => void}} TableSource
 */

/** Drops the last, possibly half read, line of a file that was cut at the byte limit. */
function dropPartialLine(text) {
  const end = Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r'));
  return end < 0 ? text : text.slice(0, end + 1);
}

/**
 * @param {'table' | 'xlsx' | 'xls' | 'ods'} kind the preview kind from attachment-model.js
 * @param {Response} response
 * @param {{extension?: string, open?: typeof openOffice}} [options]
 * @returns {Promise<TableSource>} throws PreviewError for a file that is empty, too big, damaged or not what it says
 */
export async function tableFromResponse(kind, response, { extension = '', open = openOffice } = {}) {
  if (kind === 'table') {
    const { text, truncated, binary } = await readTextPreview(response, CSV_PREVIEW_LIMIT);
    if (binary) throw new PreviewError('This file does not look like text.');
    const parsed = parseCsvTable(truncated ? dropPartialLine(text) : text, { extension });
    if (parsed.rows.length === 0) throw new PreviewError('This file is empty.');
    return { sheets: [{ name: '' }], loadSheet: () => Promise.resolve(parsed), firstRowHeader: true, bytesCut: truncated ? CSV_PREVIEW_LIMIT : 0, destroy() {} };
  }
  const workbook = await open(kind, await readWholeFile(response, XLSX_MAX_BYTES));
  return { sheets: workbook.sheets, loadSheet: workbook.readSheet, firstRowHeader: false, bytesCut: 0, destroy: () => workbook.destroy?.() };
}
