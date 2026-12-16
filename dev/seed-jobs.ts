/* eslint-disable security/detect-non-literal-fs-filename -- development only: the directory is the stack's own temporary directory */
/**
 * Development-only: fills the app's own stores with scheduled messages and reminders, so the Scheduled and Reminders screens
 * have something to show. dev/stack.ts calls it before the app starts when MOCK_SCHEDULED=<count> or MOCK_REMINDERS=<count>
 * is set. It writes through the real stores with the key the dev stack derives from its session secret, so what the app
 * shows is what it would show for real data. The store directory is emptied first (an app password stored there is lost).
 *
 * Scheduled: about half are waiting, the rest sent or not sent, one has forty recipients, one has a very long subject, one has no
 * subject, and (from eight on) one cannot be read (sealed under another key). Reminders: snoozed messages, follow-ups waiting for a reply,
 * follow-ups nobody answered (one with a possible reply) and ones that need attention. Each follow-up points at its Sent copy
 * in the mock mailbox (dev/mock/mail-data.ts seeds one per follow-up); the snoozed messages themselves are not in the mock mailbox.
 */
import { mkdir, rm } from 'node:fs/promises';
import { ReminderStore } from '../server/mailbox-jobs-store.ts';
import { ScheduleCrypto } from '../server/schedule-crypto.ts';
import { ScheduleStore, type JobMeta } from '../server/schedule-store.ts';
import { messages as mailbox } from './mock/mail-data.ts';
import { address, plainAddress, seededFollowUps, subject } from './mock/reminder-seed.ts';

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** From this many scheduled messages on, one of them cannot be read. */
const UNREADABLE_FROM = 8;
const LIMITS = { maxPendingPerUser: 1000, maxPendingTotal: 1000, maxMessageBytes: 1_000_000, maxTotalBytes: 100_000_000 };

export interface SeedOptions {
  readonly directory: string;
  readonly sessionSecret: string;
  readonly owner: string;
  readonly scheduled: number;
  readonly reminders: number;
}

async function seedScheduled(options: SeedOptions, now: number): Promise<void> {
  const open = (secret: string): Promise<ScheduleStore> =>
    ScheduleStore.open({ directory: options.directory, crypto: ScheduleCrypto.fromEnvironment({ encryptionKey: undefined, sessionSecret: secret }), limits: LIMITS });
  const message = Buffer.from('Subject: seeded\r\n\r\nThis message exists only so the queue has something to hold.\r\n');
  const draft = (index: number): NonNullable<JobMeta['draft']> => ({ accountId: '0', folder: 'Drafts', uid: 9000 + index, draftId: `seed-${index}` });

  // With enough messages, one is sealed under another key: the app lists it as one that cannot be read.
  if (options.scheduled >= UNREADABLE_FROM) {
    const stranger = await open(`${options.sessionSecret}-another-key`);
    await stranger.add({ owner: options.owner, sendAt: now + 3 * HOUR_MS, message, meta: { summary: { to: ['x@example.test'], subject: 'Sealed' } } });
  }

  const store = await open(options.sessionSecret);
  for (let index = 0; index < options.scheduled; index += 1) {
    const many = index === 2 ? Array.from({ length: 40 }, (_, person) => address(person + index)) : undefined;
    const to = many ?? [address(index), ...(index % 3 === 0 ? [plainAddress(index + 1)] : []), ...(index % 5 === 0 ? [address(index + 2), address(index + 3), address(index + 4)] : [])];
    const title = index === 4 ? 'A very long subject that goes on and on to see how the row and the reading pane cope with a line that does not fit anywhere near the width they have' : index === 6 ? '' : subject(index);
    const meta: JobMeta = { summary: { to, subject: title }, draft: draft(index) };
    const finished = index % 2 === 1;
    const added = await store.add({ owner: options.owner, sendAt: finished ? now - (index + 1) * 20 * MINUTE_MS : now + (index + 1) * 47 * MINUTE_MS, message, meta });
    if (!added.ok) throw new Error(`could not queue the seeded message: ${added.reason}`);
    if (!finished) continue;
    if (index % 4 === 1) await store.finish(added.job.id, { status: 'sent', copy: index % 8 === 1 ? 'filed' : 'not_filed', ...(index % 12 === 1 ? { note: 'The server refused one recipient: nora.lindqvist@example.test.' } : {}) });
    else await store.finish(added.job.id, { status: 'failed', error: index % 8 === 3 ? 'The mail server did not accept the message: 550 5.1.1 Recipient address rejected: User unknown.' : 'The mail server could not be reached after several tries.' });
  }
}

async function seedReminders(options: SeedOptions, now: number): Promise<void> {
  const store = await ReminderStore.open({ directory: options.directory, crypto: ScheduleCrypto.fromEnvironment({ encryptionKey: undefined, sessionSecret: options.sessionSecret }) });
  const followUps = new Map(seededFollowUps(options.reminders, now).map((entry) => [entry.index, entry]));
  // The mock mailbox seeds the Sent copy of every follow-up from the same list (dev/mock/mail-data.ts, loaded here with the same MOCK_* flags, so the uids are the mock's).
  for (let index = 0; index < options.reminders; index += 1) {
    const person = address(index + 3);
    const kind = index % 10;
    if (kind < 4) {
      const added = await store.add({ owner: options.owner, dueAt: now + (index + 1) * 3 * HOUR_MS, meta: { kind: 'snooze', subject: subject(index + 5), from: person, folder: 'INBOX', snoozed: { path: 'Snoozed', uid: 100 + index }, flag: index % 8 === 0 } });
      if (kind === 3 && added.ok) {
        await store.markWorking(added.job.id);
        await store.apply(added.job.id, { do: 'attention', error: 'The Snoozed folder no longer exists, so this message could not be brought back. Create the folder again and choose Try again.' });
      }
      continue;
    }
    const followUp = followUps.get(index);
    if (!followUp) continue;
    const copy = mailbox.find((message) => message.folder === 'Sent' && message.subject === followUp.subject);
    const meta = { kind: 'followup' as const, subject: followUp.subject, to: followUp.people.map(plainAddress), sentAt: followUp.sentAt, days: followUp.days, ...(copy ? { sent: { path: 'Sent', uid: copy.uid } } : {}) };
    const due = kind >= 7;
    const added = await store.add({ owner: options.owner, dueAt: due ? now - (index % 4 + 1) * HOUR_MS : followUp.sentAt + (index % 5 + 3) * DAY_MS, meta });
    if (!due || !added.ok) continue;
    await store.markWorking(added.job.id);
    if (kind === 9) await store.apply(added.job.id, { do: 'attention', error: 'The mail server could not be reached after several tries. Choose Try again to start over.' });
    else await store.apply(added.job.id, kind === 8 ? { do: 'due', possibleReplyFrom: plainAddress(index) } : { do: 'due' });
  }
}

/** Empties the store directory and fills it. */
export async function seedJobs(options: SeedOptions): Promise<void> {
  await rm(options.directory, { recursive: true, force: true });
  await mkdir(options.directory, { recursive: true });
  const now = Date.now();
  if (options.scheduled > 0) await seedScheduled(options, now);
  if (options.reminders > 0) await seedReminders(options, now);
}
