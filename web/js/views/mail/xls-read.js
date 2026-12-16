/**
 * Reads an older Excel workbook (.xls, BIFF8: Excel 97 to 2003) into plain tables for the preview, with the same result shape as the
 * .xlsx reader so the same table view draws it. The file is an OLE2 container (cfb-read.js) with a "Workbook" stream of records.
 *
 * What is read: sheet names, order and hidden state (BOUNDSHEET), the shared strings with their continuation records (SST), and the
 * cells LABELSST, LABEL, NUMBER, RK, MULRK, FORMULA (the last saved number, text, boolean or error), BOOLERR; blank cells (BLANK,
 * MULBLANK) show nothing. A number is shown as stored unless its cell format is a date or a time (the format ids and FORMAT
 * records are looked at), which is shown as ISO text, in the 1900 and the 1904 date system.
 *
 * Refused with a message: files protected with a password (the FILEPASS record, or an encrypted package), and the older BIFF5 (Excel 95
 * and before), BIFF4 and earlier. Not read: styles, merged cells, charts, pictures, macros, and chart or macro sheets. DOM-free.
 */
import { openCfb } from './cfb-read.js';
import { PreviewError, TABLE_MAX_COLUMNS, TABLE_MAX_ROWS, XLSX_MAX_ENTRIES, XLSX_MAX_BYTES, capCell } from './table-model.js';
import { builtInFormatKind, formatKind, serialToText } from './xlsx-read.js';

const BOF = 0x0809;
const EOF = 0x000a;
const CONTINUE = 0x003c;
const FILEPASS = 0x002f;
const DATEMODE = 0x0022;
const FORMAT = 0x041e;
const XF = 0x00e0;
const BOUNDSHEET = 0x0085;
const SST = 0x00fc;
const LABELSST = 0x00fd;
const LABEL = 0x0204;
const NUMBER = 0x0203;
const RK = 0x027e;
const MULRK = 0x00bd;
const FORMULA = 0x0006;
const STRING = 0x0207;
const BOOLERR = 0x0205;
const SHARED_FORMULA = 0x04bc;
const ARRAY_FORMULA = 0x0221;
const TABLE_FORMULA = 0x0236;
const OLD_BOF_IDS = new Set([0x0009, 0x0209, 0x0409]);

const BIFF8 = 0x0600;
const WORKSHEET = 0x0000;
const SHEET_STREAM = 0x0010;
const MAX_SHARED_STRINGS = 1_000_000;
const MAX_SHEET_NAME = 100;
const MAX_FORMATS = 65_536;
/** Text kept per string before it is cut to the display limit; the rest of a huge string is skipped, not collected. */
const RAW_STRING_CHARS = 4096;
const ERRORS = new Map([[0x00, '#NULL!'], [0x07, '#DIV/0!'], [0x0f, '#VALUE!'], [0x17, '#REF!'], [0x1d, '#NAME?'], [0x24, '#NUM!'], [0x2a, '#N/A']]);

const damaged = () => new PreviewError('This file is damaged, or is not really an Excel workbook.');
const PASSWORD = () => new PreviewError('This workbook is protected with a password, so it cannot be previewed. Download it to open it.');

/** A number as the cell shows it: up to 15 significant digits (so 0.30000000000000004 is 0.3), no exponent for ordinary sizes. */
function plainNumber(value) {
  if (!Number.isFinite(value)) return '';
  return String(Number(value.toPrecision(15)));
}

