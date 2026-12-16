/**
 * Fetches the pictures that are parts of the message (an inline logo, a screenshot) with the signed-in client and turns
 * them into data: URLs, because the message page has no session of its own. The limits are the web app's: 40 pictures
 * (render-body.ts MAX_INLINE_IMAGES), 8 MB each. Only message part addresses are ever fetched, and only raster images
 * are accepted (an SVG could carry markup).
 */
import { bytesToBase64 } from '@/lib/base64';
import { isAttachmentProxyUrl } from '../paths';
import { MAX_INLINE_IMAGES } from '../render/render-body';

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const PARALLEL = 4;
const IMAGE_TYPE = /^image\/[a-z0-9.+-]+$/;
const EXCLUDED = /svg|xml/;

export interface FetchedImage {
  contentType: string;
  bytes: Uint8Array;
}

/** Returns null for anything that cannot be used: a failure, a missing picture, one that is too large. */
export type FetchImage = (path: string, signal: AbortSignal) => Promise<FetchedImage | null>;

/** A data: URL for a fetched picture, or null when its type or size is not acceptable. */
export function toDataUrl(image: FetchedImage): string | null {
  const type = (image.contentType.split(';')[0] ?? '').trim().toLowerCase();
  if (!IMAGE_TYPE.test(type) || EXCLUDED.test(type)) return null;
  if (image.bytes.length === 0 || image.bytes.length > MAX_IMAGE_BYTES) return null;
  return `data:${type};base64,${bytesToBase64(image.bytes)}`;
}

/** Proxy path -> data URL for every picture that could be loaded. Missing entries are shown as "Image could not be loaded". */
export async function resolveLocalImages(
  paths: readonly string[],
  fetchImage: FetchImage,
  signal: AbortSignal,
): Promise<Map<string, string>> {
  const resolved = new Map<string, string>();
  const queue = paths.filter((path) => isAttachmentProxyUrl(path)).slice(0, MAX_INLINE_IMAGES);
  const work = async (): Promise<void> => {
    for (let path = queue.shift(); path !== undefined && !signal.aborted; path = queue.shift()) {
      try {
        const image = await fetchImage(path, signal);
        const url = image ? toDataUrl(image) : null;
        if (url !== null) resolved.set(path, url);
      } catch {
        // this picture stays missing; the others are still loaded
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, queue.length) }, work));
  return resolved;
}
