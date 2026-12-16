/**
 * Pure logic behind the attachment cards, the chips above the message and the preview viewer: what kind of preview a
 * file gets, the proxy addresses it is loaded from, which files the viewer steps through, and reading a text file.
 *
 * Nothing here looks inside a file. The preview is chosen from the media type SOGo reports for the part and the file
 * extension, and the two must agree: a part that says image/png but is called invoice.pdf gets no preview. Pictures
 * only ever go into an <img>, so even a file that is not what it claims cannot run anything.
 */
import { formatBytes } from './format';
import { isAttachmentProxyUrl, toProxyUrl } from './paths';

export type PreviewKind =
  | 'image'
  | 'pdf'
  | 'text'
  | 'table'
  | 'xlsx'
  | 'xls'
  | 'ods'
  | 'docx'
  | 'odt'
  | 'pptx'
  | 'odp'
  | 'audio'
  | 'video'
  | 'none';

export type AttachmentCategory =
  'image' | 'pdf' | 'text' | 'audio' | 'video' | 'document' | 'sheet' | 'slides' | 'archive' | 'calendar' | 'file';

export interface AttachmentInput {
  filename: string;
  extension: string;
  size: string;
  contentType: string;
  viewUrl: string;
  downloadUrl: string;
}

export interface AttachmentEntry {
  index: number;
  filename: string;
  label: string;
  size: string;
  extension: string;
  contentType: string;
  kind: PreviewKind;
  category: AttachmentCategory;
  icon: string;
  categoryLabel: string;
  office: boolean;
  viewUrl: string | null;
  downloadUrl: string | null;
  canOpenInTab: boolean;
}

/** Most of a text file that is read for the preview. */
export const TEXT_PREVIEW_LIMIT = 1024 * 1024;
const BINARY_CHECK_BYTES = 8192;
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 8;

