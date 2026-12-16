import type { FolderNode } from './folders';
import { must } from './test-support';
import { zonedTimeToEpoch } from './compose-schedule';
import {
  MAX_SNOOZE_DAYS,
  SNOOZED_FOLDER,
  isSnoozable,
  matchSnoozed,
  snoozeChoices,
  snoozeRequest,
  uidsAbove,
  validateSnoozeTime,
} from './snooze-model';

const NY = 'America/New_York';
const DAY = 86_400_000;
const at = (text: string, zone: string, hour = 8, minute = 0): number => {
  const [year = 0, month = 0, day = 0] = text.split('-').map(Number);
  return must(zonedTimeToEpoch({ year, month, day, hour, minute }, zone), text);
};
const choiceMap = (now: number, zone: string) =>
  Object.fromEntries(snoozeChoices(now, zone).map((choice) => [choice.id, new Date(choice.at).toISOString()]));

describe('snoozeChoices', () => {
  // 2030-01-02 is a Wednesday.
  it("offers later today, tomorrow morning, the weekend and next week in the user's zone", () => {
    const wednesdayNoon = at('2030-01-02', NY, 12);
    expect(choiceMap(wednesdayNoon, NY)).toStrictEqual({
      later: '2030-01-02T22:00:00.000Z', // 17:00 in New York
      tomorrow: '2030-01-03T13:00:00.000Z',
      weekend: '2030-01-05T13:00:00.000Z', // Saturday 08:00
      nextweek: '2030-01-07T13:00:00.000Z', // Monday 08:00
    });
    expect(snoozeChoices(wednesdayNoon, NY).map((choice) => choice.label)).toStrictEqual([
      'Later today',
      'Tomorrow morning',
      'This weekend',
      'Next week',
    ]);
  });

  it('uses 20:00 when 17:00 is less than an hour away, and offers no later today after that', () => {
    expect(choiceMap(at('2030-01-02', NY, 16, 30), NY).later).toBe('2030-01-03T01:00:00.000Z');
    expect(choiceMap(at('2030-01-02', NY, 19, 30), NY).later).toBe(undefined);
    expect(choiceMap(at('2030-01-02', NY, 21), NY).later).toBe(undefined);
  });

  it('leaves out choices that would repeat another or do not exist', () => {
    // Friday: tomorrow is Saturday, so "this weekend" would be the same moment.
    const friday = choiceMap(at('2030-01-04', NY, 9), NY);
    expect(friday.weekend).toBe(undefined);
    expect(friday.tomorrow).toBe('2030-01-05T13:00:00.000Z');
    // Saturday: no weekend choice; next week is Monday.
    const saturday = choiceMap(at('2030-01-05', NY, 9), NY);
    expect(saturday.weekend).toBe(undefined);
    expect(saturday.nextweek).toBe('2030-01-07T13:00:00.000Z');
    // Sunday: Monday morning is tomorrow, so only one of the two is listed.
    const sunday = choiceMap(at('2030-01-06', NY, 9), NY);
    expect(sunday.weekend).toBe(undefined);
    expect(sunday.tomorrow).toBe('2030-01-07T13:00:00.000Z');
    expect(sunday.nextweek).toBe(undefined);
    // Monday: next week is a full week away, never today.
    expect(choiceMap(at('2030-01-07', NY, 9), NY).nextweek).toBe('2030-01-14T13:00:00.000Z');
  });

  it('follows the zone, not the browser, around midnight and across a daylight saving change', () => {
    const lateInNewYork = Date.UTC(2030, 0, 3, 3, 30); // 22:30 on Wednesday 2 January in New York, already Thursday in UTC
    expect(choiceMap(lateInNewYork, NY).tomorrow).toBe('2030-01-03T13:00:00.000Z');
    expect(choiceMap(lateInNewYork, 'UTC').tomorrow).toBe('2030-01-04T08:00:00.000Z');
    // The clocks in New York go forward on Sunday 10 March 2030: Monday 08:00 is then 12:00 UTC, not 13:00.
    expect(choiceMap(at('2030-03-08', NY, 9), NY).nextweek).toBe('2030-03-11T12:00:00.000Z');
  });

  it('only ever offers times in the future, soonest first', () => {
    for (const day of ['2030-01-01', '2030-01-04', '2030-01-06', '2030-03-09']) {
      for (const hour of [0, 7, 13, 18, 23]) {
        const now = at(day, NY, hour);
        const times = snoozeChoices(now, NY).map((choice) => choice.at);
        expect(times.every((time) => time > now)).toBeTruthy();
        expect([...times].sort((a, b) => a - b)).toStrictEqual(times);
        expect(new Set(times).size).toBe(times.length);
      }
    }
  });
});

