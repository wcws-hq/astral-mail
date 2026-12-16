/** The attachments of a draft in the composer: what was picked, how far its upload is, and the answers of the server. */
import { formatBytes } from '../format';

export type AttachmentStatus = 'uploading' | 'done' | 'error';

/** A local file ready to upload. `size` is 0 when the picker did not say. */
export interface PickedFile {
  uri: string;
  name: string;
  type: string;
  size: number;
}

export interface AttachmentItem {
  id: string;
  filename: string;
  size: number;
  status: AttachmentStatus;
  /** 0 to 1. */
  progress: number;
  error?: string;
  /** Kept while the upload can still be retried. */
  source?: PickedFile;
}

interface DocumentAsset {
  uri: string;
  name: string;
  size?: number;
  mimeType?: string;
}

interface ImageAsset {
  uri: string;
  fileName?: string | null;
  fileSize?: number;
  mimeType?: string;
  type?: 'image' | 'video' | 'livePhoto' | 'pairedVideo' | null;
}

const FALLBACK_TYPE = 'application/octet-stream';

export function fromDocument(asset: DocumentAsset): PickedFile {
  return { uri: asset.uri, name: asset.name, type: asset.mimeType ?? FALLBACK_TYPE, size: asset.size ?? 0 };
}

/** Photos and videos from the library or the camera often have no file name: one is made from the time. */
export function fromImage(asset: ImageAsset, now: number): PickedFile {
  const video = asset.type === 'video';
  const type = asset.mimeType ?? (video ? 'video/mp4' : 'image/jpeg');
  const extension = type.split('/')[1]?.split(';')[0] ?? (video ? 'mp4' : 'jpg');
  const stamp = new Date(now).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  const name = asset.fileName ?? `${video ? 'video' : 'photo'}-${stamp}.${extension === 'jpeg' ? 'jpg' : extension}`;
  return { uri: asset.uri, name, type, size: asset.fileSize ?? 0 };
}

/** A sentence when the file is over the server's limit, otherwise null. A size of 0 (unknown) is left to the server. */
export function sizeProblem(file: Pick<PickedFile, 'name' | 'size'>, limit: number): string | null {
  if (limit > 0 && file.size > limit) return `${file.name} is larger than ${formatBytes(limit)}.`;
  return null;
}

export function newItem(file: PickedFile, id: string): AttachmentItem {
  return { id, filename: file.name, size: file.size, status: 'uploading', progress: 0, source: file };
}

/** An attachment the draft already had on the server. */
export function existingItem(id: string, filename: string, size: number): AttachmentItem {
  return { id, filename, size, status: 'done', progress: 1 };
}

const patch = (items: AttachmentItem[], id: string, change: Partial<AttachmentItem>): AttachmentItem[] =>
  items.map((item) => (item.id === id ? { ...item, ...change } : item));

export const setProgress = (items: AttachmentItem[], id: string, progress: number): AttachmentItem[] =>
  patch(items, id, { progress: Math.min(1, Math.max(0, progress)) });

/** The server may rename a file (a second "photo.jpg") and knows the real size. */
export function setDone(
  items: AttachmentItem[],
  id: string,
  stored: { filename?: unknown; size?: unknown } | undefined,
): AttachmentItem[] {
  return items.map((item) => {
    if (item.id !== id) return item;
    const size = Number(stored?.size);
    return {
      ...item,
      status: 'done',
      progress: 1,
      filename: typeof stored?.filename === 'string' && stored.filename !== '' ? stored.filename : item.filename,
      size: size > 0 ? size : item.size,
      error: undefined,
      source: undefined,
    };
  });
}

export const setFailed = (items: AttachmentItem[], id: string, error: string): AttachmentItem[] =>
  patch(items, id, { status: 'error', progress: 0, error });

export const setRetrying = (items: AttachmentItem[], id: string): AttachmentItem[] =>
  patch(items, id, { status: 'uploading', progress: 0, error: undefined });

export const removeItem = (items: AttachmentItem[], id: string): AttachmentItem[] =>
  items.filter((item) => item.id !== id);

export const isUploading = (items: AttachmentItem[]): boolean => items.some((item) => item.status === 'uploading');

/** The attachments that are on the draft: what fingerprint() and the schedule request count. */
export const storedOf = (items: AttachmentItem[]): { filename: string }[] =>
  items.filter((item) => item.status === 'done').map((item) => ({ filename: item.filename }));

/** "1.2 MB", "42%" or "Not uploaded" for the chip. */
export function describeItem(item: AttachmentItem): string {
  if (item.status === 'uploading') return `${Math.round(item.progress * 100)}%`;
  if (item.status === 'error') return 'Not uploaded';
  return item.size > 0 ? formatBytes(item.size) : '';
}