/** Media types the browser shows itself, or this page reads and draws itself, per preview kind. Anything else (HTML, archives, the older Office formats) gets no preview. */
const KIND_TYPES: Record<string, string[]> = {
  image: [
    'image/png',
    'image/jpeg',
    'image/pjpeg',
    'image/gif',
    'image/webp',
    'image/svg+xml',
    'image/bmp',
    'image/avif',
  ],
  pdf: ['application/pdf'],
  text: ['text/plain', 'text/markdown', 'text/x-markdown', 'application/json', 'application/xml', 'text/xml'],
  table: ['text/csv', 'text/comma-separated-values', 'application/csv', 'text/tab-separated-values'],
  xlsx: [
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-excel.sheet.macroenabled.12',
  ],
  ods: ['application/vnd.oasis.opendocument.spreadsheet'],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  odt: ['application/vnd.oasis.opendocument.text'],
  pptx: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  odp: ['application/vnd.oasis.opendocument.presentation'],
  audio: [
    'audio/mpeg',
    'audio/mp3',
    'audio/wav',
    'audio/x-wav',
    'audio/wave',
    'audio/ogg',
    'audio/mp4',
    'audio/x-m4a',
    'audio/m4a',
    'audio/aac',
    'audio/flac',
    'audio/x-flac',
    'audio/webm',
  ],
  video: ['video/mp4', 'video/webm', 'video/ogg', 'video/quicktime'],
};
const KIND_EXTENSIONS: Record<string, string[]> = {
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
const kindMap = (table: Record<string, string[]>): Map<string, string> =>
  new Map(Object.entries(table).flatMap(([kind, names]) => names.map((name): [string, string] => [name, kind])));
const KIND_BY_TYPE = kindMap(KIND_TYPES);
const KIND_BY_EXTENSION = kindMap(KIND_EXTENSIONS);
// What the server serves inline (server/app.ts INLINE_SAFE_TYPE): the only things "Open in new tab" can show instead of saving.
const OPENS_IN_TAB = new Set(['image', 'pdf', 'audio', 'video']);

/** Previews that are tables belong with the spreadsheets on the cards. */
const CATEGORY_OF_KIND: Record<string, AttachmentCategory> = {
  table: 'sheet',
  xlsx: 'sheet',
  xls: 'sheet',
  ods: 'sheet',
  docx: 'document',
  odt: 'document',
  pptx: 'slides',
  odp: 'slides',
};

/** The kinds the viewer reads and draws itself: as a table, as a page of text, as slides. */
export const SHEET_KINDS: ReadonlySet<string> = new Set(['table', 'xlsx', 'xls', 'ods']);
export const DOCUMENT_KINDS: ReadonlySet<string> = new Set(['docx', 'odt']);
export const SLIDE_KINDS: ReadonlySet<string> = new Set(['pptx', 'odp']);
/** The Office kinds that the extension decides, whatever the sender's program labelled the file. */
const CLIENT_PARSED = new Set(['xlsx', 'xls', 'ods', 'docx', 'odt', 'pptx', 'odp']);

/** Groups for the icon, the label and the colour of a card. */
const CATEGORIES: Record<AttachmentCategory, { label: string; icon: string }> = {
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
const CATEGORY_EXTENSIONS: Record<string, string[]> = {
  document: ['doc', 'docx', 'odt', 'rtf', 'pages'],
  sheet: ['xls', 'xlsx', 'xlsb', 'ods', 'numbers'],
  slides: ['ppt', 'pptx', 'odp', 'key'],
  archive: ['zip', 'rar', '7z', 'gz', 'tgz', 'tar', 'bz2'],
  calendar: ['ics', 'ical', 'ifb'],
};
const CATEGORY_BY_EXTENSION = kindMap(CATEGORY_EXTENSIONS);
const CATEGORY_TYPE_HINTS: readonly (readonly [RegExp, AttachmentCategory])[] = [
  [/wordprocessingml|msword|opendocument\.text|\/rtf/, 'document'],
  [/spreadsheetml|ms-excel|opendocument\.spreadsheet/, 'sheet'],
  [/presentationml|ms-powerpoint|opendocument\.presentation/, 'slides'],
  [/zip|rar|7z|gzip|x-tar/, 'archive'],
  [/^text\/calendar/, 'calendar'],
];
/** Office files that are not read here (.doc, .ppt, .rtf, Pages, Numbers, Keynote, .xlsb) keep the fallback with a note about their format. */
const OFFICE_CATEGORIES = new Set(['document', 'sheet', 'slides']);

/** "Image/PNG; name=x" -> "image/png". */
function mediaType(contentType: unknown): string {
  return (String(contentType ?? '').split(';')[0] ?? '').trim().toLowerCase();
}

/** The lower-case extension of a file name, without the dot; empty when there is none. */
export function extensionOf(filename: unknown, fallback: unknown = ''): string {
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
 */
export function previewKind(file: { contentType: string; filename?: string; extension?: string }): PreviewKind {
  const type = mediaType(file.contentType);
  const extension = extensionOf(file.filename, file.extension);
  const byExtension = KIND_BY_EXTENSION.get(extension);
  const byType = KIND_BY_TYPE.get(type);
  if (byType === undefined) return viaGenericType(type, byExtension);
  if (type === 'text/plain')
    return byExtension === undefined || byExtension === 'text' ? 'text' : byExtension === 'table' ? 'table' : 'none';
  if (byType === 'table' && byExtension === 'text') return 'text';
  return byExtension === byType ? (byType as PreviewKind) : viaGenericType(type, byExtension);
}

/**
 * Mail programs often label an Office file application/octet-stream, a zip type or the older Excel type. For the kinds that are read
 * and drawn by this page itself (tables, Word, PowerPoint and OpenDocument files, which are opened as zips or compound files and
 * only ever shown as text and pictures, never as markup) the extension decides. Kinds the browser would have to run or embed (pdf,
 * images, media) still need an agreeing media type, and so does a media type that is known as another kind.
 */
const GENERIC_TYPES = new Set([
  '',
  'application/octet-stream',
  'binary/octet-stream',
  'application/x-download',
  'application/download',
  'application/force-download',
]);
function viaGenericType(type: string, byExtension: string | undefined): PreviewKind {
  if (byExtension !== undefined && CLIENT_PARSED.has(byExtension) && !KIND_BY_TYPE.has(type))
    return byExtension as PreviewKind;
  if (byExtension === 'table' && (GENERIC_TYPES.has(type) || type === 'application/vnd.ms-excel')) return 'table';
  return 'none';
}

function categoryOf(kind: PreviewKind, type: string, extension: string): AttachmentCategory {
  if (kind !== 'none') return CATEGORY_OF_KIND[kind] ?? (kind as AttachmentCategory);
  const byExtension = CATEGORY_BY_EXTENSION.get(extension);
  if (byExtension !== undefined) return byExtension as AttachmentCategory;
  return CATEGORY_TYPE_HINTS.find(([pattern]) => pattern.test(type))?.[1] ?? 'file';
}

/** The address a part is loaded from, or null when it is not a message part of this mailbox (which is all the proxy allows to be embedded). */
function partUrl(url: string, ownUid: string): string | null {
  if (!url) return null;
  const proxied = toProxyUrl(url, ownUid);
  return proxied !== null && isAttachmentProxyUrl(proxied) ? proxied : null;
}

/**
 * Everything the cards, chips and viewer need to know about each attachment of a message, in the order SOGo lists them.
 * `viewUrl` and `downloadUrl` are same-origin proxy addresses (spaces, accents and nested part numbers included).
 * `attachments` come from collectParts(); `ownUid` is the signed-in user's SOGo uid.
 */
export function describeAttachments(attachments: AttachmentInput[], ownUid: string): AttachmentEntry[] {
  return attachments.map((attachment, index) => {
    const viewUrl = partUrl(attachment.viewUrl, ownUid);
    const downloadUrl = partUrl(attachment.downloadUrl, ownUid) ?? viewUrl;
    const type = mediaType(attachment.contentType);
    const extension = extensionOf(attachment.filename, attachment.extension);
    const kind =
      viewUrl === null ? 'none' : previewKind({ contentType: type, filename: attachment.filename, extension });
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
const LEGACY_NOTES: Record<string, string> = {
  doc: 'Older .doc files cannot be previewed here. Download the file, or ask for a .docx or PDF copy.',
  ppt: 'Older .ppt files cannot be previewed here. Download the file, or ask for a .pptx or PDF copy.',
  rtf: 'RTF files cannot be previewed here. Download the file, or ask for a .docx or PDF copy.',
  pages: 'Apple Pages files cannot be previewed here. Download the file, or ask for a .docx or PDF copy.',
  numbers: 'Apple Numbers files cannot be previewed here. Download the file, or ask for an .xlsx or CSV copy.',
  key: 'Apple Keynote files cannot be previewed here. Download the file, or ask for a .pptx or PDF copy.',
  xlsb: 'Binary .xlsb workbooks cannot be previewed here. Download the file, or ask for an .xlsx or CSV copy.',
};
const LEGACY_BY_TYPE: readonly (readonly [RegExp, string])[] = [
  [/msword$/, 'doc'],
  [/ms-powerpoint$/, 'ppt'],
  [/\/rtf$/, 'rtf'],
];

/** The sentence under "No preview available" for a file the viewer will not show. */
export function noPreviewNote(entry: Pick<AttachmentEntry, 'extension' | 'contentType' | 'office'>): string {
  const legacy = Object.hasOwn(LEGACY_NOTES, entry.extension)
    ? entry.extension
    : LEGACY_BY_TYPE.find(([pattern]) => pattern.test(entry.contentType))?.[1];
  const note = legacy === undefined ? undefined : LEGACY_NOTES[legacy];
  if (note !== undefined) return note;
  if (entry.office)
    return 'This file cannot be previewed here, and it is never sent to another service. Download it to open it.';
  return 'Download the file to open it in another app.';
}

/** "PDF · 2.4 MB" under a file name. */
export function describeFile(entry: Pick<AttachmentEntry, 'categoryLabel' | 'size'>): string {
  return [entry.categoryLabel, entry.size].filter(Boolean).join(' · ');
}

/**
 * What the viewer steps through when `entries[index]` is opened: every previewable attachment, starting at that one. A file
 * with no preview is shown on its own, so there is nothing to step to.
 */
export function viewerItems(entries: AttachmentEntry[], index: number): { items: AttachmentEntry[]; start: number } {
  const target = entries[index];
  if (target === undefined) return { items: [], start: 0 };
  if (target.kind === 'none') return { items: [target], start: 0 };
  const items = entries.filter((entry) => entry.kind !== 'none');
  return { items, start: items.indexOf(target) };
}

/** The item `step` places from `current`, wrapping round at both ends. */
export function stepIndex(current: number, count: number, step: number): number {
  if (count <= 0) return 0;
  return (((current + step) % count) + count) % count;
}

/** A zoom factor kept between a tenth and eight times the picture's own size. */
export function clampZoom(factor: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, factor));
}

/** "Showing the first 1 MB" */
export function truncationNote(limit: number = TEXT_PREVIEW_LIMIT): string {
  return `Showing the first ${formatBytes(limit)}`;
}

/**
 * Reads at most `limit` bytes of a response and stops downloading after that.
 */
export async function readBytesPreview(
  response: Response,
  limit: number,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const reader = response.body?.getReader();
  if (reader === undefined) return { bytes: new Uint8Array(0), truncated: false };
  const chunks: Uint8Array[] = [];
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
 */
export async function readTextPreview(
  response: Response,
  limit: number = TEXT_PREVIEW_LIMIT,
): Promise<{ text: string; truncated: boolean; binary: boolean }> {
  const { bytes, truncated } = await readBytesPreview(response, limit);
  if (bytes.subarray(0, BINARY_CHECK_BYTES).includes(0)) return { text: '', truncated, binary: true };
  // stream: true leaves a character cut in half by the limit out instead of printing a replacement mark.
  return { text: new TextDecoder('utf-8').decode(bytes, { stream: truncated }), truncated, binary: false };
}
