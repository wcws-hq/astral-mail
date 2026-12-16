/**
 * Builds older Office files by hand, for the mock server and the preview tests: a compound file (OLE2 container, with a mini stream, a
 * FAT and, when it is big enough, a DIFAT) and, on top of it, a small BIFF8 .xls workbook. Not a general writer: it makes just what the
 * reader in web/js/views/mail/cfb-read.js and xls-read.js has to understand.
 */

export interface CfbStream {
  name: string;
  data: Buffer;
}

const END = 0xfffffffe;
const FREE = 0xffffffff;
const FATSECT = 0xfffffffd;
const DIFSECT = 0xfffffffc;
const MINI_CUTOFF = 4096;
const MINI_SIZE = 64;

const u16 = (value: number): Buffer => {
  const out = Buffer.alloc(2);
  out.writeUInt16LE(value);
  return out;
};
const u32 = (value: number): Buffer => {
  const out = Buffer.alloc(4);
  out.writeUInt32LE(value >>> 0);
  return out;
};
const pad = (data: Buffer, unit: number): Buffer => (data.length % unit === 0 && data.length > 0 ? data : Buffer.concat([data, Buffer.alloc(unit - (data.length % unit || unit))]));

function directoryEntry(name: string, type: number, start: number, size: number, links: { child?: number; right?: number } = {}): Buffer {
  const entry = Buffer.alloc(128);
  entry.write(name, 0, 'utf16le');
  entry.writeUInt16LE(name.length * 2 + 2, 64);
  entry[66] = type;
  entry[67] = 1;
  entry.writeUInt32LE(FREE, 68);
  entry.writeUInt32LE(links.right ?? FREE, 72);
  entry.writeUInt32LE(links.child ?? FREE, 76);
  entry.writeUInt32LE(start >>> 0, 116);
  entry.writeUInt32LE(size, 120);
  return entry;
}

