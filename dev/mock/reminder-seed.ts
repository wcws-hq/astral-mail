/**
 * Development-only: who and what the seeded scheduled messages and reminders are about. dev/seed-jobs.ts makes them
 * (MOCK_SCHEDULED=<count>, MOCK_REMINDERS=<count>), and the mock mailbox (mail-data.ts) holds the Sent copy of every seeded
 * follow-up, so "Open sent message" and "Send a nudge" in Reminders have a message to open. Both read the names from here.
 */
const PEOPLE = ['Dana Whitfield', 'Marcus Chen', 'Priya Nair', 'Tomas Berg', 'Hana Okafor', 'Luca Romano', 'Ines Duarte', 'Sam Patel', 'Nora Lindqvist', 'Omar Haddad'];
const SUBJECTS = ['Quarterly numbers', 'Lunch on Thursday?', 'Contract draft v3', 'Invitation: design review', 'Re: Travel plans', 'Invoice 2041', 'Welcome aboard', 'Notes from the call', 'Slides for Monday', 'Parking permit renewal', 'Reference letter', 'Weekend hike'];
const DAY_MS = 86_400_000;
/** Of every ten seeded reminders the first four are snoozed messages and the rest follow-ups. */
const FOLLOW_UPS_FROM = 4;

export const personName = (index: number): string => PEOPLE[index % PEOPLE.length] ?? 'Dana Whitfield';
export const plainAddress = (index: number): string => `${personName(index).toLowerCase().replace(/[^a-z]+/g, '.')}@example.test`;
export const address = (index: number): string => `${personName(index)} <${plainAddress(index)}>`;
export const subject = (index: number): string => `${SUBJECTS[index % SUBJECTS.length] ?? 'Hello'}${index >= SUBJECTS.length ? ` (${Math.floor(index / SUBJECTS.length) + 1})` : ''}`;

interface SeededFollowUp {
  /** Its place among the seeded reminders. */
  readonly index: number;
  /** Unique among the seeded follow-ups, so the Sent copy can be found by it. */
  readonly subject: string;
  /** Indexes of the people it went to (see personName and plainAddress). */
  readonly people: readonly number[];
  readonly sentAt: number;
  readonly days: number;
}

/** The follow-ups among `count` seeded reminders. */
export function seededFollowUps(count: number, now: number): SeededFollowUp[] {
  const list: SeededFollowUp[] = [];
  for (let index = 0; index < count; index += 1) {
    if (index % 10 < FOLLOW_UPS_FROM) continue;
    list.push({ index, subject: subject(index + 1), people: [index, ...(index % 3 === 0 ? [index + 4] : [])], sentAt: now - ((index % 5) + 1) * DAY_MS, days: (index % 5) + 1 });
  }
  return list;
}
