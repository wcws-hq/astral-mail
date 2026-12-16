/**
 * What tapping an attachment does, which proxy address it is fetched from, what the file is called on the phone and what
 * the share sheet is told about it. Pure; the downloading itself is in use-attachments.ts.
 */
import { isAttachmentProxyUrl } from '../paths';
import type { AttachmentCategory, AttachmentEntry } from '../attachment-model';
import type { IconName } from '@/ui';

export type AttachmentAction = 'view-image' | 'open-file' | 'none';

/** The proxy path a file is downloaded from, or null when it is not a message part (nothing else is ever fetched). */
export function downloadPath(entry: Pick<AttachmentEntry, 'downloadUrl' | 'viewUrl'>): string | null {
  const path = entry.downloadUrl ?? entry.viewUrl;
  return path !== null && isAttachmentProxyUrl(path) ? path : null;
}

/** Pictures open in the app's own viewer; every other file goes to the system viewer or the share sheet. */
export function attachmentAction(entry: Pick<AttachmentEntry, 'downloadUrl' | 'viewUrl' | 'kind'>): AttachmentAction {
  if (downloadPath(entry) === null) return 'none';
  return entry.kind === 'image' ? 'view-image' : 'open-file';
}

const MAX_NAME = 100;
const FALLBACK_NAME = 'attachment';

const isUnsafe = (character: string): boolean => {
  const code = character.charCodeAt(0);
  return code < 32 || code === 127 || '\\/:*?"<>|'.includes(character);
};

/** A file name that is safe on the phone's file system: no separators or control characters, not hidden, not too long. */
export function safeFileName(name: string): string {
  const cleaned = Array.from(name, (character) => (isUnsafe(character) ? '_' : character))
    .join('')
    .trim()
    .replace(/^\.+/, '');
  if (cleaned === '') return FALLBACK_NAME;
  if (cleaned.length <= MAX_NAME) return cleaned;
  const dot = cleaned.lastIndexOf('.');
  const extension = dot > 0 && cleaned.length - dot <= 12 ? cleaned.slice(dot) : '';
  return cleaned.slice(0, MAX_NAME - extension.length) + extension;
}

/** Apple type identifiers of the files people most often receive. Anything else is shared as plain data. */
const UTI: Record<string, string> = {
  pdf: 'com.adobe.pdf',
  png: 'public.png',
  jpg: 'public.jpeg',
  jpeg: 'public.jpeg',
  gif: 'com.compuserve.gif',
  webp: 'org.webmproject.webp',
  heic: 'public.heic',
  txt: 'public.plain-text',
  csv: 'public.comma-separated-values-text',
  zip: 'public.zip-archive',
  docx: 'org.openxmlformats.wordprocessingml.document',
  xlsx: 'org.openxmlformats.spreadsheetml.sheet',
  pptx: 'org.openxmlformats.presentationml.presentation',
  ics: 'public.calendar-event',
  mp3: 'public.mp3',
  mp4: 'public.mpeg-4',
  mov: 'com.apple.quicktime-movie',
};

export interface ShareDetails {
  mimeType: string;
  UTI: string;
  dialogTitle: string;
}

export function shareDetails(entry: Pick<AttachmentEntry, 'contentType' | 'extension' | 'label'>): ShareDetails {
  return {
    mimeType: entry.contentType || 'application/octet-stream',
    UTI: UTI[entry.extension] ?? 'public.data',
    dialogTitle: entry.label,
  };
}

const CATEGORY_ICONS: Record<AttachmentCategory, IconName> = {
  image: 'image',
  pdf: 'file-text',
  text: 'file-text',
  audio: 'music',
  video: 'film',
  document: 'file-text',
  sheet: 'file-sheet',
  slides: 'file-slides',
  archive: 'archive',
  calendar: 'calendar',
  file: 'paperclip',
};

/** The icon of an attachment card, from the kind of file. */
export const iconForCategory = (category: AttachmentCategory): IconName => CATEGORY_ICONS[category];
