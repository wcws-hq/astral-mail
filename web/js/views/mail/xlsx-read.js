/**
 * Reads an .xlsx or .xlsm workbook into plain tables for the preview. An xlsx is a zip of XML parts, so this uses the small
 * zip reader (zip-read.js) and the minimal XML walker (xml-lite.js): no library, no network, nothing executed, and macros in an
 * .xlsm are never touched because only the sheets are read.
 *
 * What is read: sheet names and order (xl/workbook.xml, xl/_rels/workbook.xml.rels), shared strings, the cell formats that make a
 * number a date (xl/styles.xml) and each sheet's cells. Cell types s, n, str, b, inlineStr and e are understood; a number is shown
 * as stored unless its format is a date or time, which is shown as ISO text. Formulas show their last saved result. Merged cells,
 * colours, widths, charts and pictures are ignored. Hidden sheets are left out unless every sheet is hidden. DOM-free.
 */
import { PreviewError, TABLE_MAX_COLUMNS, TABLE_MAX_ROWS, XLSX_MAX_ENTRIES, capCell, parseCellRef } from './table-model.js';
import { decodeEscapes, walkXml } from './xml-lite.js';
import { openZip } from './zip-read.js';

const WORKBOOK = 'xl/workbook.xml';
const RELATIONSHIPS = 'xl/_rels/workbook.xml.rels';
const SHARED_STRINGS = 'xl/sharedStrings.xml';
const STYLES = 'xl/styles.xml';
const MAX_SHARED_STRINGS = 1_000_000;
/** A workbook cannot have more sheets than the file may hold parts; a sheet name is 31 characters in Excel, and a longer one is cut here. */
const MAX_SHEETS = XLSX_MAX_ENTRIES;
const MAX_SHEET_NAME = 100;
/** Excel's own limits: 255 characters for a number format code, and 65,490 cell formats in a workbook. */
const MAX_FORMAT_CODE = 255;
const MAX_CELL_FORMATS = 65_536;
/** Text kept per cell before it is cut to the display limit; the rest of a huge cell is never collected. */
const RAW_CELL_CHARS = 4096;
const DAY_SECONDS = 86_400;
const MAX_SERIAL = 2_958_465;
/** The 1904 date system starts this many days later, so its last day (31 December 9999) has a smaller serial. */
const DAYS_TO_1904 = 1462;
const MS_PER_DAY = 86_400_000;
const EPOCH_1900 = Date.UTC(1899, 11, 30);
const EPOCH_1904 = Date.UTC(1904, 0, 1);
const LEAP_BUG_SERIAL = 60;

/** Built-in number format ids that are dates or times. */
const BUILT_IN_KINDS = new Map([
  ...[14, 15, 16, 17, 27, 28, 29, 30, 31, 50, 51, 52, 53, 54, 55, 56, 57, 58].map((id) => [id, 'date']),
  ...[18, 19, 20, 21, 32, 33, 34, 35, 36, 45, 46, 47].map((id) => [id, 'time']),
  [22, 'datetime'],
]);

const NOT_XLSX = new PreviewError('This is not a valid .xlsx file.');

/** 'date', 'time', 'datetime' or null for one of the number format ids that Excel has built in (the older .xls files use the same ids). */
export const builtInFormatKind = (id) => BUILT_IN_KINDS.get(id) ?? null;

/**
 * Whether a number format code shows dates or times: 'date', 'time', 'datetime' or null. Quoted text, escaped characters and
 * bracketed parts (colours, locales) are ignored; in a code with hours or seconds an "m" means minutes, otherwise months.
 * A code longer than Excel allows is not looked at.
 */
export function formatKind(code) {
  if (code.length > MAX_FORMAT_CODE) return null;
  const bare = code
    .replace(/"[^"]*"/g, '')
    .replace(/\\./g, '')
    .replace(/_./g, '')
    .replace(/\*./g, '')
    .replace(/\[(?!(?:h+|m+|s+)\])[^[\]]*\]/gi, '');
  const clock = /[hs]|\[m+\]/i.test(bare);
  const calendar = /[dy]/i.test(bare) || (/m/i.test(bare) && !clock);
  if (calendar && clock) return 'datetime';
  if (calendar) return 'date';
  return clock ? 'time' : null;
}

const pad = (value) => String(value).padStart(2, '0');

/**
 * A spreadsheet date serial as ISO text: "2026-11-14", "2026-11-14 09:30" (seconds only when there are some) or, for a time
 * format, "09:30". Returns null for a value that is not a plausible serial, and the caller then shows the number as stored.
 * @param {number} serial
 * @param {'date' | 'time' | 'datetime'} kind
 * @param {boolean} [date1904] the workbook counts from 1904
 */
