/**
 * Downloads attachments to the app's cache with the session headers, then shows them: pictures in the app's own viewer,
 * other files in the system viewer (or the share sheet when no app can show them). Only message part addresses are ever
 * fetched (attachment-actions.ts downloadPath). The files live in a folder of the cache that is deleted when the reader
 * closes, so nothing stays on the phone.
 */
import { Directory, File, Paths } from 'expo-file-system';
import { isAvailableAsync, shareAsync } from 'expo-sharing';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { describeError } from '@/core/errors';
import { getApi } from '@/core/runtime';
import { toastError } from '@/ui';
import type { AttachmentEntry } from '../attachment-model';
import { attachmentAction, downloadPath, safeFileName, shareDetails } from './attachment-actions';

export type FileState =
  | { status: 'idle' }
  /** `progress` is 0 to 1, or null when the size is not known. */
  | { status: 'loading'; progress: number | null }
  | { status: 'error'; message: string };

export interface ViewerFile {
  uri: string;
  entry: AttachmentEntry;
}

export interface AttachmentFiles {
  states: Readonly<Record<number, FileState>>;
  /** Pictures open in the viewer; other files in the system viewer. */
  open: (entry: AttachmentEntry) => Promise<void>;
  /** Downloads the file and offers it to other apps (save to Files, send to an app). */
  share: (entry: AttachmentEntry) => Promise<void>;
  viewer: ViewerFile | null;
  closeViewer: () => void;
}

const IDLE: FileState = { status: 'idle' };
let counter = 0;

export function useAttachmentFiles(): AttachmentFiles {
  const [states, setStates] = useState<Record<number, FileState>>({});
  const [viewer, setViewer] = useState<ViewerFile | null>(null);
  const folder = useRef<Directory | null>(null);
  const files = useRef(new Map<number, File>());
  const alive = useRef(true);

  useEffect(() => {
    const downloaded = files.current;
    alive.current = true;
    return () => {
      alive.current = false;
      try {
        if (folder.current?.exists) folder.current.delete();
      } catch {
        // the system clears the cache folder anyway
      }
      folder.current = null;
      downloaded.clear();
    };
  }, []);

  const mark = useCallback((index: number, state: FileState) => {
    if (alive.current) setStates((current) => ({ ...current, [index]: state }));
  }, []);

  const download = useCallback(
    async (entry: AttachmentEntry): Promise<File> => {
      const path = downloadPath(entry);
      if (path === null) throw new Error('This attachment cannot be downloaded.');
      const known = files.current.get(entry.index);
      if (known?.exists) return known;
      if (folder.current === null) {
        counter += 1;
        folder.current = new Directory(Paths.cache, 'attachments', `${Date.now().toString(36)}-${counter}`);
      }
      const slot = new Directory(folder.current, String(entry.index));
      slot.create({ intermediates: true, idempotent: true });
      const target = new File(slot, safeFileName(entry.filename || entry.label));
      const api = getApi();
      mark(entry.index, { status: 'loading', progress: null });
      const file = await File.downloadFileAsync(api.url(path), target, {
        headers: api.authHeaders(),
        idempotent: true,
        onProgress: ({ bytesWritten, totalBytes }) => {
          mark(entry.index, {
            status: 'loading',
            progress: totalBytes > 0 ? Math.min(1, bytesWritten / totalBytes) : null,
          });
        },
      });
      files.current.set(entry.index, file);
      return file;
    },
    [mark],
  );

  const offer = useCallback(async (file: File, entry: AttachmentEntry): Promise<void> => {
    if (!(await isAvailableAsync())) throw new Error('Sharing is not available on this device.');
    await shareAsync(file.uri, shareDetails(entry));
  }, []);

  const run = useCallback(
    async (entry: AttachmentEntry, show: (file: File) => Promise<void>): Promise<void> => {
      try {
        await show(await download(entry));
        mark(entry.index, IDLE);
      } catch (error) {
        const message = describeError(error, 'The file could not be downloaded. Try again.');
        mark(entry.index, { status: 'error', message });
        toastError(message);
      }
    },
    [download, mark],
  );

  const open = useCallback(
    async (entry: AttachmentEntry): Promise<void> => {
      const action = attachmentAction(entry);
      if (action === 'none') {
        toastError('This attachment cannot be opened.');
        return;
      }
      await run(entry, async (file) => {
        if (action === 'view-image') {
          if (alive.current) setViewer({ uri: file.uri, entry });
          return;
        }
        const mimeType = entry.contentType || undefined;
        if (await File.canPreview(file, mimeType ? { mimeType } : {}))
          await file.preview({ title: entry.label, ...(mimeType ? { mimeType } : {}) });
        else await offer(file, entry);
      });
    },
    [run, offer],
  );

  const share = useCallback((entry: AttachmentEntry) => run(entry, (file) => offer(file, entry)), [run, offer]);

  const closeViewer = useCallback(() => {
    setViewer(null);
  }, []);

  return useMemo(() => ({ states, open, share, viewer, closeViewer }), [states, open, share, viewer, closeViewer]);
}