/** A compound file holding `streams`. `sectorShift` 12 makes the version 4 layout with 4096 byte sectors. */
export function buildCfb(streams: CfbStream[], { sectorShift = 9 }: { sectorShift?: 9 | 12 } = {}): Buffer {
  const sectorSize = 1 << sectorShift;
  const perSector = sectorSize / 4;
  const mini = streams.filter((stream) => stream.data.length < MINI_CUTOFF);
  const big = streams.filter((stream) => stream.data.length >= MINI_CUTOFF);

  // The mini stream: the small streams, each in 64 byte units, chained in the mini FAT.
  const miniFat: number[] = [];
  const miniChunks: Buffer[] = [];
  const starts = new Map<CfbStream, number>();
  for (const stream of mini) {
    const units = Math.max(1, Math.ceil(stream.data.length / MINI_SIZE));
    starts.set(stream, stream.data.length === 0 ? END : miniFat.length);
    for (let unit = 0; unit < units; unit += 1) miniFat.push(unit === units - 1 ? END : miniFat.length + 1);
    miniChunks.push(pad(stream.data, MINI_SIZE));
  }
  const miniStream = Buffer.concat(miniChunks);
  const miniFatBytes = Buffer.concat(miniFat.map(u32));

  const sectors: Buffer[] = [];
  const fat: number[] = [];
  const addChain = (data: Buffer): number => {
    if (data.length === 0) return END;
    const first = sectors.length;
    const count = Math.ceil(data.length / sectorSize);
    for (let at = 0; at < count; at += 1) {
      const chunk = Buffer.alloc(sectorSize);
      data.copy(chunk, 0, at * sectorSize, Math.min(data.length, (at + 1) * sectorSize));
      sectors.push(chunk);
      fat.push(at === count - 1 ? END : sectors.length);
    }
    return first;
  };
  for (const stream of big) starts.set(stream, addChain(stream.data));
  const miniStreamStart = addChain(miniStream);
  const miniFatStart = addChain(miniFatBytes);

  const entries = [directoryEntry('Root Entry', 5, miniStreamStart, miniStream.length, { child: streams.length > 0 ? 1 : FREE })];
  streams.forEach((stream, index) => entries.push(directoryEntry(stream.name, 2, starts.get(stream) ?? END, stream.data.length, { right: index + 1 < streams.length ? index + 2 : FREE })));
  const directoryStart = addChain(Buffer.concat(entries.concat(Array.from({ length: (sectorSize / 128 - (entries.length % (sectorSize / 128))) % (sectorSize / 128) }, () => directoryEntry('', 0, 0, 0)))));

  // The FAT describes every sector, itself and the DIFAT included, so how many it takes is worked out by trying.
  let fatSectors = 1;
  let difatSectors = 0;
  for (;;) {
    const total = sectors.length + fatSectors + difatSectors;
    const needed = Math.ceil(total / perSector);
    const needDifat = needed > 109 ? Math.ceil((needed - 109) / (perSector - 1)) : 0;
    if (needed === fatSectors && needDifat === difatSectors) break;
    fatSectors = needed;
    difatSectors = needDifat;
  }
  const firstDifat = sectors.length;
  const firstFat = firstDifat + difatSectors;
  for (let at = 0; at < difatSectors; at += 1) fat.push(DIFSECT);
  for (let at = 0; at < fatSectors; at += 1) fat.push(FATSECT);
  const fatBuffer = Buffer.alloc(fatSectors * sectorSize, 0xff);
  fat.forEach((value, index) => fatBuffer.writeUInt32LE(value >>> 0, index * 4));

  const fatIds = Array.from({ length: fatSectors }, (_unused, at) => firstFat + at);
  const difatBuffers: Buffer[] = [];
  for (let at = 0; at < difatSectors; at += 1) {
    const sector = Buffer.alloc(sectorSize, 0xff);
    fatIds.slice(109 + at * (perSector - 1), 109 + (at + 1) * (perSector - 1)).forEach((id, slot) => sector.writeUInt32LE(id, slot * 4));
    sector.writeUInt32LE(at + 1 < difatSectors ? firstDifat + at + 1 : END, (perSector - 1) * 4);
    difatBuffers.push(sector);
  }

  const header = Buffer.alloc(sectorSize);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header);
  header.writeUInt16LE(0x3e, 24);
  header.writeUInt16LE(sectorShift === 9 ? 3 : 4, 26);
  header.writeUInt16LE(0xfffe, 28);
  header.writeUInt16LE(sectorShift, 30);
  header.writeUInt16LE(6, 32);
  header.writeUInt32LE(fatSectors, 44);
  header.writeUInt32LE(directoryStart, 48);
  header.writeUInt32LE(MINI_CUTOFF, 56);
  header.writeUInt32LE(miniFatBytes.length === 0 ? END : miniFatStart, 60);
  header.writeUInt32LE(Math.ceil(miniFatBytes.length / sectorSize), 64);
  header.writeUInt32LE(difatSectors === 0 ? END : firstDifat, 68);
  header.writeUInt32LE(difatSectors, 72);
  for (let slot = 0; slot < 109; slot += 1) header.writeUInt32LE(fatIds[slot] ?? FREE, 76 + slot * 4);
  return Buffer.concat([header, ...sectors, ...difatBuffers, fatBuffer]);
}

// ------------------------------------------------------------------ BIFF8 workbook

export type XlsCell =
  | { t: 'str'; row: number; col: number; text: string; xf?: number }
  | { t: 'label'; row: number; col: number; text: string }
  | { t: 'num'; row: number; col: number; value: number; xf?: number }
  | { t: 'rk'; row: number; col: number; rk: number; xf?: number }
  | { t: 'mulrk'; row: number; col: number; rks: number[]; xf?: number }
  | { t: 'formula'; row: number; col: number; value: number | string | boolean | { error: number }; xf?: number }
  | { t: 'bool'; row: number; col: number; value: boolean }
  | { t: 'err'; row: number; col: number; code: number }
  | { t: 'blank'; row: number; col: number }
  | { t: 'mulblank'; row: number; col: number; count: number };

export interface XlsSheet {
  name: string;
  cells: XlsCell[];
  hidden?: boolean;
  /** 0 is a worksheet (the default), 2 a chart sheet. */
  kind?: number;
}

export interface XlsOptions {
  sheets: XlsSheet[];
  /** Custom number formats (FORMAT records). */
  formats?: { id: number; code: string }[];
  /** The number format id of each cell format (XF record); a cell's `xf` is an index into this list. */
  xfs?: number[];
  date1904?: boolean;
  /** Adds a FILEPASS record, the way a password protected workbook has one. */
  encrypted?: boolean;
  /** 0x0600 (BIFF8, the default) or 0x0500 (BIFF5). */
  version?: number;
  /** The stream name: "Workbook" (the default) or "Book". */
  streamName?: string;
  /** Largest SST record before it goes on in a CONTINUE record (8224 is Excel's own). */
  maxSstRecord?: number;
  /** Writes every string as UTF-16 even when it is plain Latin-1. */
  wide?: boolean;
  /** Gives every shared string formatting runs and phonetic data, the way Excel does for rich text. */
  richStrings?: boolean;
}

