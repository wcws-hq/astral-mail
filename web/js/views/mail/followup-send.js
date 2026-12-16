/**
 * "Remind me if no reply" in the composer. The option sits with the other message options; when the message is really sent
 * (after any undo delay) a follow-up reminder is registered for it.
 *
 * SOGo's send answer does not name the message it sent: sendAction answers {status, sourceFolder, sourceMessageID}, and the
 * source is the message being answered (UIxMailEditor.m). SOGo makes the Message-ID itself when it builds the message
 * (SOGoDraftObject.m setHeaders), so the only way to learn it is to read the copy SOGo files in Sent. The copy is found by
 * remembering the highest uid in Sent before sending, then looking at the newest messages above it for the same subject
 * sent to one of the recipients (followup-model.js pickSentCopy), and reading its Message-ID from the source. This is a
 * heuristic: if the copy cannot be found the follow-up is kept without a Message-ID and without a link to the sent message, and
 * replies are then recognised by sender and subject only.
 */
import { html } from '../../core/dom.js';
import { toast } from '../../core/ui.js';
import { FOLLOW_UP_CHOICES, followUpHint, followUpLabel, followUpRequest, trackedRecipients } from './followup-model.js';
import { addReminder } from './reminders-store.js';
import { findSentCopy, highestUid, sentFolder } from './reminders-sogo.js';

/** How long to wait before looking in Sent a second time, if the copy was not there yet. */
const RETRY_MS = 1500;

/** The select and its hint for the composer's message options. */
export function followUpOptions(days) {
  return html`<label class="field-label" for="composeFollowUp">Remind me if no reply</label>
    <select id="composeFollowUp" class="text-field" aria-describedby="followUpHint">${FOLLOW_UP_CHOICES.map((choice) => html`<option value="${choice}" ${choice === days ? 'selected' : ''}>${followUpLabel(choice)}</option>`)}</select>
    <span class="field-hint" id="followUpHint">${followUpHint(days)}</span>`;
}

/**
 * Starts tracking one message about to be sent. Returns null when no follow-up is wanted (or nobody to wait for).
 * @param {{days: number, subject: string, lists: string[][]}} options lists: the To, Cc and Bcc entries of the message
 * @returns {{prepare: () => Promise<void>, register: () => Promise<void>} | null}
 */
export function beginFollowUp({ days, subject, lists }) {
  const recipients = trackedRecipients(lists);
  if (days === 0 || recipients.length === 0) return null;
  let baseline = 0;
  return {
    /** Before sending: the highest uid in Sent, so the copy can be told from older messages. Never fails. */
    async prepare() {
      const folder = sentFolder();
      baseline = folder ? await highestUid(folder) : 0;
    },
    /** After SOGo accepted the message: finds the copy and registers the reminder. Tells the person if that fails. */
    async register() {
      const sentAt = Date.now();
      try {
        const folder = sentFolder();
        let copy = null;
        for (let attempt = 0; folder && !copy && attempt < 2; attempt += 1) {
          if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
          copy = await findSentCopy(folder, { subject, recipients, baseline }).catch(() => null);
        }
        await addReminder(followUpRequest({ sentAt, days, subject, recipients, messageId: copy?.messageId || undefined, sent: copy && folder ? { path: folder.path, uid: copy.uid } : undefined }));
        toast(`Reminder set. You will be told in Reminders if nobody replies within ${days === 1 ? 'a day' : `${days} days`}.`);
      } catch {
        toast('The follow-up reminder could not be set. The message was sent.', 'error');
      }
    },
  };
}
