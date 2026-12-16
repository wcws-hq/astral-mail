/**
 * Uploads one file to a draft: a multipart POST of the field `attachments` to <draft>/save, the same call as the web app's
 * uploadDraftAttachment (web/js/views/mail/service.js). It goes through XMLHttpRequest, not fetch, because only that reports
 * progress. The session cookie and CSRF token come from the API client.
 */
import { ApiError, NetworkError, TimeoutError } from '@/core/errors';
import { getApi } from '@/core/runtime';
import type { DraftRef } from '../api';
import { messageSegments } from '../paths';
import type { PickedFile } from './attachments';

const UPLOAD_TIMEOUT_MS = 10 * 60_000;

/** The parts of SOGo's answer the composer uses. */
export interface UploadAnswer {
  uid?: string | number;
  lastAttachmentAttrs?: { filename?: unknown; size?: unknown }[];
}

export interface Upload {
  promise: Promise<UploadAnswer>;
  abort: () => void;
}

function parse(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    // an error page, not JSON: the caller words the failure
    return null;
  }
}

export function uploadDraftAttachment(
  draft: DraftRef,
  file: PickedFile,
  onProgress: (fraction: number) => void,
): Upload {
  const request = new XMLHttpRequest();
  const promise = new Promise<UploadAnswer>((resolve, reject) => {
    const api = getApi();
    const path = api.sogo.url(['Mail', ...messageSegments(draft.accountId, draft.mailboxPath, draft.draftId), 'save']);
    const form = new FormData();
    // React Native reads a {uri, name, type} object as a file part.
    form.append('attachments', { uri: file.uri, name: file.name, type: file.type } as unknown as Blob);
    request.open('POST', api.url(path));
    for (const [name, value] of Object.entries(api.authHeaders())) request.setRequestHeader(name, value);
    request.setRequestHeader('Accept', 'application/json');
    request.timeout = UPLOAD_TIMEOUT_MS;
    request.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    });
    request.addEventListener('load', () => {
      api.noteResponseHeaders(request.getResponseHeader('set-cookie'));
      const body = parse(request.responseText);
      if (request.status >= 200 && request.status < 300 && body) {
        resolve(body);
        return;
      }
      const message =
        typeof body?.message === 'string' ? body.message : `The file could not be uploaded (${request.status}).`;
      reject(new ApiError(request.status, typeof body?.error === 'string' ? body.error : 'upload_failed', message));
    });
    request.addEventListener('error', () => {
      reject(new NetworkError('The file could not be uploaded. Check your connection.'));
    });
    request.addEventListener('timeout', () => {
      reject(new TimeoutError('The upload took too long. Try again.'));
    });
    request.addEventListener('abort', () => {
      reject(new Error('The upload was cancelled.'));
    });
    request.send(form);
  });
  return {
    promise,
    abort: () => {
      request.abort();
    },
  };
}
