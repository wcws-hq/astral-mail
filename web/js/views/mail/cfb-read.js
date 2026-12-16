/**
 * A small, careful reader for the Compound File Binary container (OLE2) that older Office files (.xls, .doc, .ppt) are stored in.
 * It reads the header, the sector chains (the FAT, the DIFAT and the mini FAT) and the directory, and hands out named streams.
 *
 * The file is untrusted, so every number in it is checked before it is used:
 *  - the file may be at most `maxBytes` long, and every sector number has to point inside the file;
 *  - a chain of sectors is followed with a visited mark, so a chain that loops is refused, and it can never be longer than the
 *    file has sectors (which also bounds how much memory a stream can ask for);
 *  - a stream whose size is more than its chain holds is refused, and no stream is bigger than the file itself;
 *  - the directory is read as a plain list of entries (never by following its tree), so a tree that loops cannot hang the reader.
 * Nothing is written anywhere and nothing is sent anywhere. DOM-free.
 */
import { PreviewError } from './table-model.js';

const HEADER_SIZE = 512;
const DIRECTORY_ENTRY = 128;
const MAX_DIFAT_IN_HEADER = 109;
const END_OF_CHAIN = 0xfffffffe;
const FREE = 0xffffffff;
const FIRST_SPECIAL = 0xfffffffa;
const STREAM = 2;
const ROOT = 5;
const SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

const damaged = () => new PreviewError('This file is damaged, or is not really an older Office file.');

/**
 * Opens a compound file held in memory. Throws PreviewError for anything that is not a plain, well formed one within the limit.
 * @param {Uint8Array} bytes
 * @param {{maxBytes: number}} limits
 * @returns {{names: string[], hasStream: (name: string) => boolean, readStream: (name: string) => Uint8Array}}
 */
