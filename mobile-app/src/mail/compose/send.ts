/** Sending a saved draft: SOGo answers 200 with a status field, so a refusal has to be read from the body. */
import { describeError } from '@/core/errors';
import { saveDraft, sendDraft, type DraftRef } from '../api';

/** SOGo took the request but did not send the message (a bad recipient, a mail server refusal). */
export class SendRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SendRejectedError';
  }
}

/** Posts the send action and throws when SOGo reports anything but success. */
export async function sendChecked(draft: DraftRef, payload: unknown): Promise<void> {
  const answer = (await sendDraft(draft, payload)) as { status?: unknown; message?: unknown } | null;
  if (typeof answer?.status === 'string' && answer.status !== 'success') {
    throw new SendRejectedError(
      typeof answer.message === 'string' && answer.message !== '' ? answer.message : 'The message could not be sent.',
    );
  }
}

/** Saves the draft, then sends it. A failed send leaves the saved draft in Drafts. */
export async function saveAndSend(draft: DraftRef, payload: unknown): Promise<void> {
  await saveDraft(draft, payload);
  await sendChecked(draft, payload);
}

/** A sentence about why sending failed, for any error. */
export function describeSendError(error: unknown): string {
  return error instanceof SendRejectedError ? error.message : describeError(error);
}