/** A cursor over the data of one record, or of a string that a continuation record carries on. Reading past the end is damage. */
function createCursor(stream, segments) {
  let segment = 0;
  let position = segments[0]?.start ?? 0;
  const endOf = () => segments[segment]?.end ?? position;
  const next = () => {
    if (segment + 1 >= segments.length) return false;
    segment += 1;
    position = segments[segment].start;
    return true;
  };
  const need = (count) => {
    if (endOf() === position) next();
    if (endOf() - position < count) throw damaged();
  };
  const cursor = {
    left: () => endOf() - position,
    /** Whether all the data, in every segment, has been read. */
    done: () => position >= endOf() && segment + 1 >= segments.length,
    u8() {
      need(1);
      position += 1;
      return stream[position - 1];
    },
    u16() {
      need(2);
      position += 2;
      return stream[position - 2] | (stream[position - 1] << 8);
    },
    u32() {
      need(4);
      position += 4;
      return (stream[position - 4] | (stream[position - 3] << 8) | (stream[position - 2] << 16) | (stream[position - 1] << 24)) >>> 0;
    },
    skip(count) {
      let rest = count;
      while (rest > 0) {
        if (endOf() === position && !next()) return;
        const step = Math.min(rest, endOf() - position);
        position += step;
        rest -= step;
      }
    },
    /** Moves on to the next segment, for the characters of a string that a continuation record carries on. */
    advance: next,
    atEnd: () => position >= endOf(),
    /** `count` characters, `wide` for two bytes each, kept when they are within `keep`; the others are skipped. A pair of UTF-16 halves cut by a record boundary joins up again in the string. */
    chars(count, wide, keep) {
      const take = Math.max(0, Math.min(count, keep));
      let text = '';
      for (let at = 0; at < take; at += 1) text += String.fromCharCode(wide ? stream[position + at * 2] | (stream[position + at * 2 + 1] << 8) : stream[position + at]);
      cursor.skip(count * (wide ? 2 : 1));
      return text;
    },
  };
  return cursor;
}

/**
 * Reads an XLUnicodeString (a 16 bit length) or, with `short`, a ShortXLUnicodeString (an 8 bit length). Characters may be cut by a
 * continuation record, which then starts with a new "wide" flag; formatting runs and phonetic data are skipped.
 */
function readString(cursor, short = false) {
  const length = short ? cursor.u8() : cursor.u16();
  const flags = cursor.u8();
  let wide = (flags & 1) !== 0;
  const runs = (flags & 8) !== 0 ? cursor.u16() : 0;
  const extra = (flags & 4) !== 0 ? cursor.u32() : 0;
  let text = '';
  let remaining = length;
  while (remaining > 0) {
    if (cursor.atEnd()) {
      if (!cursor.advance()) throw damaged();
      wide = (cursor.u8() & 1) !== 0;
    }
    const fits = Math.min(remaining, Math.floor(cursor.left() / (wide ? 2 : 1)));
    if (fits === 0) throw damaged();
    text += cursor.chars(fits, wide, RAW_STRING_CHARS - text.length);
    remaining -= fits;
  }
  cursor.skip(runs * 4 + extra);
  return text;
}

/** The records of a stream from `start` on, one at a time: { id, start, end, next } or null at the end or at a record that is cut off. */
function recordAt(stream, position) {
  if (position + 4 > stream.length) return null;
  const length = stream[position + 2] | (stream[position + 3] << 8);
  const end = position + 4 + length;
  if (end > stream.length) return null;
  return { id: stream[position] | (stream[position + 1] << 8), start: position + 4, end, next: end };
}

const u16At = (stream, at) => stream[at] | (stream[at + 1] << 8);
const u32At = (stream, at) => (stream[at] | (stream[at + 1] << 8) | (stream[at + 2] << 16) | (stream[at + 3] << 24)) >>> 0;
const f64At = (stream, at) => new DataView(stream.buffer, stream.byteOffset + at, 8).getFloat64(0, true);

/** The number a 4 byte RK value stands for. */
function rkValue(rk) {
  let value;
  if ((rk & 2) !== 0) {
    value = rk >> 2;
  } else {
    const bits = new DataView(new ArrayBuffer(8));
    bits.setUint32(4, (rk & 0xfffffffc) >>> 0, true);
    value = bits.getFloat64(0, true);
  }
  return (rk & 1) !== 0 ? value / 100 : value;
}

/**
 * The data of a record that may go on in CONTINUE records after it, as the segments a cursor reads; `skip` bytes of the first record
 * (its fixed fields) are left out.
 */
function segmentsOf(stream, record, skip = 0) {
  const segments = [{ start: record.start + skip, end: record.end }];
  for (let more = recordAt(stream, record.next); more !== null && more.id === CONTINUE; more = recordAt(stream, more.next)) segments.push({ start: more.start, end: more.end });
  return segments;
}

