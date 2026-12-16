import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { registerBody } from '../../server/mailbox-jobs.ts';
import { zonedTimeToEpoch } from '../../web/js/views/mail/compose-schedule.js';
import { MAX_SNOOZE_DAYS, SNOOZED_FOLDER, isSnoozable, matchSnoozed, snoozeChoices, snoozeRequest, uidsAbove, validateSnoozeTime } from '../../web/js/views/mail/snooze-model.js';

const NY = 'America/New_York';
const DAY = 86_400_000;
const at = (text, zone, hour = 8, minute = 0) => {
  const [year, month, day] = text.split('-').map(Number);
  return zonedTimeToEpoch({ year, month, day, hour, minute }, zone);
};
const choiceMap = (now, zone) => Object.fromEntries(snoozeChoices(now, zone).map((choice) => [choice.id, new Date(choice.at).toISOString()]));

describe('snoozeChoices', () => {
  // 2030-01-02 is a Wednesday.
  it('offers later today, tomorrow morning, the weekend and next week in the user\'s zone', () => {
    const wednesdayNoon = at('2030-01-02', NY, 12);
    assert.deepEqual(choiceMap(wednesdayNoon, NY), {
      later: '2030-01-02T22:00:00.000Z', // 17:00 in New York
      tomorrow: '2030-01-03T13:00:00.000Z',
      weekend: '2030-01-05T13:00:00.000Z', // Saturday 08:00
      nextweek: '2030-01-07T13:00:00.000Z', // Monday 08:00
    });
    assert.deepEqual(snoozeChoices(wednesdayNoon, NY).map((choice) => choice.label), ['Later today', 'Tomorrow morning', 'This weekend', 'Next week']);
  });

  it('uses 20:00 when 17:00 is less than an hour away, and offers no later today after that', () => {
    assert.equal(choiceMap(at('2030-01-02', NY, 16, 30), NY).later, '2030-01-03T01:00:00.000Z');
    assert.equal(choiceMap(at('2030-01-02', NY, 19, 30), NY).later, undefined);
    assert.equal(choiceMap(at('2030-01-02', NY, 21), NY).later, undefined);
  });

  it('leaves out choices that would repeat another or do not exist', () => {
    // Friday: tomorrow is Saturday, so "this weekend" would be the same moment.
    const friday = choiceMap(at('2030-01-04', NY, 9), NY);
    assert.equal(friday.weekend, undefined);
    assert.equal(friday.tomorrow, '2030-01-05T13:00:00.000Z');
    // Saturday: no weekend choice; next week is Monday.
    const saturday = choiceMap(at('2030-01-05', NY, 9), NY);
    assert.equal(saturday.weekend, undefined);
    assert.equal(saturday.nextweek, '2030-01-07T13:00:00.000Z');
    // Sunday: Monday morning is tomorrow, so only one of the two is listed.
    const sunday = choiceMap(at('2030-01-06', NY, 9), NY);
    assert.equal(sunday.weekend, undefined);
    assert.equal(sunday.tomorrow, '2030-01-07T13:00:00.000Z');
    assert.equal(sunday.nextweek, undefined);
    // Monday: next week is a full week away, never today.
    assert.equal(choiceMap(at('2030-01-07', NY, 9), NY).nextweek, '2030-01-14T13:00:00.000Z');
  });

  it('follows the zone, not the browser, around midnight and across a daylight saving change', () => {
    const lateInNewYork = Date.UTC(2030, 0, 3, 3, 30); // 22:30 on Wednesday 2 January in New York, already Thursday in UTC
    assert.equal(choiceMap(lateInNewYork, NY).tomorrow, '2030-01-03T13:00:00.000Z');
    assert.equal(choiceMap(lateInNewYork, 'UTC').tomorrow, '2030-01-04T08:00:00.000Z');
    // The clocks in New York go forward on Sunday 10 March 2030: Monday 08:00 is then 12:00 UTC, not 13:00.
    assert.equal(choiceMap(at('2030-03-08', NY, 9), NY).nextweek, '2030-03-11T12:00:00.000Z');
  });

  it('only ever offers times in the future, soonest first', () => {
    for (const day of ['2030-01-01', '2030-01-04', '2030-01-06', '2030-03-09']) {
      for (const hour of [0, 7, 13, 18, 23]) {
        const now = at(day, NY, hour);
        const times = snoozeChoices(now, NY).map((choice) => choice.at);
        assert.ok(times.every((time) => time > now));
        assert.deepEqual([...times].sort((a, b) => a - b), times);
        assert.equal(new Set(times).size, times.length);
      }
    }
  });
});

