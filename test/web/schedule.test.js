import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { makeFormatter } from '../../web/js/core/format.js';
import { savePayload } from '../../web/js/views/mail/compose-model.js';
import { scheduleBody } from '../../server/scheduler.ts';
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
} from '../../web/js/views/mail/compose-schedule.js';

const NY = 'America/New_York';
const iso = (epoch) => new Date(epoch).toISOString();
const at = (text, zone, hour = 8, minute = 0) => {
  const [year, month, day] = text.split('-').map(Number);
  return zonedTimeToEpoch({ year, month, day, hour, minute }, zone);
};

describe('zonedTimeToEpoch', () => {
  it('converts a wall-clock time in a zone to the right instant, in winter and summer', () => {
    assert.equal(iso(at('2030-01-03', NY)), '2030-01-03T13:00:00.000Z');
    assert.equal(iso(at('2030-07-01', NY)), '2030-07-01T12:00:00.000Z');
    assert.equal(iso(at('2030-03-31', 'Europe/Paris')), '2030-03-31T06:00:00.000Z');
    assert.equal(iso(at('2030-01-03', 'Asia/Kolkata')), '2030-01-03T02:30:00.000Z');
    assert.equal(iso(at('2030-01-03', 'UTC')), '2030-01-03T08:00:00.000Z');
  });

  it('refuses a time that does not exist because the clocks jump forward', () => {
    assert.equal(at('2030-03-10', NY, 2, 30), null);
    assert.equal(iso(at('2030-03-10', NY, 3, 30)), '2030-03-10T07:30:00.000Z');
  });

  it('takes the first of the two instants when the clocks fall back', () => {
    assert.equal(iso(at('2030-11-03', NY, 1, 30)), '2030-11-03T05:30:00.000Z');
  });
});

describe('quickPicks', () => {
  const ids = (picks) => picks.map((pick) => pick.id);

  it('offers later today, tomorrow morning and Monday morning in the given zone', () => {
    const picks = quickPicks(Date.parse('2030-01-02T14:00:00Z'), NY); // Wednesday 09:00 in New York
    assert.deepEqual(ids(picks), ['later', 'tomorrow', 'monday']);
    assert.deepEqual(picks.map((pick) => iso(pick.at)), ['2030-01-02T22:00:00.000Z', '2030-01-03T13:00:00.000Z', '2030-01-07T13:00:00.000Z']);
    assert.deepEqual(picks.map((pick) => pick.label), ['Later today', 'Tomorrow morning', 'Monday morning']);
  });

  it('moves later today to the evening when the afternoon slot is under an hour away, and drops it late at night', () => {
    const evening = quickPicks(Date.parse('2030-01-02T21:30:00Z'), NY); // 16:30
    assert.equal(iso(evening[0].at), '2030-01-03T01:00:00.000Z'); // 20:00
    const night = quickPicks(Date.parse('2030-01-04T01:30:00Z'), NY); // Thursday 20:30
    assert.deepEqual(ids(night), ['tomorrow', 'monday']);
  });

  it('uses the zone calendar, not the machine calendar', () => {
    const picks = quickPicks(Date.parse('2030-01-02T23:30:00Z'), 'Asia/Tokyo'); // Thursday 08:30 in Tokyo
    assert.equal(iso(picks.find((pick) => pick.id === 'tomorrow').at), '2030-01-03T23:00:00.000Z');
  });

  it('skips Monday morning when tomorrow already is Monday, and jumps a week when today is Monday', () => {
    assert.deepEqual(ids(quickPicks(Date.parse('2030-01-06T15:00:00Z'), NY)), ['later', 'tomorrow']); // Sunday
    const monday = quickPicks(Date.parse('2030-01-07T15:00:00Z'), NY);
    assert.equal(iso(monday.find((pick) => pick.id === 'monday').at), '2030-01-14T13:00:00.000Z');
  });
});

