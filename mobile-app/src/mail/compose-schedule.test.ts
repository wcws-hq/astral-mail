import { makeFormatter } from './format';
import { savePayload } from './compose-model';
import { messageSegments } from './paths';
import {
  addDays,
  dateInputValue,
  describeCountdown,
  describeSendTime,
  effectiveTimeZone,
  parseCustomTime,
  quickPicks,
  scheduleRequest,
  shortSendTime,
  timeInputValue,
  validateSendTime,
  zoneAbbreviation,
  zonedTimeToEpoch,
} from './compose-schedule';
import type { QuickPick } from './compose-schedule';
import { must } from './test-support';

const NY = 'America/New_York';
const iso = (epoch: number) => new Date(epoch).toISOString();
const atOrNull = (text: string, zone: string, hour = 8, minute = 0): number | null => {
  const [year = 0, month = 0, day = 0] = text.split('-').map(Number);
  return zonedTimeToEpoch({ year, month, day, hour, minute }, zone);
};
const at = (text: string, zone: string, hour = 8, minute = 0): number => must(atOrNull(text, zone, hour, minute), text);

describe('zonedTimeToEpoch', () => {
  it('converts a wall-clock time in a zone to the right instant, in winter and summer', () => {
    expect(iso(at('2030-01-03', NY))).toBe('2030-01-03T13:00:00.000Z');
    expect(iso(at('2030-07-01', NY))).toBe('2030-07-01T12:00:00.000Z');
    expect(iso(at('2030-03-31', 'Europe/Paris'))).toBe('2030-03-31T06:00:00.000Z');
    expect(iso(at('2030-01-03', 'Asia/Kolkata'))).toBe('2030-01-03T02:30:00.000Z');
    expect(iso(at('2030-01-03', 'UTC'))).toBe('2030-01-03T08:00:00.000Z');
  });

  it('refuses a time that does not exist because the clocks jump forward', () => {
    expect(atOrNull('2030-03-10', NY, 2, 30)).toBe(null);
    expect(iso(at('2030-03-10', NY, 3, 30))).toBe('2030-03-10T07:30:00.000Z');
  });

  it('takes the first of the two instants when the clocks fall back', () => {
    expect(iso(at('2030-11-03', NY, 1, 30))).toBe('2030-11-03T05:30:00.000Z');
  });
});

describe('quickPicks', () => {
  const ids = (picks: QuickPick[]) => picks.map((pick) => pick.id);

  it('offers later today, tomorrow morning and Monday morning in the given zone', () => {
    const picks = quickPicks(Date.parse('2030-01-02T14:00:00Z'), NY); // Wednesday 09:00 in New York
    expect(ids(picks)).toStrictEqual(['later', 'tomorrow', 'monday']);
    expect(picks.map((pick) => iso(pick.at))).toStrictEqual([
      '2030-01-02T22:00:00.000Z',
      '2030-01-03T13:00:00.000Z',
      '2030-01-07T13:00:00.000Z',
    ]);
    expect(picks.map((pick) => pick.label)).toStrictEqual(['Later today', 'Tomorrow morning', 'Monday morning']);
  });

  it('moves later today to the evening when the afternoon slot is under an hour away, and drops it late at night', () => {
    const evening = quickPicks(Date.parse('2030-01-02T21:30:00Z'), NY); // 16:30
    expect(iso(must(evening[0]).at)).toBe('2030-01-03T01:00:00.000Z'); // 20:00
    const night = quickPicks(Date.parse('2030-01-04T01:30:00Z'), NY); // Thursday 20:30
    expect(ids(night)).toStrictEqual(['tomorrow', 'monday']);
  });

  it('uses the zone calendar, not the machine calendar', () => {
    const picks = quickPicks(Date.parse('2030-01-02T23:30:00Z'), 'Asia/Tokyo'); // Thursday 08:30 in Tokyo
    expect(iso(must(picks.find((pick) => pick.id === 'tomorrow')).at)).toBe('2030-01-03T23:00:00.000Z');
  });

  it('skips Monday morning when tomorrow already is Monday, and jumps a week when today is Monday', () => {
    expect(ids(quickPicks(Date.parse('2030-01-06T15:00:00Z'), NY))).toStrictEqual(['later', 'tomorrow']); // Sunday
    const monday = quickPicks(Date.parse('2030-01-07T15:00:00Z'), NY);
    expect(iso(must(monday.find((pick) => pick.id === 'monday')).at)).toBe('2030-01-14T13:00:00.000Z');
  });
});

