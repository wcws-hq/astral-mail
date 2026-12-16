/**
 * What the Word, PowerPoint and OpenDocument previews have in common: the size limits, the small block model that every reader
 * produces and the views draw, link and picture rules, and helpers to find parts inside an Office zip. DOM-free.
 *
 * The block model is plain data and carries no markup, so a view can only ever show it as text:
 *   Paragraph  { type: 'p', kind: 'p' | 'title' | 'h1'..'h6', list: null | { ordered, level, label }, runs: Run[] }
 *   Run        { text, bold?, italic?, underline?, strike?, link? } | { lineBreak: true } | { image: { type, bytes, alt, width } }
 *   Table      { type: 'table', rows: { cells: { colSpan, rowSpan, blocks: Block[] }[] }[] }
 *   PageBreak  { type: 'pagebreak' }
 */
import { PreviewError } from './table-model.js';
import { walkXml } from './xml-lite.js';

const MB = 1024 * 1024;

/** Largest .docx, .pptx or OpenDocument file that is opened (the server's size is checked first and the download stops at the limit). */
export const OFFICE_MAX_BYTES = 15 * MB;
/** Most the parts of one file may unpack to, checked against what the zip declares and against what actually comes out. */
export const OFFICE_ZIP_LIMITS = { maxFileBytes: OFFICE_MAX_BYTES, maxUnpackedBytes: 64 * MB, maxEntries: 2000 };
/** Largest XML part (the body of a document, one slide) that is read; a bigger one is refused instead of cut, since XML cannot be read half way. */
export const OFFICE_MAX_XML_BYTES = 8 * MB;
/** Largest content.xml of a spreadsheet: it is read row by row and stops at the row limit, so it may be bigger than a document body. */
export const SHEET_MAX_XML_BYTES = 32 * MB;
/** Most paragraphs drawn for a document (table cells count), and the most on one slide. */
export const DOC_MAX_PARAGRAPHS = 5000;
export const SLIDE_MAX_PARAGRAPHS = 400;
/** Most slides shown. */
export const SLIDE_MAX_COUNT = 200;
/** Pictures: one is at most 4 MB, a document or slide shows at most 60 of them and 24 MB of them in all. */
export const IMAGE_LIMITS = { maxBytes: 4 * MB, maxCount: 60, maxTotal: 24 * MB };
/** A slide is read when it is chosen and a few are kept, so its pictures get a smaller budget: 4 MB each, 30 of them, 12 MB in all. */
export const SLIDE_IMAGE_LIMITS = { maxBytes: 4 * MB, maxCount: 30, maxTotal: 12 * MB };
/** Tables inside tables are drawn this deep; anything deeper is shown as plain paragraphs. */
export const MAX_TABLE_DEPTH = 3;
/** Widest span a merged table cell may have. */
const MAX_SPAN = 64;
/** Longest link kept and longest alternative text kept. */
const MAX_LINK = 2000;
const MAX_ALT = 200;

/** The note under the title bar of every simplified document preview. */
const SIMPLIFIED_NOTE = 'Simplified preview: layout, fonts and some formatting are not shown';

// eslint-disable-next-line no-control-regex -- control characters are exactly what is removed
const CONTROL_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g;
// eslint-disable-next-line no-control-regex -- control characters are exactly what a link may not hold
const SAFE_LINK = /^(?:https?:\/\/|mailto:)[^\s\u0000-\u001F\u007F]+$/i;
const IMAGE_SIGNATURES = [
  ['image/png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  ['image/jpeg', [0xff, 0xd8, 0xff]],
  ['image/gif', [0x47, 0x49, 0x46, 0x38]],
];

/** Text as shown: control characters and the bidirectional overrides that can disguise text are removed. A tab stays. */
export const cleanText = (text) => text.replace(CONTROL_CHARS, '');

/** A link worth showing in a tooltip: only http, https and mailto addresses (never javascript:, data:, file: and the like), at most 2000 characters; otherwise ''. */
export function safeLink(url) {
  const text = String(url ?? '').trim();
  return text.length <= MAX_LINK && SAFE_LINK.test(text) ? text : '';
}

/** Alternative text for a picture: cleaned and cut to 200 characters. */
export const cleanAlt = (text) => cleanText(String(text ?? '')).slice(0, MAX_ALT);

/** The type of a picture that this page shows, read from its first bytes (never from its name): 'image/png', 'image/jpeg', 'image/gif', 'image/webp' or null. */
export function imageTypeOf(bytes) {
  for (const [type, signature] of IMAGE_SIGNATURES) if (signature.every((byte, index) => bytes[index] === byte)) return type;
  const isWebp = bytes.length >= 12 && [0x52, 0x49, 0x46, 0x46].every((byte, index) => bytes[index] === byte) && [0x57, 0x45, 0x42, 0x50].every((byte, index) => bytes[8 + index] === byte);
  return isWebp ? 'image/webp' : null;
}

export const newParagraph = (kind = 'p') => ({ type: 'p', kind, list: null, runs: [] });

/** Text of a paragraph without any formatting (pictures and breaks are left out). */
export const paragraphText = (paragraph) => paragraph.runs.map((run) => run.text ?? '').join('');

const FORMAT_KEYS = ['bold', 'italic', 'underline', 'strike', 'link'];
const sameFormat = (a, b) => FORMAT_KEYS.every((key) => (a[key] || '') === (b[key] || ''));

/** Adds text to a paragraph, joining it to the run before when the formatting is the same. */
export function addText(paragraph, text, format = {}) {
  const cleaned = cleanText(text);
  if (cleaned === '') return;
  const last = paragraph.runs[paragraph.runs.length - 1];
  const run = { text: cleaned, ...(format.bold ? { bold: true } : {}), ...(format.italic ? { italic: true } : {}), ...(format.underline ? { underline: true } : {}), ...(format.strike ? { strike: true } : {}), ...(format.link ? { link: format.link } : {}) };
  if (last !== undefined && last.text !== undefined && sameFormat(last, run)) last.text += cleaned;
  else paragraph.runs.push(run);
}

const ROMAN = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];