describe('validateSnoozeTime', () => {
  const now = Date.UTC(2030, 0, 1, 12);
  it('accepts times from a minute ahead to a year ahead', () => {
    expect(validateSnoozeTime(now + 60_000, now)).toBe(null);
    expect(validateSnoozeTime(now + MAX_SNOOZE_DAYS * DAY, now)).toBe(null);
  });
  it('refuses the past, the next seconds, too far and nonsense', () => {
    expect(validateSnoozeTime(now - 1, now)).toMatch(/at least a minute/);
    expect(validateSnoozeTime(now + 59_000, now)).toMatch(/at least a minute/);
    expect(validateSnoozeTime(now + (MAX_SNOOZE_DAYS + 1) * DAY, now)).toMatch(/within the next year/);
    expect(validateSnoozeTime(Number.NaN, now)).toMatch(/Choose a date/);
  });
});

describe('isSnoozable', () => {
  const folder = (overrides: Partial<FolderNode> = {}) => ({
    accountId: '0',
    path: 'INBOX',
    type: 'inbox',
    ...overrides,
  });
  it('allows the main mailbox, except drafts and the Snoozed folder itself', () => {
    expect(isSnoozable(folder())).toBe(true);
    expect(isSnoozable(folder({ path: 'Projects/Alpha', type: 'folder' }))).toBe(true);
    expect(isSnoozable(folder({ path: 'Drafts', type: 'draft' }))).toBe(false);
    expect(isSnoozable(folder({ path: SNOOZED_FOLDER, type: 'folder' }))).toBe(false);
    expect(isSnoozable(folder({ path: 'snoozed', type: 'folder' }))).toBe(false);
    expect(isSnoozable(folder({ accountId: '1' }))).toBe(false);
  });
});

describe('snoozeRequest', () => {
  const input = {
    subject: 'Quarterly numbers',
    from: 'Dana <dana@example.test>',
    folder: 'INBOX',
    snoozedPath: 'Snoozed',
    uid: 7,
    messageId: '<q3@example.test>',
    at: Date.UTC(2030, 0, 3, 13),
  };

  it('is what the server accepts, and nothing more', () => {
    const body = snoozeRequest(input);
    expect(body).toStrictEqual({
      kind: 'snooze',
      dueAt: '2030-01-03T13:00:00.000Z',
      subject: 'Quarterly numbers',
      from: 'Dana <dana@example.test>',
      folder: 'INBOX',
      snoozed: { path: 'Snoozed', uid: 7 },
      messageId: '<q3@example.test>',
      flag: false,
    });
  });

  it('leaves out what is not known and cuts long text', () => {
    const body = snoozeRequest({
      ...input,
      uid: undefined,
      messageId: '',
      subject: 'x'.repeat(500),
      from: ` ${'y'.repeat(500)} `,
    });
    expect(body.snoozed).toStrictEqual({ path: 'Snoozed' });
    expect('messageId' in body).toBe(false);
    expect(body.subject.length).toBe(200);
    expect(body.from.length).toBe(200);
  });
});

describe('finding a message in the Snoozed folder', () => {
  it('lists the uids above a baseline, newest first', () => {
    expect(uidsAbove([3, 9, 5, 7, 2], 5)).toStrictEqual([9, 7]);
    expect(uidsAbove([3, 2], 5)).toStrictEqual([]);
    expect(uidsAbove([], 0)).toStrictEqual([]);
  });

  it('matches by Message-ID, ignoring case, and never by a different one', () => {
    const candidates = [
      { uid: 9, messageId: '<A@x>', subject: 'Plan' },
      { uid: 8, messageId: '<b@x>', subject: 'Plan' },
    ];
    expect(matchSnoozed(candidates, { messageId: '<a@X>', subject: 'Plan' })?.uid).toBe(9);
    expect(matchSnoozed(candidates, { messageId: '<c@x>', subject: 'Plan' })).toBe(null);
  });

  it('falls back to the subject only when exactly one candidate has it', () => {
    expect(
      matchSnoozed(
        [
          { uid: 9, subject: 'Plan' },
          { uid: 8, subject: 'Other' },
        ],
        { subject: 'Plan' },
      )?.uid,
    ).toBe(9);
    expect(
      matchSnoozed(
        [
          { uid: 9, subject: 'Plan' },
          { uid: 8, subject: 'Plan' },
        ],
        { subject: 'Plan' },
      ),
    ).toBe(null);
    expect(matchSnoozed([], { subject: 'Plan' })).toBe(null);
  });
});