/** The time parseCustomTime read, failing the test when it reported an error. */
const customAt = (dateText: string, timeText: string, zone: string): number => {
  const result = parseCustomTime(dateText, timeText, zone);
  if (!('at' in result)) throw new Error(result.error);
  return result.at;
};
const customError = (dateText: string, timeText: string, zone: string): string => {
  const result = parseCustomTime(dateText, timeText, zone);
  return 'error' in result ? result.error : '';
};

describe('parseCustomTime', () => {
  it('reads date and time inputs in the zone', () => {
    expect(iso(customAt('2030-01-03', '08:15', NY))).toBe('2030-01-03T13:15:00.000Z');
  });

  it('explains bad input', () => {
    expect(customError('', '08:00', NY)).toMatch(/Choose a date/);
    expect(customError('2030-01-03', '', NY)).toMatch(/Choose a date/);
    expect(customError('2030-02-30', '08:00', NY)).toMatch(/not valid/);
    expect(customError('2030-01-03', '25:00', NY)).toMatch(/not valid/);
    expect(customError('2030-03-10', '02:30', NY)).toMatch(/does not exist/);
  });
});

describe('validateSendTime', () => {
  const now = Date.parse('2030-01-02T14:00:00Z');
  const minute = 60_000;
  const hour = 3_600_000;

  it('needs a time at least a minute ahead and within the horizon', () => {
    expect(validateSendTime(now + minute, now, 72)).toBe(null);
    expect(validateSendTime(now + 72 * hour, now, 72)).toBe(null);
    expect(validateSendTime(now + minute - 1, now, 72)).toMatch(/at least a minute/);
    expect(validateSendTime(now - hour, now, 72)).toMatch(/at least a minute/);
    expect(validateSendTime(now + 72 * hour + 1, now, 72)).toMatch(/within the next 3 days/);
    expect(validateSendTime(now + 30 * hour, now, 24)).toMatch(/within the next day/);
    expect(validateSendTime(now + 30 * hour, now, 12)).toMatch(/within the next 12 hours/);
    expect(validateSendTime(Number.NaN, now, 72)).toMatch(/Choose a date/);
  });
});

describe('describing a send time', () => {
  const formatter = makeFormatter({ SOGoLanguage: 'English', SOGoTimeZone: NY });
  const epoch = Date.parse('2030-01-03T13:00:00Z');

  it('shows the exact local time and the zone', () => {
    const text = describeSendTime(epoch, formatter, NY);
    expect(text).toMatch(/Thursday, January 3, 2030 at 8:00 AM EST \(America\/New_York\)/);
  });

  it('has a compact form with the weekday and zone', () => {
    expect(shortSendTime(epoch, formatter, NY)).toMatch(/^Thu .*2030.* 8:00 AM EST$/);
  });

  it('names the zone and formats inputs for the zone', () => {
    expect(zoneAbbreviation(Date.parse('2030-07-01T12:00:00Z'), NY)).toBe('EDT');
    expect(dateInputValue(Date.parse('2030-01-03T03:00:00Z'), NY)).toBe('2030-01-02');
    expect(timeInputValue(Date.parse('2030-01-03T03:05:00Z'), NY)).toBe('22:05');
  });

  it('uses the SOGo zone when set, else the browser zone', () => {
    expect(effectiveTimeZone('Europe/Paris')).toBe('Europe/Paris');
    expect(effectiveTimeZone('')).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(effectiveTimeZone(undefined)).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });
});

describe('describeCountdown', () => {
  it('rounds to a readable distance', () => {
    expect(describeCountdown(-5_000)).toBe('any moment now');
    expect(describeCountdown(29_000)).toBe('any moment now');
    expect(describeCountdown(30_000)).toBe('in 1 minute');
    expect(describeCountdown(60_000)).toBe('in 1 minute');
    expect(describeCountdown(90_000)).toBe('in 2 minutes');
    expect(describeCountdown(3_600_000)).toBe('in 1 hour');
    expect(describeCountdown(3 * 3_600_000)).toBe('in 3 hours');
    expect(describeCountdown(47 * 3_600_000)).toBe('in 47 hours');
    expect(describeCountdown(50 * 3_600_000)).toBe('in 2 days');
  });
});