/** 3 -> "3", "c", "C", "iii" or "III" for the number formats decimal, lowerLetter, upperLetter, lowerRoman and upperRoman; anything else is decimal. */
export function numberText(number, format = 'decimal') {
  const value = Math.max(1, Math.floor(number));
  if (format === 'lowerLetter' || format === 'upperLetter') {
    let rest = value;
    let letters = '';
    while (rest > 0) {
      rest -= 1;
      letters = String.fromCharCode(97 + (rest % 26)) + letters;
      rest = Math.floor(rest / 26);
    }
    return format === 'upperLetter' ? letters.toUpperCase() : letters;
  }
  if ((format === 'lowerRoman' || format === 'upperRoman') && value < 4000) {
    let rest = value;
    let roman = '';
    for (const [size, symbol] of ROMAN) while (rest >= size) {
      roman += symbol;
      rest -= size;
    }
    return format === 'upperRoman' ? roman.toUpperCase() : roman;
  }
  return String(value);
}

const BULLETS = ['\u2022', '\u25E6', '\u25AA'];

/** The marker in front of a list item: a bullet that changes with the depth, or "3." in the list's number format. */
export const listLabel = (ordered, level, number, format = 'decimal') => (ordered ? `${numberText(number, format)}.` : BULLETS[Math.min(level, BULLETS.length - 1)]);

/** A table cell span from an attribute: a whole number from 1 to MAX_SPAN. */
export function spanOf(value) {
  const number = Number.parseInt(value ?? '', 10);
  return Number.isInteger(number) && number > 1 ? Math.min(number, MAX_SPAN) : 1;
}

/** "word/media/../x.png" -> "word/x.png" resolved against `baseDir` ("word/"); an absolute target starts at the top; null when it leaves the archive. */
export function resolvePart(baseDir, target) {
  const parts = [];
  for (const part of (target.startsWith('/') ? target.slice(1) : `${baseDir}${target}`).split('/')) {
    if (part === '..') {
      if (parts.pop() === undefined) return null;
    } else if (part !== '.' && part !== '') {
      parts.push(part);
    }
  }
  return parts.join('/');
}

const directoryOf = (path) => path.slice(0, path.lastIndexOf('/') + 1);

/**
 * The relationships of a part ("word/document.xml" -> "word/_rels/document.xml.rels"; '' is the package itself, "_rels/.rels") by id: { type: last word of the relationship type,
 * target: the part's path in the zip, or the address for an external one, external }. An external target is only ever text: it is never fetched.
 * @returns {Promise<Map<string, {type: string, target: string | null, external: boolean}>>}
 */
export async function readRelationships(zip, partPath) {
  const relationships = new Map();
  const relsPath = partPath === '' ? '_rels/.rels' : `${directoryOf(partPath)}_rels/${partPath.slice(partPath.lastIndexOf('/') + 1)}.rels`;
  if (!zip.has(relsPath) || zip.sizeOf(relsPath) > OFFICE_MAX_XML_BYTES) return relationships;
  walkXml(await zip.readText(relsPath), {
    open(name, attributes) {
      if (name !== 'Relationship') return;
      const external = attributes['TargetMode'] === 'External';
      const target = attributes['Target'] ?? '';
      relationships.set(attributes['Id'] ?? '', { type: (attributes['Type'] ?? '').split('/').pop() ?? '', target: external ? target : resolvePart(directoryOf(partPath), target), external });
    },
  });
  return relationships;
}

/** The part a package's root relationships name as its main document ("word/document.xml", "ppt/presentation.xml"), or `fallback` when they do not say. */
export async function mainPartOf(zip, fallback) {
  const relationships = await readRelationships(zip, '');
  const main = [...relationships.values()].find((entry) => entry.type === 'officeDocument' && !entry.external && entry.target !== null && zip.has(entry.target));
  return main?.target ?? fallback;
}