export const DEFAULT_XFS = [...Array.from({ length: 16 }, () => 0), 14, 22, 20, 164];

const record = (id: number, data: Buffer = Buffer.alloc(0)): Buffer => Buffer.concat([u16(id), u16(data.length), data]);

/** An XLUnicodeString (16 bit length) or, with `short`, a ShortXLUnicodeString (8 bit length). */
function unicodeString(text: string, { short = false, wide = false } = {}): Buffer {
  const needsWide = wide || /[\u0100-\uffff]/.test(text);
  const length = short ? Buffer.from([text.length]) : u16(text.length);
  return Buffer.concat([length, Buffer.from([needsWide ? 1 : 0]), needsWide ? Buffer.from(text, 'utf16le') : Buffer.from(text, 'latin1')]);
}

/**
 * The SST record, and the CONTINUE records that carry it on when it is longer than `max`. A string cut in the middle of its characters
 * starts the next record with a new "wide" flag. With `rich`, every string has formatting runs and phonetic data after its characters.
 */
function sstRecords(strings: string[], max: number, wide: boolean, rich: boolean): Buffer[] {
  const records: Buffer[] = [];
  let current = Buffer.concat([u32(strings.length), u32(strings.length)]);
  let id = 0x00fc;
  const flush = () => {
    records.push(record(id, current));
    id = 0x003c;
    current = Buffer.alloc(0);
  };
  const RUNS = 2;
  const EXTRA = 5;
  for (const text of strings) {
    const needsWide = wide || /[\u0100-\uffff]/.test(text);
    if (current.length + 3 + (rich ? 6 : 0) > max) flush();
    current = Buffer.concat([current, u16(text.length), Buffer.from([(needsWide ? 1 : 0) | (rich ? 0x0c : 0)]), ...(rich ? [u16(RUNS), u32(EXTRA)] : [])]);
    const size = needsWide ? 2 : 1;
    let done = 0;
    while (done < text.length) {
      const room = Math.floor((max - current.length) / size);
      if (room <= 0) {
        flush();
        current = Buffer.from([needsWide ? 1 : 0]);
        continue;
      }
      const piece = text.slice(done, done + room);
      current = Buffer.concat([current, needsWide ? Buffer.from(piece, 'utf16le') : Buffer.from(piece, 'latin1')]);
      done += piece.length;
    }
    // The formatting runs and the phonetic data may be cut by a record boundary too, with no flag byte in front of the rest.
    for (let left = rich ? RUNS * 4 + EXTRA : 0; left > 0;) {
      if (max - current.length <= 0) flush();
      const take = Math.min(left, max - current.length);
      current = Buffer.concat([current, Buffer.alloc(take, 0x07)]);
      left -= take;
    }
  }
  flush();
  return records;
}

const bof = (version: number, type: number): Buffer => record(0x0809, Buffer.concat([u16(version), u16(type), u16(0x0dbb), u16(0x07cc), u32(0), u32(0x06)]));