export function serialToText(serial, kind, date1904 = false) {
  if (!Number.isFinite(serial) || serial < 0) return null;
  let days = Math.floor(serial);
  let seconds = Math.round((serial - days) * DAY_SECONDS);
  if (seconds === DAY_SECONDS) {
    days += 1;
    seconds = 0;
  }
  if (days > (date1904 ? MAX_SERIAL - DAYS_TO_1904 : MAX_SERIAL)) return null;
  const clock = `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor((seconds % 3600) / 60))}${seconds % 60 === 0 ? '' : `:${pad(seconds % 60)}`}`;
  if (kind === 'time') return clock;
  let date;
  if (date1904) {
    date = new Date(EPOCH_1904 + days * MS_PER_DAY).toISOString().slice(0, 10);
  } else if (days === LEAP_BUG_SERIAL) {
    // Excel counts a 29 February 1900 that never happened.
    date = '1900-02-29';
  } else if (days === 0) {
    return seconds === 0 ? null : clock;
  } else {
    date = new Date(EPOCH_1900 + (days < LEAP_BUG_SERIAL ? days + 1 : days) * MS_PER_DAY).toISOString().slice(0, 10);
  }
  return kind === 'datetime' && seconds !== 0 ? `${date} ${clock}` : date;
}

/** "worksheets/sheet1.xml" or "/xl/worksheets/sheet1.xml" -> "xl/worksheets/sheet1.xml"; null when it leaves the archive. */
function resolveTarget(target) {
  const parts = [];
  for (const part of (target.startsWith('/') ? target.slice(1) : `xl/${target}`).split('/')) {
    if (part === '..') {
      if (parts.pop() === undefined) return null;
    } else if (part !== '.' && part !== '') {
      parts.push(part);
    }
  }
  return parts.join('/');
}

async function readWorkbookXml(zip) {
  if (!zip.has(WORKBOOK)) throw NOT_XLSX;
  const sheets = [];
  let date1904 = false;
  walkXml(await zip.readText(WORKBOOK), {
    open(name, attributes) {
      if (name === 'workbookPr') date1904 = attributes['date1904'] === '1' || attributes['date1904'] === 'true';
      else if (name === 'sheet') sheets.push({ name: (attributes['name'] ?? '').slice(0, MAX_SHEET_NAME), rid: attributes['id'] ?? '', hidden: attributes['state'] === 'hidden' || attributes['state'] === 'veryHidden' });
      return sheets.length < MAX_SHEETS;
    },
  });
  const targets = new Map();
  if (zip.has(RELATIONSHIPS)) {
    walkXml(await zip.readText(RELATIONSHIPS), {
      open(name, attributes) {
        const type = attributes['Type'] ?? '';
        if (name === 'Relationship' && attributes['TargetMode'] !== 'External' && /\/worksheet$/.test(type)) targets.set(attributes['Id'] ?? '', attributes['Target'] ?? '');
      },
    });
  }
  const found = sheets
    .map((sheet) => {
      const target = targets.get(sheet.rid);
      return { name: sheet.name, hidden: sheet.hidden, path: target === undefined ? null : resolveTarget(target) };
    })
    .filter((sheet) => sheet.path !== null && zip.has(sheet.path));
  const visible = found.filter((sheet) => !sheet.hidden);
  return { date1904, sheets: visible.length > 0 ? visible : found };
}

async function readSharedStrings(zip) {
  const strings = [];
  if (!zip.has(SHARED_STRINGS)) return strings;
  let current = '';
  let inItem = false;
  let inText = false;
  let phonetic = 0;
  walkXml(await zip.readText(SHARED_STRINGS), {
    open(name) {
      if (name === 'si') {
        inItem = true;
        current = '';
      } else if (name === 'rPh') {
        phonetic += 1;
      } else if (name === 't' && inItem && phonetic === 0) {
        inText = true;
      }
    },
    close(name) {
      if (name === 'si') {
        strings.push(capCell(decodeEscapes(current)));
        inItem = false;
        if (strings.length >= MAX_SHARED_STRINGS) return false;
      } else if (name === 'rPh') {
        phonetic -= 1;
      } else if (name === 't') {
        inText = false;
      }
      return undefined;
    },
    text(text) {
      if (inText && current.length <= RAW_CELL_CHARS) current += text;
    },
  });
  return strings;
}

/** For each cell format (the "s" of a cell): 'date', 'time', 'datetime' or null. */
async function readFormats(zip) {
  const kinds = [];
  if (!zip.has(STYLES)) return kinds;
  const custom = new Map();
  let inCellFormats = false;
  walkXml(await zip.readText(STYLES), {
    open(name, attributes) {
      if (name === 'numFmt') custom.set(attributes['numFmtId'] ?? '', formatKind(attributes['formatCode'] ?? ''));
      else if (name === 'cellXfs') inCellFormats = true;
      else if (name === 'xf' && inCellFormats) {
        const id = attributes['numFmtId'] ?? '0';
        kinds.push(custom.has(id) ? custom.get(id) : (BUILT_IN_KINDS.get(Number(id)) ?? null));
      }
      return kinds.length < MAX_CELL_FORMATS;
    },
    close(name) {
      if (name === 'cellXfs') inCellFormats = false;
    },
  });
  return kinds;
}