/** Whether the first bytes are an old Office container (a CFB file): an older .doc, .xls or .ppt, or a file protected with a password. */
export const isLegacyContainer = (bytes) => bytes.length >= 8 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;

/** Throws the PreviewError for bytes that are not a zip: an old or password protected file, or something else entirely. */
export function requireZip(bytes, label, legacyHint) {
  if (isLegacyContainer(bytes)) throw new PreviewError(`This is ${legacyHint}, or a file protected with a password. Only ${label} files can be previewed.`);
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new PreviewError(`This is not a valid ${label} file.`);
}

/**
 * Loads the pictures of one document or slide from the zip, within IMAGE_LIMITS. A picture that is too big, over the count or size
 * budget, not a PNG, JPEG, GIF or WebP by its first bytes, or unreadable is left out and counted in `skipped`.
 * @param {{read: (name: string) => Promise<Uint8Array>, sizeOf: (name: string) => number}} zip
 */
export function createImageLoader(zip, limits = IMAGE_LIMITS) {
  const cache = new Map();
  let total = 0;
  let shown = 0;
  let skipped = 0;
  const skip = () => {
    skipped += 1;
    return null;
  };
  return {
    get skipped() {
      return skipped;
    },
    /** @returns {Promise<{type: string, bytes: Uint8Array, alt: string, width: number} | null>} */
    async load(path, alt, width) {
      if (path === null || path === undefined) return skip();
      const own = (picture) => ({ ...picture, alt: cleanAlt(alt), width });
      if (cache.has(path)) return cache.get(path) === null ? skip() : own(cache.get(path));
      const size = zip.sizeOf(path);
      if (size < 8 || size > limits.maxBytes || shown >= limits.maxCount || total + size > limits.maxTotal) {
        cache.set(path, null);
        return skip();
      }
      let picture = null;
      try {
        const bytes = await zip.read(path);
        const type = imageTypeOf(bytes);
        if (type !== null) picture = { type, bytes };
      } catch (error) {
        if (!(error instanceof PreviewError)) throw error;
      }
      cache.set(path, picture);
      if (picture === null) return skip();
      total += picture.bytes.length;
      shown += 1;
      return own(picture);
    },
  };
}

/**
 * Fills in the pictures a reader found while walking a part. A pending item names either a relationship id (Office Open XML) or the
 * path of a part inside the zip (OpenDocument); the picture is loaded from the zip only when that points to a part inside the file.
 * Anything else (a link to another site, a missing part, a picture the loader refuses) is never fetched; the run is taken out of its
 * paragraph and counted as skipped.
 * @param {{run: object, paragraph: object, id?: string, path?: string | null, alt: string, width: number}[]} pending
 * @param {Map<string, {type: string, target: string | null, external: boolean}>} relationships
 */
export async function resolveImages(pending, relationships, loader) {
  for (const { run, paragraph, id, path, alt, width } of pending) {
    const entry = relationships.get(id);
    const usable = entry !== undefined && entry.type === 'image' && !entry.external;
    const picture = await loader.load(path === undefined ? (usable ? entry.target : null) : path, alt, width);
    if (picture === null) paragraph.runs = paragraph.runs.filter((other) => other !== run);
    else run.image = picture;
  }
}

/** The note above a document: that it is simplified, and what was left out. */
export function documentNote({ cut = false, imagesSkipped = 0 }) {
  const parts = [SIMPLIFIED_NOTE];
  if (cut) parts.push(`Showing the first ${DOC_MAX_PARAGRAPHS.toLocaleString('en-US')} paragraphs`);
  if (imagesSkipped > 0) parts.push(`${imagesSkipped.toLocaleString('en-US')} ${imagesSkipped === 1 ? 'picture is' : 'pictures are'} not shown`);
  return parts.join('. ');
}

/** The note above a presentation: that it is simplified, and what was left out of it or of the slide on view. */
export function slidesNote({ slidesCut = false, cut = false, imagesSkipped = 0 }) {
  const parts = [SIMPLIFIED_NOTE];
  if (slidesCut) parts.push(`Showing the first ${SLIDE_MAX_COUNT} slides`);
  if (cut) parts.push(`Showing the first ${SLIDE_MAX_PARAGRAPHS} paragraphs of this slide`);
  if (imagesSkipped > 0) parts.push(`${imagesSkipped.toLocaleString('en-US')} ${imagesSkipped === 1 ? 'picture is' : 'pictures are'} not shown on this slide`);
  return parts.join('. ');
}

/** The blocks without the paragraphs that ended up with nothing in them (a picture that could not be shown was all they held), tables included. */
export function dropEmptyParagraphs(blocks) {
  const kept = blocks.filter((block) => block.type !== 'p' || block.runs.length > 0);
  for (const block of kept) if (block.type === 'table') for (const row of block.rows) for (const cell of row.cells) cell.blocks = dropEmptyParagraphs(cell.blocks);
  return kept;
}