function cellRecords(cell: XlsCell, sst: Map<string, number>): Buffer[] {
  const head = (xf = 15): Buffer => Buffer.concat([u16(cell.row), u16(cell.col), u16(xf)]);
  switch (cell.t) {
    case 'str': return [record(0x00fd, Buffer.concat([head(cell.xf), u32(sst.get(cell.text) ?? 0)]))];
    case 'label': return [record(0x0204, Buffer.concat([head(), unicodeString(cell.text)]))];
    case 'num': {
      const value = Buffer.alloc(8);
      value.writeDoubleLE(cell.value);
      return [record(0x0203, Buffer.concat([head(cell.xf), value]))];
    }
    case 'rk': return [record(0x027e, Buffer.concat([head(cell.xf), u32(cell.rk)]))];
    case 'mulrk': return [record(0x00bd, Buffer.concat([u16(cell.row), u16(cell.col), ...cell.rks.map((rk) => Buffer.concat([u16(cell.xf ?? 15), u32(rk)])), u16(cell.col + cell.rks.length - 1)]))];
    case 'formula': {
      const result = Buffer.alloc(8);
      let extra: Buffer[] = [];
      if (typeof cell.value === 'number') {
        result.writeDoubleLE(cell.value);
      } else {
        result.writeUInt16LE(0xffff, 6);
        if (typeof cell.value === 'string') {
          result[0] = cell.value === '' ? 3 : 0;
          if (cell.value !== '') extra = [record(0x0207, unicodeString(cell.value))];
        } else if (typeof cell.value === 'boolean') {
          result[0] = 1;
          result[2] = cell.value ? 1 : 0;
        } else {
          result[0] = 2;
          result[2] = cell.value.error;
        }
      }
      return [record(0x0006, Buffer.concat([head(cell.xf), result, u16(0), u32(0), u16(0)])), ...extra];
    }
    case 'bool': return [record(0x0205, Buffer.concat([head(), Buffer.from([cell.value ? 1 : 0, 0])]))];
    case 'err': return [record(0x0205, Buffer.concat([head(), Buffer.from([cell.code, 1])]))];
    case 'blank': return [record(0x0201, head())];
    case 'mulblank': return [record(0x00be, Buffer.concat([u16(cell.row), u16(cell.col), ...Array.from({ length: cell.count }, () => u16(15)), u16(cell.col + cell.count - 1)]))];
  }
}

/** The bytes of a BIFF8 workbook stream (what goes inside the "Workbook" stream of an .xls). */
export function buildWorkbookStream(options: XlsOptions): Buffer {
  const version = options.version ?? 0x0600;
  const xfs = options.xfs ?? DEFAULT_XFS;
  const strings: string[] = [];
  const sst = new Map<string, number>();
  for (const sheet of options.sheets) for (const cell of sheet.cells) if (cell.t === 'str' && !sst.has(cell.text)) {
    sst.set(cell.text, strings.length);
    strings.push(cell.text);
  }
  const sheetStreams = options.sheets.map((sheet) => Buffer.concat([bof(version, 0x0010), ...sheet.cells.flatMap((cell) => cellRecords(cell, sst)), record(0x000a)]));

  const build = (offsets: number[]): Buffer => Buffer.concat([
    bof(version, 0x0005),
    ...(options.encrypted ? [record(0x002f, Buffer.alloc(6))] : []),
    record(0x0022, u16(options.date1904 ? 1 : 0)),
    ...(options.formats ?? []).map((format) => record(0x041e, Buffer.concat([u16(format.id), unicodeString(format.code)]))),
    ...xfs.map((format) => record(0x00e0, Buffer.concat([u16(0), u16(format), Buffer.alloc(16)]))),
    ...options.sheets.map((sheet, index) => record(0x0085, Buffer.concat([u32(offsets[index] ?? 0), Buffer.from([sheet.hidden ? 1 : 0, sheet.kind ?? 0]), unicodeString(sheet.name, { short: true, wide: options.wide })]))),
    ...(strings.length > 0 ? sstRecords(strings, options.maxSstRecord ?? 8224, options.wide ?? false, options.richStrings ?? false) : []),
    record(0x000a),
  ]);
  const globalsLength = build([]).length;
  const offsets: number[] = [];
  let at = globalsLength;
  for (const sheet of sheetStreams) {
    offsets.push(at);
    at += sheet.length;
  }
  return Buffer.concat([build(offsets), ...sheetStreams]);
}

/** A complete .xls file: the workbook stream inside a compound file. */
export function buildXls(options: XlsOptions): Buffer {
  const stream = buildWorkbookStream(options);
  // Excel pads the stream to a whole 4096 bytes at least, which also keeps it out of the mini stream.
  const padded = stream.length >= MINI_CUTOFF ? stream : Buffer.concat([stream, Buffer.alloc(MINI_CUTOFF - stream.length)]);
  return buildCfb([{ name: options.streamName ?? 'Workbook', data: padded }]);
}

/** RK encodings for the tests: an integer, a plain double, and either divided by 100. */
export const rkInteger = (value: number, hundredths = false): number => ((value << 2) | 2 | (hundredths ? 1 : 0)) >>> 0;
export function rkDouble(value: number, hundredths = false): number {
  const bits = Buffer.alloc(8);
  bits.writeDoubleLE(value);
  return ((bits.readUInt32LE(4) & 0xfffffffc) | (hundredths ? 1 : 0)) >>> 0;
}

export const FREE_SECTOR = FREE;
export { END as END_OF_CHAIN };