export function openCfb(bytes, { maxBytes }) {
  if (bytes.length > maxBytes) throw new PreviewError(`This file is larger than the ${Math.round(maxBytes / (1024 * 1024))} MB that can be previewed. Download it to open it.`);
  if (bytes.length < HEADER_SIZE || !SIGNATURE.every((byte, index) => bytes[index] === byte)) throw damaged();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint16(28, true) !== 0xfffe) throw damaged();
  const sectorShift = view.getUint16(30, true);
  const miniShift = view.getUint16(32, true);
  if ((sectorShift !== 9 && sectorShift !== 12) || miniShift !== 6) throw damaged();
  const sectorSize = 1 << sectorShift;
  const miniSize = 1 << miniShift;
  const fatCount = view.getUint32(44, true);
  const directoryStart = view.getUint32(48, true);
  const miniCutoff = view.getUint32(56, true);
  const miniFatStart = view.getUint32(60, true);
  const miniFatCount = view.getUint32(64, true);
  const difatStart = view.getUint32(68, true);
  const difatCount = view.getUint32(72, true);
  // Sector n starts at (n + 1) * sectorSize: the header takes the place of the first sector (512 bytes, or a whole 4096 byte sector).
  const sectorCount = Math.floor(bytes.length / sectorSize) - 1;
  if (fatCount === 0 || fatCount > sectorCount || difatCount > sectorCount || miniFatCount > sectorCount) throw damaged();

  /** Where sector `index` starts in the file; refuses a sector that is not entirely inside it. */
  const offsetOf = (index) => {
    if (index >= sectorCount) throw damaged();
    return (index + 1) * sectorSize;
  };
  const entriesPerSector = sectorSize / 4;

  // The list of FAT sectors: the first 109 are in the header, the rest in a chain of DIFAT sectors.
  const fatSectors = [];
  for (let slot = 0; slot < MAX_DIFAT_IN_HEADER && fatSectors.length < fatCount; slot += 1) {
    const sector = view.getUint32(76 + slot * 4, true);
    if (sector === FREE) break;
    fatSectors.push(sector);
  }
  let difat = difatStart;
  const seenDifat = new Set();
  for (let hops = 0; fatSectors.length < fatCount && difat !== END_OF_CHAIN && difat !== FREE; hops += 1) {
    if (hops >= difatCount || seenDifat.has(difat)) throw damaged();
    seenDifat.add(difat);
    const at = offsetOf(difat);
    for (let slot = 0; slot < entriesPerSector - 1 && fatSectors.length < fatCount; slot += 1) {
      const sector = view.getUint32(at + slot * 4, true);
      if (sector === FREE) break;
      fatSectors.push(sector);
    }
    difat = view.getUint32(at + (entriesPerSector - 1) * 4, true);
  }
  if (fatSectors.length < fatCount) throw damaged();

  const fat = new Uint32Array(fatCount * entriesPerSector);
  fatSectors.forEach((sector, position) => {
    const at = offsetOf(sector);
    for (let slot = 0; slot < entriesPerSector; slot += 1) fat[position * entriesPerSector + slot] = view.getUint32(at + slot * 4, true);
  });

  /** The sectors of a chain starting at `start`, refusing a loop, a link outside the file and a chain longer than the file. */
  const chainOf = (table, start, limit) => {
    const chain = [];
    const seen = new Uint8Array(table.length);
    let sector = start;
    while (sector !== END_OF_CHAIN) {
      if (sector >= FIRST_SPECIAL || sector >= table.length || seen[sector] === 1 || chain.length >= limit) throw damaged();
      seen[sector] = 1;
      chain.push(sector);
      sector = table[sector];
    }
    return chain;
  };

  /** The first `size` bytes of the sectors in `chain`, or all of them when `size` is left out. */
  const gather = (chain, size = chain.length * sectorSize) => {
    if (size > chain.length * sectorSize) throw damaged();
    const out = new Uint8Array(size);
    for (let at = 0; at < chain.length && at * sectorSize < size; at += 1) {
      const from = offsetOf(chain[at]);
      out.set(bytes.subarray(from, from + Math.min(sectorSize, size - at * sectorSize)), at * sectorSize);
    }
    return out;
  };

  // The directory: a list of 128 byte entries; the name is UTF-16, the root entry holds the mini stream.
  const directory = gather(chainOf(fat, directoryStart, sectorCount));
  const directoryView = new DataView(directory.buffer);
  const entries = [];
  for (let at = 0; at + DIRECTORY_ENTRY <= directory.length; at += DIRECTORY_ENTRY) {
    const type = directory[at + 66];
    if (type !== STREAM && type !== ROOT) continue;
    const nameBytes = directoryView.getUint16(at + 64, true);
    if (nameBytes < 2 || nameBytes > 64) continue;
    const name = new TextDecoder('utf-16le').decode(directory.subarray(at, at + nameBytes - 2));
    const size = directoryView.getUint32(at + 120, true) + (sectorSize === HEADER_SIZE ? 0 : directoryView.getUint32(at + 124, true) * 2 ** 32);
    entries.push({ name, type, start: directoryView.getUint32(at + 116, true), size });
  }
  const root = entries.find((entry) => entry.type === ROOT);

  let miniFat = null;
  let miniStream = null;
  const loadMini = () => {
    if (miniFat !== null) return;
    if (root === undefined || miniFatStart === END_OF_CHAIN || miniFatCount === 0) throw damaged();
    const table = gather(chainOf(fat, miniFatStart, sectorCount));
    miniFat = new Uint32Array(table.length / 4);
    const tableView = new DataView(table.buffer);
    for (let slot = 0; slot < miniFat.length; slot += 1) miniFat[slot] = tableView.getUint32(slot * 4, true);
    miniStream = gather(chainOf(fat, root.start, sectorCount), root.size);
  };

  function find(name) {
    return entries.find((entry) => entry.type === STREAM && entry.name === name);
  }

  return {
    names: entries.filter((entry) => entry.type === STREAM).map((entry) => entry.name),
    hasStream: (name) => find(name) !== undefined,
    /** The bytes of a stream by name; throws PreviewError when it is not there or its chains are damaged. */
    readStream(name) {
      const entry = find(name);
      if (entry === undefined) throw new PreviewError(`This file is missing a part it needs (${name}).`);
      if (entry.size > bytes.length) throw damaged();
      if (entry.size >= miniCutoff) return gather(chainOf(fat, entry.start, sectorCount), entry.size);
      loadMini();
      const chain = chainOf(miniFat, entry.start, miniStream.length / miniSize + 1);
      if (entry.size > chain.length * miniSize) throw damaged();
      const out = new Uint8Array(entry.size);
      for (let at = 0; at < chain.length && at * miniSize < entry.size; at += 1) {
        const from = chain[at] * miniSize;
        if (from + miniSize > miniStream.length) throw damaged();
        out.set(miniStream.subarray(from, from + Math.min(miniSize, entry.size - at * miniSize)), at * miniSize);
      }
      return out;
    },
  };
}
