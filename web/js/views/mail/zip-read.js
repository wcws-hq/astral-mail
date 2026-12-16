/**
 * A small, careful reader for the zip files that Office documents are, using only the browser's own DecompressionStream.
 *
 * It reads the central directory (the list at the end of the file) and unpacks parts one at a time, when asked. Stored and
 * deflated parts are supported; encryption, ZIP64 and every other method are refused. The limits make a hostile file harmless:
 *  - the file may be at most `maxFileBytes`, hold at most `maxEntries` parts, and declare at most `maxUnpackedBytes` in total;
 *  - a part that unpacks to more than it declared (the way a zip bomb lies) is cut off as soon as the extra byte appears, and
 *    everything unpacked from one archive counts against the same total;
 *  - a part whose name is absolute, has a drive letter, a backslash, a NUL or a ".." segment, or appears twice, refuses the file.
 * Nothing is written anywhere and nothing is sent anywhere. DOM-free.
 */
import { PreviewError, XLSX_MAX_BYTES, XLSX_MAX_ENTRIES, XLSX_MAX_UNPACKED_BYTES } from './table-model.js';

export const ZIP_LIMITS = { maxFileBytes: XLSX_MAX_BYTES, maxUnpackedBytes: XLSX_MAX_UNPACKED_BYTES, maxEntries: XLSX_MAX_ENTRIES };

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_SIZE = 22;
const CENTRAL_SIZE = 46;
const LOCAL_SIZE = 30;
const MAX_COMMENT = 0xffff;
const ZIP64_MARK = 0xffffffff;
const ENCRYPTED = 0x1;
const STORED = 0;
const DEFLATED = 8;

const damaged = () => new PreviewError('This file is damaged, or is not really a zip-based Office file.');

/** Whether this browser can unpack deflate-raw data. */
const canUnpack = () => typeof DecompressionStream === 'function';

function checkName(name) {
  const unsafe = name === '' || name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.includes('\\') || name.includes('\0') || name.split('/').includes('..');
  if (unsafe) throw new PreviewError('This file has a part with an unsafe name, so it was not opened.');
}

/** Packed bytes handed to the unpacker at a time. Deflate grows at most about 1032 times, so one slice adds at most some 16 MB before the limit is looked at. */
const INFLATE_SLICE = 16 * 1024;

/** Unpacks deflate-raw `data`, giving up as soon as more than `limit` bytes come out. */
async function inflate(data, limit) {
  if (!canUnpack()) throw new PreviewError('This browser cannot unpack Office files. Download the file to open it.');
  let fed = 0;
  const source = new ReadableStream({
    // A slice at a time, and only when the unpacker asks: a browser unpacks all it was handed before the loop below sees any of it.
    pull(controller) {
      controller.enqueue(data.subarray(fed, fed + INFLATE_SLICE));
      fed += INFLATE_SLICE;
      if (fed >= data.length) controller.close();
    },
  });
  const reader = source.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        throw new PreviewError('This file unpacks to more data than it says it holds, so it was not opened.');
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof PreviewError) throw error;
    throw damaged();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/**
 * Opens a zip held in memory. Throws PreviewError for anything that is not a plain, small, well formed zip.
 * @param {Uint8Array} bytes
 * @param {{maxFileBytes: number, maxUnpackedBytes: number, maxEntries: number}} [limits]
 * @returns {{names: string[], has: (name: string) => boolean, sizeOf: (name: string) => number, read: (name: string) => Promise<Uint8Array>, readText: (name: string) => Promise<string>}}
 */