describe('parseCustomTime', () => {
  it('reads date and time inputs in the zone', () => {
    assert.equal(iso(parseCustomTime('2030-01-03', '08:15', NY).at), '2030-01-03T13:15:00.000Z');
  });

  it('explains bad input', () => {
    assert.match(parseCustomTime('', '08:00', NY).error, /Choose a date/);
    assert.match(parseCustomTime('2030-01-03', '', NY).error, /Choose a date/);
    assert.match(parseCustomTime('2030-02-30', '08:00', NY).error, /not valid/);
    assert.match(parseCustomTime('2030-01-03', '25:00', NY).error, /not valid/);
    assert.match(parseCustomTime('2030-03-10', '02:30', NY).error, /does not exist/);
  });
});

describe('validateSendTime', () => {
  const now = Date.parse('2030-01-02T14:00:00Z');
  const minute = 60_000;
  const hour = 3_600_000;

  it('needs a time at least a minute ahead and within the horizon', () => {
    assert.equal(validateSendTime(now + minute, now, 72), null);
    assert.equal(validateSendTime(now + 72 * hour, now, 72), null);
    assert.match(validateSendTime(now + minute - 1, now, 72), /at least a minute/);
    assert.match(validateSendTime(now - hour, now, 72), /at least a minute/);
    assert.match(validateSendTime(now + 72 * hour + 1, now, 72), /within the next 3 days/);
    assert.match(validateSendTime(now + 30 * hour, now, 24), /within the next day/);
    assert.match(validateSendTime(now + 30 * hour, now, 12), /within the next 12 hours/);
    assert.match(validateSendTime(Number.NaN, now, 72), /Choose a date/);
  });
});

describe('describing a send time', () => {
  const formatter = makeFormatter({ SOGoLanguage: 'English', SOGoTimeZone: NY });
  const epoch = Date.parse('2030-01-03T13:00:00Z');

  it('shows the exact local time and the zone', () => {
    const text = describeSendTime(epoch, formatter, NY);
    assert.match(text, /Thursday, January 3, 2030 at 8:00 AM EST \(America\/New_York\)/);
  });

  it('has a compact form with the weekday and zone', () => {
    assert.match(shortSendTime(epoch, formatter, NY), /^Thu .*2030.* 8:00 AM EST$/);
  });

  it('names the zone and formats inputs for the zone', () => {
    assert.equal(zoneAbbreviation(Date.parse('2030-07-01T12:00:00Z'), NY), 'EDT');
    assert.equal(dateInputValue(Date.parse('2030-01-03T03:00:00Z'), NY), '2030-01-02');
    assert.equal(timeInputValue(Date.parse('2030-01-03T03:05:00Z'), NY), '22:05');
  });

  it('uses the SOGo zone when set, else the browser zone', () => {
    assert.equal(effectiveTimeZone('Europe/Paris'), 'Europe/Paris');
    assert.equal(effectiveTimeZone(''), Intl.DateTimeFormat().resolvedOptions().timeZone);
    assert.equal(effectiveTimeZone(undefined), Intl.DateTimeFormat().resolvedOptions().timeZone);
  });
});

describe('describeCountdown', () => {
  it('rounds to a readable distance', () => {
    assert.equal(describeCountdown(-5_000), 'any moment now');
    assert.equal(describeCountdown(29_000), 'any moment now');
    assert.equal(describeCountdown(30_000), 'in 1 minute');
    assert.equal(describeCountdown(60_000), 'in 1 minute');
    assert.equal(describeCountdown(90_000), 'in 2 minutes');
    assert.equal(describeCountdown(3_600_000), 'in 1 hour');
    assert.equal(describeCountdown(3 * 3_600_000), 'in 3 hours');
    assert.equal(describeCountdown(47 * 3_600_000), 'in 47 hours');
    assert.equal(describeCountdown(50 * 3_600_000), 'in 2 days');
  });
});

