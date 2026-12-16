/**
 * CSV and TSV for the preview table: an RFC 4180 reader (quoted fields, doubled quotes, line breaks inside quotes), a guess of
 * the delimiter among comma, semicolon and tab, a leading byte order mark, and the row, column and cell limits.
 *
 * It is forgiving where real files are sloppy: a quote in the middle of a field is an ordinary character, text after a closing
 * quote is kept, a quote that is never closed runs to the end of the file, and rows may have different lengths.
 * Nothing here touches the page.
 */
import { TABLE_MAX_CELL_CHARS, TABLE_MAX_COLUMNS, TABLE_MAX_ROWS, capCell } from './table-model.js';

const DELIMITERS = [',', ';', '\t'];
const SNIFF_ROWS = 30;
const SNIFF_CHARS = 64 * 1024;
const QUOTE = '"';

/**
 * Reads `text` into rows of cells.
 * @param {string} text
 * @param {string} delimiter one character
 * @param {{maxRows?: number, maxColumns?: number}} [limits]
 * @returns {{rows: string[][], rowsCut: boolean, columnsCut: boolean}} `rowsCut` is true when records were left out because of `maxRows`
 */
export function parseDelimited(text, delimiter, { maxRows = TABLE_MAX_ROWS, maxColumns = TABLE_MAX_COLUMNS } = {}) {
  const rows = [];
  let row = [];
  let field = '';
  let fieldCount = 0;
  let quoted = false;
  let atFieldStart = true;
  let columnsCut = false;
  let rowsCut = false;
  let recordHasContent = false;

  const endField = () => {
    fieldCount += 1;
    if (fieldCount <= maxColumns) row.push(capCell(field));
    else columnsCut = true;
    field = '';
    atFieldStart = true;
  };
  /** Ends the record; false when no more may be added (the row limit is reached and there is a record after the last one kept). */
  const endRecord = () => {
    endField();
    if (rows.length >= maxRows) {
      // Blank lines after the last row that fits are not a reason to say rows were left out.
      if (recordHasContent) {
        rowsCut = true;
        return false;
      }
      row = [];
      fieldCount = 0;
      return true;
    }
    rows.push(row);
    row = [];
    fieldCount = 0;
    recordHasContent = false;
    return true;
  };

  const length = text.length;
  for (let index = 0; index < length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === QUOTE) {
        if (text[index + 1] === QUOTE) {
          if (field.length <= TABLE_MAX_CELL_CHARS) field += QUOTE;
          index += 1;
        } else {
          quoted = false;
        }
      } else if (field.length <= TABLE_MAX_CELL_CHARS) {
        field += char;
      }
      continue;
    }
    if (char === QUOTE && atFieldStart) {
      quoted = true;
      atFieldStart = false;
      recordHasContent = true;
    } else if (char === delimiter) {
      recordHasContent = true;
      endField();
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index += 1;
      if (!endRecord()) return { rows, rowsCut, columnsCut };
    } else {
      atFieldStart = false;
      recordHasContent = true;
      if (field.length <= TABLE_MAX_CELL_CHARS) field += char;
    }
  }
  // The last record has no line break after it; an empty one (the file ends with a line break) is not a row.
  if (recordHasContent || field !== '' || fieldCount > 0) {
    if (rows.length >= maxRows) {
      rowsCut = recordHasContent;
    } else {
      endField();
      rows.push(row);
    }
  }
  return { rows, rowsCut, columnsCut };
}

/**
 * Which of comma, semicolon and tab separates the fields: the one that gives the most of the first rows the same number (two or
 * more) of fields. Comma wins a tie, then semicolon; `preferred` (a .tsv file's tab) goes first.
 * @param {string} text
 * @param {string} [preferred]
 */
export function sniffDelimiter(text, preferred = ',') {
  const sample = text.slice(0, SNIFF_CHARS);
  const order = [preferred, ...DELIMITERS.filter((candidate) => candidate !== preferred)];
  let best = { delimiter: preferred, rows: 0, fields: 0 };
  for (const delimiter of order) {
    const { rows } = parseDelimited(sample, delimiter, { maxRows: SNIFF_ROWS, maxColumns: TABLE_MAX_COLUMNS });
    const tally = new Map();
    for (const row of rows) if (row.length > 1) tally.set(row.length, (tally.get(row.length) ?? 0) + 1);
    for (const [fields, count] of tally) {
      if (count > best.rows || (count === best.rows && fields > best.fields)) best = { delimiter, rows: count, fields };
    }
  }
  return best.delimiter;
}

/**
 * A CSV or TSV file as a table.
 * @param {string} text the decoded file
 * @param {{extension?: string}} [options] `tsv` makes tab the first guess
 * @returns {{rows: string[][], delimiter: string, columnCount: number, rowsCut: boolean, columnsCut: boolean}}
 */
export function parseCsvTable(text, { extension = '' } = {}) {
  let body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  // Excel's own hint: a first line "sep=;" names the delimiter and is not data.
  const hint = /^sep=(.)\r?\n/i.exec(body);
  let delimiter = null;
  if (hint !== null && DELIMITERS.includes(hint[1] ?? '')) {
    delimiter = hint[1] ?? ',';
    body = body.slice(hint[0].length);
  }
  delimiter ??= sniffDelimiter(body, extension === 'tsv' ? '\t' : ',');
  const { rows, rowsCut, columnsCut } = parseDelimited(body, delimiter);
  const columnCount = rows.reduce((most, row) => Math.max(most, row.length), 0);
  return { rows, delimiter, columnCount, rowsCut, columnsCut };
}