/** Throws the PreviewError that tells why this stream cannot be read, or returns once its first record is a BIFF8 BOF. */
function checkBof(stream) {
  const first = recordAt(stream, 0);
  if (first === null) throw damaged();
  if (OLD_BOF_IDS.has(first.id)) throw new PreviewError('This is a very old Excel file (BIFF4 or older), which cannot be previewed here. Download it to open it.');
  if (first.id !== BOF || first.end - first.start < 4) throw damaged();
  if (u16At(stream, first.start) !== BIFF8) throw new PreviewError('This workbook was saved by Excel 95 or older (BIFF5), which cannot be previewed here. Download it to open it, or ask for an .xlsx or CSV copy.');
}

/** The workbook globals: date system, number formats, cell formats, sheets and shared strings. */
function readGlobals(stream) {
  checkBof(stream);
  const globals = { date1904: false, xfs: [], formats: new Map(), sheets: [], strings: [] };
  let depth = 0;
  for (let record = recordAt(stream, 0); record !== null; record = recordAt(stream, record.next)) {
    if (record.id === BOF) {
      depth += 1;
    } else if (record.id === EOF) {
      depth -= 1;
      if (depth <= 0) break;
    } else if (depth === 1) {
      switch (record.id) {
        case FILEPASS: throw PASSWORD();
        case DATEMODE: globals.date1904 = u16At(stream, record.start) === 1; break;
        case FORMAT: {
          if (globals.formats.size < MAX_FORMATS) globals.formats.set(u16At(stream, record.start), formatKind(readString(createCursor(stream, [{ start: record.start + 2, end: record.end }]))));
          break;
        }
        case XF: if (globals.xfs.length < MAX_FORMATS) globals.xfs.push(u16At(stream, record.start + 2)); break;
        case BOUNDSHEET: {
          if (record.end - record.start < 8 || globals.sheets.length >= XLSX_MAX_ENTRIES) break;
          const state = stream[record.start + 4];
          const kind = stream[record.start + 5];
          if (kind === WORKSHEET) {
            const name = readString(createCursor(stream, [{ start: record.start + 6, end: record.end }]), true);
            globals.sheets.push({ name: name.slice(0, MAX_SHEET_NAME), start: u32At(stream, record.start), hidden: state !== 0 });
          }
          break;
        }
        case SST: {
          const cursor = createCursor(stream, segmentsOf(stream, record, 8));
          const unique = Math.min(u32At(stream, record.start + 4), MAX_SHARED_STRINGS);
          for (let index = 0; index < unique && !cursor.done(); index += 1) globals.strings.push(capCell(readString(cursor)));
          break;
        }
        default: break;
      }
    }
  }
  return globals;
}

/** The format kind ('date', 'time', 'datetime' or null) of the cell format with this index. */
function formatKindOf(globals, xf) {
  const id = globals.xfs[xf];
  if (id === undefined) return null;
  return globals.formats.has(id) ? globals.formats.get(id) : builtInFormatKind(id);
}