describe('scheduleRequest', () => {
  const model = { from: 'Me <me@example.test>', replyTo: '', to: ['you@example.test'], cc: [], bcc: [], subject: 'Hi', priority: 3, receipt: false, isHTML: true, text: '<p>Hello</p>', attachments: [] };
  const draft = { accountId: '0', mailboxPath: 'Drafts', draftId: 'newDraft-1' };

  it('carries the composed message, its attachment names and where the saved draft is', () => {
    const withFiles = { ...model, attachments: [{ filename: 'Report.pdf', status: 'done' }, { filename: 'Broken.zip', status: 'error' }] };
    const body = scheduleRequest(draft, withFiles, Date.parse('2030-01-03T13:00:00Z'), { folder: 'Drafts', uid: 7 });
    assert.equal(body.sendAt, '2030-01-03T13:00:00.000Z');
    assert.deepEqual(body.message, { from: 'Me <me@example.test>', to: ['you@example.test'], cc: [], bcc: [], subject: 'Hi', priority: 3, receipt: false, isHTML: true, text: '<p>Hello</p>' });
    assert.deepEqual(body.attachments, ['Report.pdf']);
    assert.deepEqual(body.draft, { accountId: '0', folder: 'Drafts', uid: 7, draftId: 'newDraft-1', segments: ['Mail', '0', 'folderDrafts', '7'] });
    assert.equal('request' in body, false, 'no SOGo request is stored any more');
  });

  it('sends exactly what savePayload would, minus the S/MIME flags', () => {
    const { sign, encrypt, ...rest } = savePayload({ ...model, replyTo: 'Reply <reply@example.test>' });
    assert.equal(sign, false);
    assert.equal(encrypt, false);
    assert.deepEqual(scheduleRequest(draft, { ...model, replyTo: 'Reply <reply@example.test>' }, 1, { folder: 'Drafts', uid: 1 }).message, rest);
  });

  it('encodes nested folders the way SOGo addresses them and survives a JSON round trip', () => {
    const body = scheduleRequest({ accountId: '1', mailboxPath: 'Work/My Drafts', draftId: '12' }, model, 1, { folder: 'Work/My Drafts', uid: 15 });
    assert.deepEqual(body.draft.segments, ['Mail', '1', 'folderWork', 'folderMy_SP_Drafts', '15']);
    const sent = JSON.parse(JSON.stringify(body));
    assert.equal('replyTo' in sent.message, false);
    assert.deepEqual(Object.keys(sent.message).sort(), ['bcc', 'cc', 'from', 'isHTML', 'priority', 'receipt', 'subject', 'text', 'to']);
  });

  it('has no draft when it was not saved, and refuses attachments then, instead of dropping them', () => {
    const body = scheduleRequest(draft, model, 1, { folder: 'Drafts', uid: null });
    assert.equal('draft' in body, false);
    assert.deepEqual(body.attachments, []);
    assert.throws(() => scheduleRequest(draft, { ...model, attachments: [{ filename: 'a.txt', status: 'done' }] }, 1, { folder: 'Drafts', uid: null }), /Save the draft/);
  });

  it('is accepted by the server, field for field', () => {
    const body = scheduleRequest(draft, { ...model, replyTo: 'Reply <reply@example.test>', attachments: [{ filename: 'Report.pdf', status: 'done' }] }, Date.parse('2030-01-03T13:00:00Z'), { folder: 'Drafts', uid: 7 });
    const parsed = scheduleBody.safeParse(JSON.parse(JSON.stringify(body)));
    assert.ok(parsed.success, JSON.stringify(parsed.error?.issues));
    assert.equal(scheduleBody.safeParse({ ...JSON.parse(JSON.stringify(body)), extra: 1 }).success, false);
  });
});

describe('addDays', () => {
  it('moves a calendar date across month, year and leap day boundaries', () => {
    assert.deepEqual(addDays({ year: 2030, month: 1, day: 31 }, 1), { year: 2030, month: 2, day: 1 });
    assert.deepEqual(addDays({ year: 2030, month: 12, day: 31 }, 1), { year: 2031, month: 1, day: 1 });
    assert.deepEqual(addDays({ year: 2032, month: 2, day: 28 }, 1), { year: 2032, month: 2, day: 29 });
    assert.deepEqual(addDays({ year: 2030, month: 3, day: 1 }, -1), { year: 2030, month: 2, day: 28 });
    assert.deepEqual(addDays({ year: 2030, month: 3, day: 9 }, 0), { year: 2030, month: 3, day: 9 });
  });
});