describe('scheduleRequest', () => {
  const model = {
    from: 'Me <me@example.test>',
    replyTo: '',
    to: ['you@example.test'],
    cc: [],
    bcc: [],
    subject: 'Hi',
    priority: 3,
    receipt: false,
    isHTML: true,
    text: '<p>Hello</p>',
    attachments: [],
  };
  const draft = { accountId: '0', mailboxPath: 'Drafts', draftId: 'newDraft-1' };

  it('carries the composed message, its attachment names and where the saved draft is', () => {
    const withFiles = {
      ...model,
      attachments: [
        { filename: 'Report.pdf', status: 'done' },
        { filename: 'Broken.zip', status: 'error' },
      ],
    };
    const body = scheduleRequest(draft, withFiles, Date.parse('2030-01-03T13:00:00Z'), { folder: 'Drafts', uid: 7 });
    expect(body.sendAt).toBe('2030-01-03T13:00:00.000Z');
    expect(body.message).toStrictEqual({
      from: 'Me <me@example.test>',
      to: ['you@example.test'],
      cc: [],
      bcc: [],
      subject: 'Hi',
      priority: 3,
      receipt: false,
      isHTML: true,
      text: '<p>Hello</p>',
    });
    expect(body.attachments).toStrictEqual(['Report.pdf']);
    expect(body.draft).toStrictEqual({
      accountId: '0',
      folder: 'Drafts',
      uid: 7,
      draftId: 'newDraft-1',
      segments: ['Mail', '0', 'folderDrafts', '7'],
    });
    expect('request' in body).toBe(false);
  });

  it('sends exactly what savePayload would, minus the S/MIME flags', () => {
    const { sign, encrypt, ...rest } = savePayload({ ...model, replyTo: 'Reply <reply@example.test>' });
    expect(sign).toBe(false);
    expect(encrypt).toBe(false);
    expect(
      scheduleRequest(draft, { ...model, replyTo: 'Reply <reply@example.test>' }, 1, { folder: 'Drafts', uid: 1 })
        .message,
    ).toStrictEqual(rest);
  });

  it('encodes nested folders the way SOGo addresses them and survives a JSON round trip', () => {
    const body = scheduleRequest({ accountId: '1', mailboxPath: 'Work/My Drafts', draftId: '12' }, model, 1, {
      folder: 'Work/My Drafts',
      uid: 15,
    });
    expect(must(body.draft).segments).toStrictEqual(['Mail', '1', 'folderWork', 'folderMy_SP_Drafts', '15']);
    const sent = JSON.parse(JSON.stringify(body));
    expect('replyTo' in sent.message).toBe(false);
    expect(Object.keys(sent.message).sort()).toStrictEqual([
      'bcc',
      'cc',
      'from',
      'isHTML',
      'priority',
      'receipt',
      'subject',
      'text',
      'to',
    ]);
  });

  it('has no draft when it was not saved, and refuses attachments then, instead of dropping them', () => {
    const body = scheduleRequest(draft, model, 1, { folder: 'Drafts', uid: null });
    expect('draft' in body).toBe(false);
    expect(body.attachments).toStrictEqual([]);
    expect(() =>
      scheduleRequest(draft, { ...model, attachments: [{ filename: 'a.txt', status: 'done' }] }, 1, {
        folder: 'Drafts',
        uid: null,
      }),
    ).toThrow(/Save the draft/);
  });

  it('carries the fields the server queues: send time, message, attachment names and the saved draft', () => {
    const body = scheduleRequest(
      draft,
      { ...model, replyTo: 'Reply <reply@example.test>', attachments: [{ filename: 'Report.pdf', status: 'done' }] },
      Date.parse('2030-01-03T13:00:00Z'),
      { folder: 'Drafts', uid: 7 },
    );
    expect(body.sendAt).toBe('2030-01-03T13:00:00.000Z');
    expect(body.message.replyTo).toBe('Reply <reply@example.test>');
    expect(body.attachments).toStrictEqual(['Report.pdf']);
    expect(body.draft).toStrictEqual({
      accountId: draft.accountId,
      folder: 'Drafts',
      uid: 7,
      draftId: draft.draftId,
      segments: ['Mail', ...messageSegments(draft.accountId, 'Drafts', 7)],
    });
  });
});

describe('addDays', () => {
  it('moves a calendar date across month, year and leap day boundaries', () => {
    expect(addDays({ year: 2030, month: 1, day: 31 }, 1)).toStrictEqual({ year: 2030, month: 2, day: 1 });
    expect(addDays({ year: 2030, month: 12, day: 31 }, 1)).toStrictEqual({ year: 2031, month: 1, day: 1 });
    expect(addDays({ year: 2032, month: 2, day: 28 }, 1)).toStrictEqual({ year: 2032, month: 2, day: 29 });
    expect(addDays({ year: 2030, month: 3, day: 1 }, -1)).toStrictEqual({ year: 2030, month: 2, day: 28 });
    expect(addDays({ year: 2030, month: 3, day: 9 }, 0)).toStrictEqual({ year: 2030, month: 3, day: 9 });
  });
});
