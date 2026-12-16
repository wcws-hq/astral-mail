/** Telling failures apart: what ends a whole run, what is a refusal to undo, and the words to show. */
import { ApiError, SessionEndedError, describeError } from '@/core/errors';
import { SyncError, type SyncErrorCode } from '../feature';

/** The server no longer accepts the session: nothing else can work until the person signs in again. */
export function isSessionFailure(error: unknown): boolean {
  if (error instanceof SessionEndedError) return true;
  if (error instanceof ApiError) return error.status === 401;
  return error instanceof SyncError && error.code === 'session';
}

/** The server refused a write the person may not make. */
export function isForbidden(error: unknown): boolean {
  return error instanceof SyncError && error.code === 'forbidden';
}

/** The code of a failure with a known cause, so that a caller does not have to read the sentence. */
export function failureCode(error: unknown): SyncErrorCode | undefined {
  return error instanceof SyncError ? error.code : undefined;
}

export function failureMessage(error: unknown): string {
  return error instanceof SyncError ? error.message : describeError(error);
}
