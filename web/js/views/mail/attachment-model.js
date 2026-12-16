/**
 * Pure logic behind the attachment cards, the chips above the message and the preview viewer: what kind of preview a
 * file gets, the proxy addresses it is loaded from, which files the viewer steps through, and reading a text file.
 *
 * Nothing here looks inside a file. The preview is chosen from the media type SOGo reports for the part and the file
 * extension, and the two must agree: a part that says image/png but is called invoice.pdf gets no preview. Pictures
 * only ever go into an <img>, so even a file that is not what it claims cannot run anything.
 */
import { formatBytes } from '../../core/format.js';
import { isAttachmentProxyUrl, toProxyUrl } from './paths.js';

/** Most of a text file that is read for the preview. */
export const TEXT_PREVIEW_LIMIT = 1024 * 1024;
const BINARY_CHECK_BYTES = 8192;
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 8;

/** Media types the browser shows itself, or this page reads and draws itself, per preview kind. Anything else (HTML, archives, the older Office formats) gets no preview. */
const KIND_TYPES = {
  image: ['image/png', 'image/jpeg', 'image/pjpeg', 'image/gif', 'image/webp', 'image/svg+xml', 'image/bmp', 'image/avif'],
  pdf: ['application/pdf'],
  text: ['text/plain', 'text/markdown', 'text/x-markdown', 'application/json', 'application/xml', 'text/xml'],
  table: ['text/csv', 'text/comma-separated-values', 'application/csv', 'text/tab-separated-values'],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-excel.sheet.macroenabled.12'],
  ods: ['application/vnd.oasis.opendocument.spreadsheet'],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  odt: ['application/vnd.oasis.opendocument.text'],
  pptx: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  odp: ['application/vnd.oasis.opendocument.presentation'],
  audio: ['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/ogg', 'audio/mp4', 'audio/x-m4a', 'audio/m4a', 'audio/aac', 'audio/flac', 'audio/x-flac', 'audio/webm'],
  video: ['video/mp4', 'video/webm', 'video/ogg', 'video/quicktime'],
};
const KIND_EXTENSIONS = {
  image: ['png', 'jpg', 'jpeg', 'jpe', 'gif', 'webp', 'svg', 'bmp', 'avif'],
  pdf: ['pdf'],
  text: ['txt', 'text', 'log', 'json', 'md', 'markdown', 'xml'],
  table: ['csv', 'tsv'],
  xlsx: ['xlsx', 'xlsm'],
  xls: ['xls'],
  ods: ['ods'],
  docx: ['docx'],
  odt: ['odt'],
  pptx: ['pptx'],
  odp: ['odp'],
  audio: ['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'weba'],
  video: ['mp4', 'm4v', 'webm', 'ogv', 'mov'],
};
const kindMap = (table) => new Map(Object.entries(table).flatMap(([kind, names]) => names.map((name) => [name, kind])));
const KIND_BY_TYPE = kindMap(KIND_TYPES);
const KIND_BY_EXTENSION = kindMap(KIND_EXTENSIONS);
// What the server serves inline (server/app.ts INLINE_SAFE_TYPE): the only things "Open in new tab" can show instead of saving.
const OPENS_IN_TAB = new Set(['image', 'pdf', 'audio', 'video']);

/** Previews that are tables belong with the spreadsheets on the cards. */
const CATEGORY_OF_KIND = { table: 'sheet', xlsx: 'sheet', xls: 'sheet', ods: 'sheet', docx: 'document', odt: 'document', pptx: 'slides', odp: 'slides' };

/** The kinds the viewer reads and draws itself: as a table, as a page of text, as slides. */
export const SHEET_KINDS = new Set(['table', 'xlsx', 'xls', 'ods']);
export const DOCUMENT_KINDS = new Set(['docx', 'odt']);
export const SLIDE_KINDS = new Set(['pptx', 'odp']);
/** The Office kinds that the extension decides, whatever the sender's program labelled the file. */
const CLIENT_PARSED = new Set(['xlsx', 'xls', 'ods', 'docx', 'odt', 'pptx', 'odp']);

/** Groups for the icon, the label and the colour of a card. */
const CATEGORIES = {
  image: { label: 'Image', icon: 'image' },
  pdf: { label: 'PDF', icon: 'file-text' },
  text: { label: 'Text', icon: 'file-text' },
  audio: { label: 'Audio', icon: 'music' },
  video: { label: 'Video', icon: 'film' },
  document: { label: 'Document', icon: 'file-text' },
  sheet: { label: 'Spreadsheet', icon: 'file-sheet' },
  slides: { label: 'Presentation', icon: 'file-slides' },
  archive: { label: 'Archive', icon: 'archive' },
  calendar: { label: 'Calendar invite', icon: 'calendar' },
  file: { label: 'File', icon: 'file-text' },
};
const CATEGORY_EXTENSIONS = {
  document: ['doc', 'docx', 'odt', 'rtf', 'pages'],
  sheet: ['xls', 'xlsx', 'xlsb', 'ods', 'numbers'],
  slides: ['ppt', 'pptx', 'odp', 'key'],
  archive: ['zip', 'rar', '7z', 'gz', 'tgz', 'tar', 'bz2'],
  calendar: ['ics', 'ical', 'ifb'],
};
const CATEGORY_BY_EXTENSION = kindMap(CATEGORY_EXTENSIONS);
const CATEGORY_TYPE_HINTS = [
  [/wordprocessingml|msword|opendocument\.text|\/rtf/, 'document'],
  [/spreadsheetml|ms-excel|opendocument\.spreadsheet/, 'sheet'],
  [/presentationml|ms-powerpoint|opendocument\.presentation/, 'slides'],
  [/zip|rar|7z|gzip|x-tar/, 'archive'],
  [/^text\/calendar/, 'calendar'],
];
/** Office files that are not read here (.doc, .ppt, .rtf, Pages, Numbers, Keynote, .xlsb) keep the fallback with a note about their format. */
const OFFICE_CATEGORIES = new Set(['document', 'sheet', 'slides']);

/** "Image/PNG; name=x" -> "image/png". */
function mediaType(contentType) {
  return String(contentType ?? '').split(';')[0].trim().toLowerCase();
}

/** The lower-case extension of a file name, without the dot; empty when there is none. */
export function extensionOf(filename, fallback = '') {
  const name = String(filename ?? '');
  const dot = name.lastIndexOf('.');
  const found = dot > 0 && dot < name.length - 1 ? name.slice(dot + 1) : String(fallback ?? '');
  return found.trim().toLowerCase();
}

/**
 * How a file is previewed: 'image', 'pdf', 'text', 'table' (CSV and TSV), 'xlsx' (.xlsx and .xlsm), 'xls', 'ods', 'docx', 'odt',
 * 'pptx', 'odp', 'audio', 'video' or 'none'.
 * The media type decides and the extension has to agree. Plain text is the one loose case: text/plain with an extension nobody
 * listed (README, .conf, .py) is still text, but text/plain called photo.png is not. A CSV type called notes.txt is shown as text.
 * @param {{contentType: string, filename?: string, extension?: string}} file
 */
export function previewKind(file) {
  const type = mediaType(file.contentType);
  const extension = extensionOf(file.filename, file.extension);
  const byExtension = KIND_BY_EXTENSION.get(extension);
  const byType = KIND_BY_TYPE.get(type);
  if (byType === undefined) return viaGenericType(type, byExtension);
  if (type === 'text/plain') return byExtension === undefined || byExtension === 'text' ? 'text' : byExtension === 'table' ? 'table' : 'none';
  if (byType === 'table' && byExtension === 'text') return 'text';
  return byExtension === byType ? byType : viaGenericType(type, byExtension);
}

/**
 * Mail programs often label an Office file application/octet-stream, a zip type or the older Excel type. For the kinds that are read
 * and drawn by this page itself (tables, Word, PowerPoint and OpenDocument files, which are opened as zips or compound files and
 * only ever shown as text and pictures, never as markup) the extension decides. Kinds the browser would have to run or embed (pdf,
 * images, media) still need an agreeing media type, and so does a media type that is known as another kind.
 */
const GENERIC_TYPES = new Set(['', 'application/octet-stream', 'binary/octet-stream', 'application/x-download', 'application/download', 'application/force-download']);
function viaGenericType(type, byExtension) {
  if (CLIENT_PARSED.has(byExtension) && !KIND_BY_TYPE.has(type)) return byExtension;
  if (byExtension === 'table' && (GENERIC_TYPES.has(type) || type === 'application/vnd.ms-excel')) return 'table';
  return 'none';
}

function categoryOf(kind, type, extension) {
  if (kind !== 'none') return CATEGORY_OF_KIND[kind] ?? kind;
  const byExtension = CATEGORY_BY_EXTENSION.get(extension);
  if (byExtension !== undefined) return byExtension;
  return CATEGORY_TYPE_HINTS.find(([pattern]) => pattern.test(type))?.[1] ?? 'file';
}

/** The address a part is loaded from, or null when it is not a message part of this mailbox (which is all the proxy allows to be embedded). */
function partUrl(url, ownUid) {
  if (!url) return null;
  const proxied = toProxyUrl(url, ownUid);
  return proxied !== null && isAttachmentProxyUrl(proxied) ? proxied : null;
}

/**
 * Everything the cards, chips and viewer need to know about each attachment of a message, in the order SOGo lists them.
 * `viewUrl` and `downloadUrl` are same-origin proxy addresses (spaces, accents and nested part numbers included).
 * @param {{filename: string, extension: string, size: string, contentType: string, viewUrl: string, downloadUrl: string}[]} attachments from collectParts()
 * @param {string} ownUid the signed-in user's SOGo uid
 */
export function describeAttachments(attachments, ownUid) {
  return attachments.map((attachment, index) => {
    const viewUrl = partUrl(attachment.viewUrl, ownUid);
    const downloadUrl = partUrl(attachment.downloadUrl, ownUid) ?? viewUrl;
    const type = mediaType(attachment.contentType);
    const extension = extensionOf(attachment.filename, attachment.extension);
    const kind = viewUrl === null ? 'none' : previewKind({ contentType: type, filename: attachment.filename, extension });
    const category = categoryOf(kind, type, extension);
    return {
      index,
      filename: attachment.filename,
      label: attachment.filename || 'Attachment',
      size: attachment.size,
      extension,
      contentType: type,
      kind,
      category,
      icon: CATEGORIES[category].icon,
      categoryLabel: CATEGORIES[category].label,
      office: kind === 'none' && OFFICE_CATEGORIES.has(category),
      viewUrl,
      downloadUrl,
      canOpenInTab: viewUrl !== null && (OPENS_IN_TAB.has(kind) || (kind === 'text' && type === 'text/plain')),
    };
  });
}

/** What to tell a person about a file of an older or foreign format that has no preview, by extension. */
const LEGACY_NOTES = {
  doc: 'Older .doc files cannot be previewed here. Download the file, or ask for a .docx or PDF copy.',
  ppt: 'Older .ppt files cannot be previewed here. Download the file, or ask for a .pptx or PDF copy.',
  rtf: 'RTF files cannot be previewed here. Download the file, or ask for a .docx or PDF copy.',
  pages: 'Apple Pages files cannot be previewed here. Download the file, or ask for a .docx or PDF copy.',
  numbers: 'Apple Numbers files cannot be previewed here. Download the file, or ask for an .xlsx or CSV copy.',
  key: 'Apple Keynote files cannot be previewed here. Download the file, or ask for a .pptx or PDF copy.',
  xlsb: 'Binary .xlsb workbooks cannot be previewed here. Download the file, or ask for an .xlsx or CSV copy.',
};
const LEGACY_BY_TYPE = [[/msword$/, 'doc'], [/ms-powerpoint$/, 'ppt'], [/\/rtf$/, 'rtf']];

/** The sentence under "No preview available" for a file the viewer will not show. */
export function noPreviewNote(entry) {
  const legacy = Object.hasOwn(LEGACY_NOTES, entry.extension) ? entry.extension : LEGACY_BY_TYPE.find(([pattern]) => pattern.test(entry.contentType))?.[1];
  if (legacy !== undefined) return LEGACY_NOTES[legacy];
  if (entry.office) return 'This file cannot be previewed here, and it is never sent to another service. Download it to open it.';
  return 'Download the file to open it in another app.';
}

/** "PDF · 2.4 MB" under a file name. */
export function describeFile(entry) {
  return [entry.categoryLabel, entry.size].filter(Boolean).join(' · ');
}

/**
 * What the viewer steps through when `entries[index]` is opened: every previewable attachment, starting at that one. A file
 * with no preview is shown on its own, so there is nothing to step to.
 * @returns {{items: object[], start: number}}
 */
export function viewerItems(entries, index) {
  const target = entries[index];
  if (target === undefined) return { items: [], start: 0 };
  if (target.kind === 'none') return { items: [target], start: 0 };
  const items = entries.filter((entry) => entry.kind !== 'none');
  return { items, start: items.indexOf(target) };
}

/** The item `step` places from `current`, wrapping round at both ends. */
export function stepIndex(current, count, step) {
  if (count <= 0) return 0;
  return (((current + step) % count) + count) % count;
}

/** A zoom factor kept between a tenth and eight times the picture's own size. */
export function clampZoom(factor) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, factor));
}