export function openZip(bytes, limits = ZIP_LIMITS) {
  if (bytes.length > limits.maxFileBytes) throw new PreviewError(`This file is larger than the ${Math.round(limits.maxFileBytes / (1024 * 1024))} MB that can be previewed. Download it to open it.`);
  if (bytes.length < EOCD_SIZE) throw damaged();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  let eocd = -1;
  for (let index = bytes.length - EOCD_SIZE; index >= Math.max(0, bytes.length - EOCD_SIZE - MAX_COMMENT); index -= 1) {
    if (view.getUint32(index, true) === EOCD_SIGNATURE && index + EOCD_SIZE + view.getUint16(index + 20, true) <= bytes.length) {
      eocd = index;
      break;
    }
  }
  if (eocd < 0) throw damaged();
  const total = view.getUint16(eocd + 10, true);
  const directorySize = view.getUint32(eocd + 12, true);
  const directoryOffset = view.getUint32(eocd + 16, true);
  if (view.getUint16(eocd + 4, true) !== 0 || view.getUint16(eocd + 6, true) !== 0 || view.getUint16(eocd + 8, true) !== total) throw new PreviewError('Zip files in several parts are not supported.');
  if (total === 0xffff || directorySize === ZIP64_MARK || directoryOffset === ZIP64_MARK) throw new PreviewError('ZIP64 files are not supported.');
  if (total > limits.maxEntries) throw new PreviewError(`This file holds more than ${limits.maxEntries} parts, so it was not opened.`);
  if (directoryOffset + directorySize > eocd) throw damaged();

  const entries = new Map();
  const decoder = new TextDecoder('utf-8');
  let declared = 0;
  let cursor = directoryOffset;
  for (let count = 0; count < total; count += 1) {
    if (cursor + CENTRAL_SIZE > eocd || view.getUint32(cursor, true) !== CENTRAL_SIGNATURE) throw damaged();
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const packed = view.getUint32(cursor + 20, true);
    const size = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const nameEnd = cursor + CENTRAL_SIZE + nameLength;
    if (nameEnd + extraLength + commentLength > eocd) throw damaged();
    const name = decoder.decode(bytes.subarray(cursor + CENTRAL_SIZE, nameEnd));
    cursor = nameEnd + extraLength + commentLength;
    checkName(name);
    if (name.endsWith('/')) continue;
    if (entries.has(name)) throw new PreviewError('This file lists the same part twice, so it was not opened.');
    if (packed === ZIP64_MARK || size === ZIP64_MARK || localOffset === ZIP64_MARK) throw new PreviewError('ZIP64 files are not supported.');
    declared += size;
    if (size > limits.maxUnpackedBytes || declared > limits.maxUnpackedBytes) throw new PreviewError(`This file unpacks to more than ${Math.round(limits.maxUnpackedBytes / (1024 * 1024))} MB, so it was not opened.`);
    entries.set(name, { flags, method, packed, size, localOffset });
  }

  let unpacked = 0;

  /** The unpacked bytes of one part. */
  async function read(name) {
    const entry = entries.get(name);
    if (entry === undefined) throw new PreviewError(`This file is missing a part it needs (${name}).`);
    if ((entry.flags & ENCRYPTED) !== 0) throw new PreviewError('This file is protected with a password.');
    const at = entry.localOffset;
    if (at + LOCAL_SIZE > bytes.length || view.getUint32(at, true) !== LOCAL_SIGNATURE) throw damaged();
    const start = at + LOCAL_SIZE + view.getUint16(at + 26, true) + view.getUint16(at + 28, true);
    const end = start + entry.packed;
    if (end > directoryOffset || end > bytes.length) throw damaged();
    if (unpacked + entry.size > limits.maxUnpackedBytes) throw new PreviewError('This file unpacks to too much data, so it was not opened.');
    const packed = bytes.subarray(start, end);
    let out;
    if (entry.method === STORED) {
      if (entry.packed !== entry.size) throw damaged();
      out = packed;
    } else if (entry.method === DEFLATED) {
      out = await inflate(packed, entry.size);
      if (out.length !== entry.size) throw damaged();
    } else {
      throw new PreviewError('This file uses a compression method that is not supported.');
    }
    unpacked += out.length;
    return out;
  }

  return {
    names: [...entries.keys()],
    has: (name) => entries.has(name),
    /** What a part unpacks to, as the file declares it (and unpacking never gives more); -1 for a part that is not there. */
    sizeOf: (name) => entries.get(name)?.size ?? -1,
    read,
    async readText(name) {
      const data = await read(name);
      // A byte order mark is not part of the text.
      return new TextDecoder('utf-8').decode(data);
    },
  };
}
