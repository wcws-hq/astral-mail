/**
 * The page the message is shown in: the sanitised body, with the message's own pictures fetched by the signed-in client and
 * put in as data: URLs, wrapped for the current theme and text size. Remote content stays out until `allowRemote`.
 * The page is not offered to the WebView before the pictures are in, so it loads once instead of flashing twice.
 */
import { useEffect, useMemo, useState } from 'react';
import { PixelRatio } from 'react-native';
import { getApi } from '@/core/runtime';
import { useTheme } from '@/theme/provider';
import { MAX_FONT_SCALE } from '@/theme/tokens';
import { createScan, type ScanResult } from '../trackers';
import type { BodyPart } from '../parts';
import { frameDocument } from '../render/document';
import { inlineLocalImages, renderBodies } from '../render/render-body';
import { MAX_IMAGE_BYTES, resolveLocalImages, type FetchImage } from './local-images';

export interface ReaderBody {
  /** The complete page, or null while the message's pictures are loading or when there is nothing to show. */
  html: string | null;
  /** HTML mail always sits on white paper; plain text follows the app theme. */
  paper: boolean;
  /** True when the message has no text content at all. */
  empty: boolean;
  /** Remote items that were held back. */
  blocked: number;
  trackers: ScanResult;
}

const EMPTY_SCAN = createScan().result();

/** Fetches a message part with the app's own client. */
export const fetchPartImage: FetchImage = async (path, signal) => {
  const response = await getApi().raw(path, { signal });
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_IMAGE_BYTES) {
    void response.body?.cancel();
    return null;
  }
  return {
    contentType: response.headers.get('content-type') ?? '',
    bytes: new Uint8Array(await response.arrayBuffer()),
  };
};

export function useReaderBody(input: {
  bodies: readonly BodyPart[] | null;
  allowRemote: boolean;
  ownUid: string;
  /** Replaced in tests. */
  fetchImage?: FetchImage;
}): ReaderBody {
  const { bodies, allowRemote, ownUid, fetchImage = fetchPartImage } = input;
  const { palette, scheme } = useTheme();

  const rendered = useMemo(
    () => (bodies && bodies.length > 0 ? renderBodies(bodies, { allowRemote, ownUid, cleanLinks: true }) : null),
    [bodies, allowRemote, ownUid],
  );

  // The pictures are keyed by their addresses, so allowing remote content does not fetch them again.
  const key = rendered ? rendered.localImages.join('\n') : '';
  const paths = useMemo(() => (key === '' ? [] : key.split('\n')), [key]);
  const [images, setImages] = useState<{ key: string; map: Map<string, string> } | null>(null);
  useEffect(() => {
    if (paths.length === 0) return undefined;
    const controller = new AbortController();
    void resolveLocalImages(paths, fetchImage, controller.signal).then((map) => {
      if (!controller.signal.aborted) setImages({ key: paths.join('\n'), map });
    });
    return () => {
      controller.abort();
    };
  }, [paths, fetchImage]);

  const fontScale = Math.min(PixelRatio.getFontScale(), MAX_FONT_SCALE);
  const ready = rendered !== null && (key === '' || images?.key === key);
  const html = useMemo(() => {
    if (!rendered || !ready) return null;
    const markup = key === '' ? rendered.markup : inlineLocalImages(rendered.markup, images?.map ?? new Map());
    return frameDocument(markup, {
      allowRemote,
      paper: rendered.paper,
      dark: scheme === 'dark',
      fontScale,
      textColor: palette.text,
      backgroundColor: palette.bg,
      accentColor: palette.accent,
    });
  }, [rendered, ready, key, images, allowRemote, scheme, fontScale, palette.text, palette.bg, palette.accent]);

  return {
    html,
    paper: rendered?.paper ?? false,
    empty: bodies !== null && bodies.length === 0,
    blocked: rendered?.blocked ?? 0,
    trackers: rendered?.trackers ?? EMPTY_SCAN,
  };
}