/** "Showing the first 1 MB" */
export function truncationNote(limit = TEXT_PREVIEW_LIMIT) {
  return `Showing the first ${formatBytes(limit)}`;
}

/**
 * Reads at most `limit` bytes of a response and stops downloading after that.
 * @param {Response} response
 * @returns {Promise<{bytes: Uint8Array, truncated: boolean}>}
 */
export async function readBytesPreview(response, limit) {
  const reader = response.body?.getReader();
  if (reader === undefined) return { bytes: new Uint8Array(0), truncated: false };
  const chunks = [];
  let total = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const room = limit - total;
    if (value.length > room) {
      chunks.push(value.subarray(0, room));
      total += room;
      truncated = true;
      await reader.cancel();
      break;
    }
    chunks.push(value);
    total += value.length;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return { bytes, truncated };
}

/**
 * Reads at most `limit` bytes of a response as text and stops downloading after that.
 * `binary` is true when the start of the file holds a zero byte, which text never does; the caller shows no text then.
 * @param {Response} response
 * @returns {Promise<{text: string, truncated: boolean, binary: boolean}>}
 */
export async function readTextPreview(response, limit = TEXT_PREVIEW_LIMIT) {
  const { bytes, truncated } = await readBytesPreview(response, limit);
  if (bytes.subarray(0, BINARY_CHECK_BYTES).includes(0)) return { text: '', truncated, binary: true };
  // stream: true leaves a character cut in half by the limit out instead of printing a replacement mark.
  return { text: new TextDecoder('utf-8').decode(bytes, { stream: truncated }), truncated, binary: false };
}