describe('validateSnoozeTime', () => {
  const now = Date.UTC(2030, 0, 1, 12);
  it('accepts times from a minute ahead to a year ahead', () => {
    assert.equal(validateSnoozeTime(now + 60_000, now), null);
    assert.equal(validateSnoozeTime(now + MAX_SNOOZE_DAYS * DAY, now), null);
  });
  it('refuses the past, the next seconds, too far and nonsense', () => {
    assert.match(validateSnoozeTime(now - 1, now), /at least a minute/);
    assert.match(validateSnoozeTime(now + 59_000, now), /at least a minute/);
    assert.match(validateSnoozeTime(now + (MAX_SNOOZE_DAYS + 1) * DAY, now), /within the next year/);
    assert.match(validateSnoozeTime(Number.NaN, now), /Choose a date/);
  });
});

describe('isSnoozable', () => {
  const folder = (overrides) => ({ accountId: '0', path: 'INBOX', type: 'inbox', ...overrides });
  it('allows the main mailbox, except drafts and the Snoozed folder itself', () => {
    assert.equal(isSnoozable(folder()), true);
    assert.equal(isSnoozable(folder({ path: 'Projects/Alpha', type: 'folder' })), true);
    assert.equal(isSnoozable(folder({ path: 'Drafts', type: 'draft' })), false);
    assert.equal(isSnoozable(folder({ path: SNOOZED_FOLDER, type: 'folder' })), false);
    assert.equal(isSnoozable(folder({ path: 'snoozed', type: 'folder' })), false);
    assert.equal(isSnoozable(folder({ accountId: '1' })), false);
  });
});

describe('snoozeRequest', () => {
  const input = { subject: 'Quarterly numbers', from: 'Dana <dana@example.test>', folder: 'INBOX', snoozedPath: 'Snoozed', uid: 7, messageId: '<q3@example.test>', at: Date.UTC(2030, 0, 3, 13) };

  it('is what the server accepts, and nothing more', () => {
    const body = snoozeRequest(input);
    assert.deepEqual(body, {
      kind: 'snooze',
      dueAt: '2030-01-03T13:00:00.000Z',
      subject: 'Quarterly numbers',
      from: 'Dana <dana@example.test>',
      folder: 'INBOX',
      snoozed: { path: 'Snoozed', uid: 7 },
      messageId: '<q3@example.test>',
      flag: false,
    });
    assert.deepEqual(registerBody.parse(body), body);
  });

  it('leaves out what is not known and cuts long text', () => {
    const body = snoozeRequest({ ...input, uid: undefined, messageId: '', subject: 'x'.repeat(500), from: ` ${'y'.repeat(500)} ` });
    assert.deepEqual(body.snoozed, { path: 'Snoozed' });
    assert.equal('messageId' in body, false);
    assert.equal(body.subject.length, 200);
    assert.equal(body.from.length, 200);
    assert.ok(registerBody.safeParse(body).success);
  });
});

describe('finding a message in the Snoozed folder', () => {
  it('lists the uids above a baseline, newest first', () => {
    assert.deepEqual(uidsAbove([3, 9, 5, 7, 2], 5), [9, 7]);
    assert.deepEqual(uidsAbove([3, 2], 5), []);
    assert.deepEqual(uidsAbove([], 0), []);
  });

  it('matches by Message-ID, ignoring case, and never by a different one', () => {
    const candidates = [{ uid: 9, messageId: '<A@x>', subject: 'Plan' }, { uid: 8, messageId: '<b@x>', subject: 'Plan' }];
    assert.equal(matchSnoozed(candidates, { messageId: '<a@X>', subject: 'Plan' })?.uid, 9);
    assert.equal(matchSnoozed(candidates, { messageId: '<c@x>', subject: 'Plan' }), null);
  });

  it('falls back to the subject only when exactly one candidate has it', () => {
    assert.equal(matchSnoozed([{ uid: 9, subject: 'Plan' }, { uid: 8, subject: 'Other' }], { subject: 'Plan' })?.uid, 9);
    assert.equal(matchSnoozed([{ uid: 9, subject: 'Plan' }, { uid: 8, subject: 'Plan' }], { subject: 'Plan' }), null);
    assert.equal(matchSnoozed([], { subject: 'Plan' }), null);
  });
});