/** One worksheet: its rows of text, with the same limits and result as the .xlsx reader. */
function readSheet(stream, globals, sheet, { maxRows, maxColumns }) {
  if (sheet.start >= stream.length) throw damaged();
  const first = recordAt(stream, sheet.start);
  if (first === null || first.id !== BOF || u16At(stream, first.start + 2) !== SHEET_STREAM) throw damaged();
  const rows = [];
  let rowsCut = false;
  let columnsCut = false;
  let widest = 0;
  let pending = null;

  const put = (row, column, text) => {
    if (text === '') return;
    if (row >= maxRows) {
      rowsCut = true;
    } else if (column >= maxColumns) {
      columnsCut = true;
    } else {
      (rows[row] ??= [])[column] = text;
      if (column + 1 > widest) widest = column + 1;
    }
  };
  const numberAt = (row, column, xf, value) => {
    const kind = formatKindOf(globals, xf);
    put(row, column, (kind === null ? null : serialToText(value, kind, globals.date1904)) ?? plainNumber(value));
  };

  let depth = 0;
  for (let record = recordAt(stream, sheet.start); record !== null; record = recordAt(stream, record.next)) {
    const { id, start, end } = record;
    if (id === BOF) {
      depth += 1;
      continue;
    }
    if (id === EOF) {
      depth -= 1;
      if (depth <= 0) break;
      continue;
    }
    if (depth !== 1) continue;
    const size = end - start;
    if (id !== FORMULA && id !== STRING && id !== SHARED_FORMULA && id !== ARRAY_FORMULA && id !== TABLE_FORMULA) pending = null;
    switch (id) {
      case LABELSST: {
        if (size < 10) break;
        put(u16At(stream, start), u16At(stream, start + 2), globals.strings[u32At(stream, start + 6)] ?? '');
        break;
      }
      case LABEL: {
        if (size < 8) break;
        put(u16At(stream, start), u16At(stream, start + 2), capCell(readString(createCursor(stream, segmentsOf(stream, record, 6)))));
        break;
      }
      case NUMBER: if (size >= 14) numberAt(u16At(stream, start), u16At(stream, start + 2), u16At(stream, start + 4), f64At(stream, start + 6)); break;
      case RK: if (size >= 10) numberAt(u16At(stream, start), u16At(stream, start + 2), u16At(stream, start + 4), rkValue(u32At(stream, start + 6))); break;
      case MULRK: {
        const row = u16At(stream, start);
        const firstColumn = u16At(stream, start + 2);
        const count = Math.floor((size - 6) / 6);
        for (let index = 0; index < count; index += 1) numberAt(row, firstColumn + index, u16At(stream, start + 4 + index * 6), rkValue(u32At(stream, start + 6 + index * 6)));
        break;
      }
      case BOOLERR: {
        if (size < 8) break;
        const text = stream[start + 7] === 0 ? (stream[start + 6] === 0 ? 'FALSE' : 'TRUE') : (ERRORS.get(stream[start + 6]) ?? '#ERROR!');
        put(u16At(stream, start), u16At(stream, start + 2), text);
        break;
      }
      case FORMULA: {
        if (size < 20) break;
        const row = u16At(stream, start);
        const column = u16At(stream, start + 2);
        pending = null;
        if (u16At(stream, start + 12) !== 0xffff) {
          numberAt(row, column, u16At(stream, start + 4), f64At(stream, start + 6));
        } else if (stream[start + 6] === 0) {
          pending = { row, column };
        } else if (stream[start + 6] === 1) {
          put(row, column, stream[start + 8] === 0 ? 'FALSE' : 'TRUE');
        } else if (stream[start + 6] === 2) {
          put(row, column, ERRORS.get(stream[start + 8]) ?? '#ERROR!');
        }
        break;
      }
      case STRING: {
        if (pending !== null && size >= 3) put(pending.row, pending.column, capCell(readString(createCursor(stream, segmentsOf(stream, record)))));
        pending = null;
        break;
      }
      default: break;
    }
  }

  const lines = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index] ?? [];
    lines.push(Array.from({ length: widest }, (_unused, at) => row[at] ?? ''));
  }
  return { rows: lines, columnCount: widest, rowsCut, columnsCut };
}

/**
 * Opens an older workbook. Throws PreviewError (with a message fit to show) for anything that is not a readable BIFF8 .xls within the limits.
 * @param {Uint8Array} bytes
 * @returns {Promise<{sheets: {name: string}[], readSheet: (index: number) => Promise<{rows: string[][], columnCount: number, rowsCut: boolean, columnsCut: boolean}>}>}
 */
export async function openXls(bytes, limits = { maxRows: TABLE_MAX_ROWS, maxColumns: TABLE_MAX_COLUMNS }) {
  const container = openCfb(bytes, { maxBytes: XLSX_MAX_BYTES });
  if (container.hasStream('EncryptedPackage') || container.hasStream('EncryptionInfo')) throw PASSWORD();
  const hasBook = container.hasStream('Workbook');
  if (!hasBook && !container.hasStream('Book')) {
    throw new PreviewError(container.hasStream('WordDocument') ? 'This is a Word file, not an Excel workbook.' : 'This file does not hold an Excel workbook.');
  }
  const stream = container.readStream(hasBook ? 'Workbook' : 'Book');
  const globals = readGlobals(stream);
  const visible = globals.sheets.filter((sheet) => !sheet.hidden);
  const sheets = visible.length > 0 ? visible : globals.sheets;
  if (sheets.length === 0) throw new PreviewError('This workbook has no sheets to show.');
  const cache = new Map();
  return {
    sheets: sheets.map((sheet) => ({ name: sheet.name })),
    async readSheet(index) {
      const sheet = sheets[index];
      if (sheet === undefined) throw new PreviewError('That sheet is not in the file.');
      if (!cache.has(index)) cache.set(index, readSheet(stream, globals, sheet, limits));
      return cache.get(index);
    },
  };
}