/**
 * Reads one worksheet into rows of text.
 * @returns {Promise<{rows: string[][], columnCount: number, rowsCut: boolean, columnsCut: boolean}>} every row has `columnCount` cells
 */
async function readSheetXml(zip, path, context, { maxRows, maxColumns }) {
  const sheet = [];
  let rowsCut = false;
  let columnsCut = false;
  let widest = 0;
  let rowNumber = 0;
  let column = -1;
  let cell = null;
  let capture = null;
  let phonetic = 0;

  const valueOf = () => {
    const { type, style, v, inline } = cell;
    switch (type) {
      case 's': {
        const index = Number(v);
        return Number.isInteger(index) ? (context.strings[index] ?? '') : '';
      }
      case 'inlineStr': return capCell(decodeEscapes(inline));
      case 'b': return v === '1' || v === 'true' ? 'TRUE' : v === '' ? '' : 'FALSE';
      case 'str': case 'e': case 'd': return capCell(decodeEscapes(v));
      default: {
        if (v === '') return '';
        const kind = context.formats[style];
        const serial = kind === undefined || kind === null ? null : serialToText(Number(v), kind, context.date1904);
        return serial ?? capCell(v);
      }
    }
  };

  walkXml(await zip.readText(path), {
    open(name, attributes) {
      switch (name) {
        case 'row': {
          const given = Number(attributes['r']);
          rowNumber = Number.isInteger(given) && given > 0 ? given : rowNumber + 1;
          column = -1;
          break;
        }
        case 'c': {
          const ref = parseCellRef(attributes['r']);
          column = ref === null ? column + 1 : ref.column;
          cell = { row: ref === null ? rowNumber : ref.row + 1, type: attributes['t'] ?? 'n', style: Number(attributes['s'] ?? 0), v: '', inline: '' };
          break;
        }
        case 'v': if (cell !== null) capture = 'v'; break;
        case 'rPh': phonetic += 1; break;
        case 't': if (cell !== null && phonetic === 0 && cell.type === 'inlineStr') capture = 'inline'; break;
        default: break;
      }
    },
    close(name) {
      if (name === 'v' || name === 't') {
        capture = null;
      } else if (name === 'rPh') {
        phonetic -= 1;
      } else if (name === 'c' && cell !== null) {
        const text = valueOf();
        const at = cell;
        cell = null;
        if (text === '') return undefined;
        if (at.row > maxRows) {
          rowsCut = true;
          return false;
        }
        if (column >= maxColumns) {
          columnsCut = true;
          return undefined;
        }
        const row = (sheet[at.row - 1] ??= []);
        row[column] = text;
        if (column + 1 > widest) widest = column + 1;
      }
      return undefined;
    },
    text(text) {
      if (capture === null || cell === null) return;
      const key = capture;
      if (cell[key].length <= RAW_CELL_CHARS) cell[key] += text;
    },
  });

  const rows = [];
  for (let index = 0; index < sheet.length; index += 1) {
    const row = sheet[index] ?? [];
    rows.push(Array.from({ length: widest }, (_unused, at) => row[at] ?? ''));
  }
  return { rows, columnCount: widest, rowsCut, columnsCut };
}

/**
 * Opens a workbook. Throws PreviewError (with a message fit to show) for anything that is not a readable .xlsx within the limits.
 * @param {Uint8Array} bytes
 * @returns {Promise<{sheets: {name: string}[], readSheet: (index: number) => Promise<{rows: string[][], columnCount: number, rowsCut: boolean, columnsCut: boolean}>}>}
 */
export async function openWorkbook(bytes, limits = { maxRows: TABLE_MAX_ROWS, maxColumns: TABLE_MAX_COLUMNS }) {
  if (bytes.length >= 4 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    throw new PreviewError('This is an older Excel file, or one protected with a password. Only .xlsx and .xlsm files can be previewed.');
  }
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw NOT_XLSX;
  const zip = openZip(bytes);
  const workbook = await readWorkbookXml(zip);
  if (workbook.sheets.length === 0) throw new PreviewError('This workbook has no sheets to show.');
  let context = null;
  const load = async () => {
    context ??= { date1904: workbook.date1904, strings: await readSharedStrings(zip), formats: await readFormats(zip) };
    return context;
  };
  const cache = new Map();
  return {
    sheets: workbook.sheets.map((sheet) => ({ name: sheet.name })),
    readSheet(index) {
      const sheet = workbook.sheets[index];
      if (sheet === undefined) return Promise.reject(new PreviewError('That sheet is not in the file.'));
      if (!cache.has(index)) cache.set(index, load().then((shared) => readSheetXml(zip, sheet.path, shared, limits)));
      const pending = cache.get(index);
      // A failed read is not kept, so choosing the tab again tries again.
      pending.catch(() => cache.delete(index));
      return pending;
    },
  };
}
