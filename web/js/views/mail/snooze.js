/**
 * Snoozing messages. A snooze moves each message into the Snoozed folder (created on first use) with SOGo's own move, and
 * registers a reminder that brings it back: the server does it at the time with the stored app password when it can, otherwise
 * this browser does it the next time the app is open (reminders-store.js).
 *
 * Order matters for safety: the reminder is registered first, then the message is moved, so a message can never be hidden in
 * the Snoozed folder without a reminder to bring it back; if the move fails the reminder is withdrawn again.
 */
import { addReminder, locateReminder, removeReminder } from './reminders-store.js';
import { ensureSnoozedFolder, highestUid, locateInSnoozed, moveToSnoozed, readMessageHeaders } from './reminders-sogo.js';
import { isSnoozable, snoozeRequest } from './snooze-model.js';

const CONCURRENCY = 3;

async function mapLimit(list, limit, task) {
  const results = new Array(list.length);
  let next = 0;
  const worker = async () => {
    for (let index = next++; index < list.length; index = next++) results[index] = await task(list[index]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  return results;
}

/** The items of a selection that can be snoozed. */
export const snoozableItems = (items) => items.filter((item) => isSnoozable(item.folder));

/**
 * Snoozes messages until `at` (epoch ms). Resolves to the items that were snoozed; rejects with the reason when nothing was
 * (a failure part way leaves `error.moved` with the ones that were).
 * @param {{folder: object, uid: number, subject?: string, from?: string}[]} items folder is a folder node of the main mailbox
 * @param {number} at
 */
export async function snoozeMessages(items, at) {
  const target = await ensureSnoozedFolder();
  const details = await mapLimit(items, CONCURRENCY, async (item) => ({ item, headers: await readMessageHeaders(item.folder, item.uid).catch(() => null) }));
  const baseline = await highestUid(target);

  const jobs = [];
  try {
    for (const { item, headers } of details) {
      jobs.push(await addReminder(snoozeRequest({
        subject: item.subject ?? headers?.subject ?? '',
        from: item.from ?? headers?.from?.[0] ?? '',
        folder: item.folder.path,
        snoozedPath: target.path,
        messageId: headers?.messageId,
        at,
      })));
    }
  } catch (error) {
    await Promise.all(jobs.map((job) => removeReminder(job).catch(() => undefined)));
    throw error;
  }

  let moved;
  try {
    moved = await moveToSnoozed(items, target);
  } catch (error) {
    const kept = new Set(Array.isArray(error.moved) ? error.moved : []);
    await Promise.all(jobs.filter((_job, index) => !kept.has(items[index])).map((job) => removeReminder(job).catch(() => undefined)));
    throw error;
  }

  // Best effort: the uid only speeds up the way back; the Message-ID (or the subject) finds the message without it.
  const uids = await locateInSnoozed(target, details.map(({ item, headers }) => ({ messageId: headers?.messageId, subject: item.subject ?? headers?.subject ?? '' })), baseline);
  await Promise.all(jobs.map((job, index) => (uids[index] ? locateReminder(job, uids[index]).catch(() => undefined) : undefined)));
  return moved;
}
