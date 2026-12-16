/**
 * Pure helpers shared by the spreadsheet and CSV previews: the size limits, column letters, how wide a column should be, the
 * note under a table that was cut short, and the error type every reader throws for a file it will not (or cannot) show.
 */
import { formatBytes } from '../../core/format.js';

/** Most rows and columns drawn per table or sheet. Anything past that is left out and the preview says so. */
export const TABLE_MAX_ROWS = 2000;
export const TABLE_MAX_COLUMNS = 100;
/** Longest cell text kept. Longer text ends in an ellipsis; a cell can hold 32,767 characters and 200,000 cells are drawn. */
export const TABLE_MAX_CELL_CHARS = 1000;
/** Largest .xlsx that is opened, and the most its parts may unpack to (checked against both what the file declares and what comes out). */
export const XLSX_MAX_BYTES = 10 * 1024 * 1024;
export const XLSX_MAX_UNPACKED_BYTES = 50 * 1024 * 1024;
export const XLSX_MAX_ENTRIES = 200;
/** Most of a CSV file that is read for the table. */
export const CSV_PREVIEW_LIMIT = 5 * 1024 * 1024;

const ELLIPSIS = '\u2026';
const COLUMN_PIXEL = { sample: 200, perChar: 7.4, padding: 22, min: 64, max: 320 };

/** A file the previews refuse or cannot read. The message is written for the person and is shown as it is. */
export class PreviewError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PreviewError';
  }
}

/** 0 -> "A", 25 -> "Z", 26 -> "AA", 701 -> "ZZ", 702 -> "AAA". */
export function columnLetters(index) {
  let rest = Math.max(0, Math.floor(index));
  let letters = '';
  do {
    letters = String.fromCharCode(65 + (rest % 26)) + letters;
    rest = Math.floor(rest / 26) - 1;
  } while (rest >= 0);
  return letters;
}

/** "A" -> 0, "AA" -> 26; -1 for anything that is not capital letters (or longer than the three a sheet can have). */
export function columnIndex(letters) {
  if (!/^[A-Z]{1,3}$/.test(letters)) return -1;
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

/** "B12" -> { column: 1, row: 11 } (both from zero), or null for something that is not a cell address. */
export function parseCellRef(ref) {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(String(ref ?? ''));
  if (match === null) return null;
  return { column: columnIndex(match[1]), row: Number(match[2]) - 1 };
}

/** Cell text as it is kept: no longer than TABLE_MAX_CELL_CHARS, never ending in half of a surrogate pair. */
export function capCell(text) {
  if (text.length <= TABLE_MAX_CELL_CHARS) return text;
  let end = TABLE_MAX_CELL_CHARS;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return text.slice(0, end) + ELLIPSIS;
}

/**
 * Pixel widths for the columns of a table, from the longest text among the first rows, kept between a minimum and a maximum so
 * one long cell does not push everything off screen. Wider text is cut with an ellipsis in the cell.
 * @param {string[][]} rows
 * @param {number} columnCount
 * @param {number} [floor] a column is at least this wide (the width of its header letters, say)
 */
export function columnWidths(rows, columnCount, floor = COLUMN_PIXEL.min) {
  const widths = Array.from({ length: columnCount }, () => 0);
  for (const row of rows.slice(0, COLUMN_PIXEL.sample)) {
    for (let column = 0; column < columnCount; column += 1) {
      const text = row[column];
      if (text !== undefined && text.length > widths[column]) widths[column] = Math.min(text.length, 80);
    }
  }
  return widths.map((chars) => Math.round(Math.min(COLUMN_PIXEL.max, Math.max(floor, COLUMN_PIXEL.min, chars * COLUMN_PIXEL.perChar + COLUMN_PIXEL.padding))));
}

/**
 * The note above a table when something was left out, or '' when everything is shown.
 * @param {{rowsCut?: boolean, columnsCut?: boolean, bytesCut?: number, rows: number, columns: number}} shown
 */
export function limitNote({ rowsCut = false, columnsCut = false, bytesCut = 0, rows, columns }) {
  const parts = [];
  if (rowsCut) parts.push(`Showing first ${rows.toLocaleString('en-US')} rows`);
  if (columnsCut) parts.push(`Showing first ${columns.toLocaleString('en-US')} columns`);
  if (bytesCut > 0) parts.push(`Showing the first ${formatBytes(bytesCut)} of the file`);
  return parts.join('. ');
}
