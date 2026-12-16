import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { zonedTimeToEpoch } from '../../web/js/views/mail/compose-schedule.js';
import {
  DEFAULT_NUDGE,
  END_CHOICES,
  START_CHOICES,
  describeNudge,
  minuteLabel,
  nextWorkingMorning,
  normalizeNudge,
  quietReason,
  suggestSendLater,
} from '../../web/js/views/mail/send-nudge.js';

const NY = 'America/New_York';
const iso = (epoch) => new Date(epoch).toISOString();
/** Epoch of a wall-clock time "YYYY-MM-DD HH:MM" in a zone. */
const wall = (text, zone = NY) => {
  const [date, time] = text.split(' ');
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  return zonedTimeToEpoch({ year, month, day, hour, minute }, zone);
};
const defaults = normalizeNudge(undefined);
const weekdaysOnly = { ...defaults, weekends: false };
const time = (zone) => (date) => new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: 'numeric', minute: '2-digit' }).format(date);

// 2030-01-02 is a Wednesday, 2030-01-04 a Friday, 2030-01-05 a Saturday, 2030-01-06 a Sunday.

describe('normalizeNudge', () => {
  it('falls back to the defaults for anything missing or wrong', () => {
    assert.deepEqual(normalizeNudge(undefined), DEFAULT_NUDGE);
    assert.deepEqual(normalizeNudge(null), DEFAULT_NUDGE);
    assert.deepEqual(normalizeNudge('yes'), DEFAULT_NUDGE);
    assert.deepEqual(normalizeNudge([1, 2]), DEFAULT_NUDGE);
    assert.deepEqual(normalizeNudge({ enabled: 'no', quietStart: '21:00', quietEnd: 7.5, weekends: 1 }), DEFAULT_NUDGE);
  });

  it('defaults to quiet hours 21:00 to 07:00 and quiet weekends', () => {
    assert.deepEqual(DEFAULT_NUDGE, { enabled: true, quietStart: 1260, quietEnd: 420, weekends: true });
  });

  it('keeps valid values and replaces each invalid one on its own', () => {
    assert.deepEqual(normalizeNudge({ enabled: false, quietStart: 22 * 60 + 30, quietEnd: 9 * 60, weekends: false }), { enabled: false, quietStart: 1350, quietEnd: 540, weekends: false });
    assert.deepEqual(normalizeNudge({ quietStart: 10 * 60, quietEnd: 9 * 60 }), { ...DEFAULT_NUDGE, quietEnd: 540 });
    assert.deepEqual(normalizeNudge({ quietStart: 1300, quietEnd: 700 }), DEFAULT_NUDGE);
  });

  it('accepts exactly the times the settings card offers', () => {
    for (const minutes of START_CHOICES) assert.equal(normalizeNudge({ quietStart: minutes }).quietStart, minutes);
    for (const minutes of END_CHOICES) assert.equal(normalizeNudge({ quietEnd: minutes }).quietEnd, minutes);
    assert.equal(START_CHOICES.at(-1), 23 * 60 + 30);
    assert.equal(END_CHOICES.at(-1), 11 * 60 + 30);
    assert.ok(START_CHOICES.every((start) => END_CHOICES.every((end) => start > end)));
  });
});

describe('minuteLabel', () => {
  it('formats minutes after midnight as a clock time', () => {
    assert.equal(minuteLabel(21 * 60), '9:00 PM');
    assert.equal(minuteLabel(7 * 60 + 30), '7:30 AM');
    assert.equal(minuteLabel(0), '12:00 AM');
    assert.equal(minuteLabel(20 * 60, 'de'), '20:00');
  });
});

describe('quietReason', () => {
  it('is quiet from 21:00 up to 07:00 on a weekday and not otherwise', () => {
    assert.equal(quietReason(wall('2030-01-02 20:59'), NY, defaults), null);
    assert.equal(quietReason(wall('2030-01-02 21:00'), NY, defaults), 'late');
    assert.equal(quietReason(wall('2030-01-02 23:59'), NY, defaults), 'late');
    assert.equal(quietReason(wall('2030-01-02 00:00'), NY, defaults), 'early');
    assert.equal(quietReason(wall('2030-01-02 06:59'), NY, defaults), 'early');
    assert.equal(quietReason(wall('2030-01-02 07:00'), NY, defaults), null);
    assert.equal(quietReason(wall('2030-01-02 12:00'), NY, defaults), null);
  });

  it('treats the whole of Saturday and Sunday as quiet when weekends are on', () => {
    assert.equal(quietReason(wall('2030-01-05 12:00'), NY, defaults), 'weekend');
    assert.equal(quietReason(wall('2030-01-05 23:00'), NY, defaults), 'weekend');
    assert.equal(quietReason(wall('2030-01-06 00:00'), NY, defaults), 'weekend');
    assert.equal(quietReason(wall('2030-01-06 18:00'), NY, defaults), 'weekend');
    assert.equal(quietReason(wall('2030-01-07 10:00'), NY, defaults), null);
  });

  it('keeps only the hours on weekends when weekends are off', () => {
    assert.equal(quietReason(wall('2030-01-05 12:00'), NY, weekdaysOnly), null);
    assert.equal(quietReason(wall('2030-01-05 22:00'), NY, weekdaysOnly), 'late');
    assert.equal(quietReason(wall('2030-01-06 05:00'), NY, weekdaysOnly), 'early');
  });

  it('reads the clock in the given zone, not in UTC', () => {
    const instant = Date.parse('2030-01-02T14:00:00Z'); // Wednesday 09:00 in New York, 19:30 in Kolkata, 23:00 in Tokyo
    assert.equal(quietReason(instant, NY, defaults), null);
    assert.equal(quietReason(instant, 'Asia/Kolkata', defaults), null);
    assert.equal(quietReason(instant, 'Asia/Tokyo', defaults), 'late');
    assert.equal(quietReason(Date.parse('2030-01-04T23:00:00Z'), 'Asia/Tokyo', defaults), 'weekend'); // Saturday 08:00 in Tokyo
  });

  it('uses custom quiet hours', () => {
    const custom = normalizeNudge({ quietStart: 18 * 60, quietEnd: 9 * 60 });
    assert.equal(quietReason(wall('2030-01-02 17:59'), NY, custom), null);
    assert.equal(quietReason(wall('2030-01-02 18:00'), NY, custom), 'late');
    assert.equal(quietReason(wall('2030-01-02 08:59'), NY, custom), 'early');
    assert.equal(quietReason(wall('2030-01-02 09:00'), NY, custom), null);
  });
});

describe('nextWorkingMorning', () => {
  it('is tomorrow at 08:00 late in the evening', () => {
    assert.equal(iso(nextWorkingMorning(wall('2030-01-02 22:30'), NY, defaults)), '2030-01-03T13:00:00.000Z');
  });

  it('is today at 08:00 early in the morning on a weekday', () => {
    assert.equal(iso(nextWorkingMorning(wall('2030-01-02 03:15'), NY, defaults)), '2030-01-02T13:00:00.000Z');
    assert.equal(iso(nextWorkingMorning(wall('2030-01-02 00:00'), NY, defaults)), '2030-01-02T13:00:00.000Z');
  });

  it('is Monday at 08:00 from Friday night and during the weekend', () => {
    const monday = '2030-01-07T13:00:00.000Z';
    assert.equal(iso(nextWorkingMorning(wall('2030-01-04 23:00'), NY, defaults)), monday);
    assert.equal(iso(nextWorkingMorning(wall('2030-01-05 03:00'), NY, defaults)), monday);
    assert.equal(iso(nextWorkingMorning(wall('2030-01-05 14:00'), NY, defaults)), monday);
    assert.equal(iso(nextWorkingMorning(wall('2030-01-06 23:59'), NY, defaults)), monday);
    assert.equal(iso(nextWorkingMorning(wall('2030-01-06 05:00'), NY, defaults)), monday);
  });

  it('is the next morning, weekend or not, when weekends are off', () => {
    assert.equal(iso(nextWorkingMorning(wall('2030-01-04 23:00'), NY, weekdaysOnly)), '2030-01-05T13:00:00.000Z');
    assert.equal(iso(nextWorkingMorning(wall('2030-01-05 23:00'), NY, weekdaysOnly)), '2030-01-06T13:00:00.000Z');
  });

  it('never goes earlier than the end of quiet hours', () => {
    const late = normalizeNudge({ quietEnd: 10 * 60 + 30 });
    assert.equal(iso(nextWorkingMorning(wall('2030-01-02 22:00'), NY, late)), '2030-01-03T15:30:00.000Z');
    assert.equal(iso(nextWorkingMorning(wall('2030-01-02 05:00'), NY, late)), '2030-01-02T15:30:00.000Z');
    const early = normalizeNudge({ quietEnd: 5 * 60 });
    assert.equal(iso(nextWorkingMorning(wall('2030-01-02 22:00'), NY, early)), '2030-01-03T13:00:00.000Z');
  });

  it('keeps 08:00 local across the spring change (EST to EDT, Sunday 2030-03-10)', () => {
    // Friday night before the change: Monday 08:00 is already summer time.
    assert.equal(iso(nextWorkingMorning(wall('2030-03-08 23:00'), NY, defaults)), '2030-03-11T12:00:00.000Z');
    // With weekends off: Saturday night, then Sunday 08:00 EDT, one UTC hour earlier than the day before.
    assert.equal(iso(nextWorkingMorning(wall('2030-03-09 22:00'), NY, weekdaysOnly)), '2030-03-10T12:00:00.000Z');
    // Sunday 01:30 EST, half an hour before the clocks skip 02:00, is early: the same morning at 08:00 EDT.
    assert.equal(iso(nextWorkingMorning(wall('2030-03-10 01:30'), NY, weekdaysOnly)), '2030-03-10T12:00:00.000Z');
    assert.equal(iso(nextWorkingMorning(wall('2030-03-09 23:00'), NY, weekdaysOnly)), '2030-03-10T12:00:00.000Z');
  });

  it('keeps 08:00 local across the autumn change (EDT to EST, Sunday 2030-11-03)', () => {
    assert.equal(iso(nextWorkingMorning(wall('2030-11-01 23:00'), NY, defaults)), '2030-11-04T13:00:00.000Z');
    assert.equal(iso(nextWorkingMorning(wall('2030-11-02 22:00'), NY, weekdaysOnly)), '2030-11-03T13:00:00.000Z');
    // 01:30 happens twice that night; the first one (EDT, 05:30 UTC) and the second (EST, 06:30 UTC) both lead to 08:00 EST.
    assert.equal(iso(nextWorkingMorning(Date.parse('2030-11-03T05:30:00Z'), NY, weekdaysOnly)), '2030-11-03T13:00:00.000Z');
    assert.equal(iso(nextWorkingMorning(Date.parse('2030-11-03T06:30:00Z'), NY, weekdaysOnly)), '2030-11-03T13:00:00.000Z');
  });

  it('is correct in the southern hemisphere, where the clocks change at other dates', () => {
    const sydney = 'Australia/Sydney'; // AEDT (UTC+11) until Sunday 2030-04-07 03:00, then AEST (UTC+10)
    assert.equal(iso(nextWorkingMorning(wall('2030-04-05 23:00', sydney), sydney, weekdaysOnly)), '2030-04-05T21:00:00.000Z'); // Saturday 08:00 AEDT
    assert.equal(iso(nextWorkingMorning(wall('2030-04-06 23:00', sydney), sydney, weekdaysOnly)), '2030-04-06T22:00:00.000Z'); // Sunday 08:00 AEST
    assert.equal(iso(nextWorkingMorning(wall('2030-04-05 23:00', sydney), sydney, defaults)), '2030-04-07T22:00:00.000Z'); // Monday 08:00 AEST
  });

  it('handles zones with half hour offsets and no daylight saving', () => {
    assert.equal(iso(nextWorkingMorning(Date.parse('2030-01-02T17:00:00Z'), 'Asia/Kolkata', defaults)), '2030-01-03T02:30:00.000Z'); // 22:30 to 08:00 next day
  });

  it('always returns a time after now', () => {
    for (let hour = 0; hour < 24 * 14; hour += 1) {
      const now = Date.parse('2030-03-05T00:00:00Z') + hour * 3_600_000;
      for (const config of [defaults, weekdaysOnly]) {
        const at = nextWorkingMorning(now, NY, config);
        assert.ok(at > now, `${iso(now)} -> ${iso(at)}`);
      }
    }
  });
});

describe('suggestSendLater', () => {
  const base = { timeZone: NY, config: undefined, maxHours: 168 };

  it('offers the next morning with the reason', () => {
    assert.deepEqual(suggestSendLater({ ...base, now: wall('2030-01-02 22:00') }), { reason: 'late', at: wall('2030-01-03 08:00') });
    assert.deepEqual(suggestSendLater({ ...base, now: wall('2030-01-02 05:00') }), { reason: 'early', at: wall('2030-01-02 08:00') });
    assert.deepEqual(suggestSendLater({ ...base, now: wall('2030-01-05 11:00') }), { reason: 'weekend', at: wall('2030-01-07 08:00') });
  });

  it('says nothing during working time', () => {
    assert.equal(suggestSendLater({ ...base, now: wall('2030-01-02 07:00') }), null);
    assert.equal(suggestSendLater({ ...base, now: wall('2030-01-02 14:00') }), null);
    assert.equal(suggestSendLater({ ...base, now: wall('2030-01-02 20:59') }), null);
  });

  it('says nothing when it is turned off, whatever the time', () => {
    assert.equal(suggestSendLater({ ...base, config: { enabled: false }, now: wall('2030-01-02 23:00') }), null);
    assert.equal(suggestSendLater({ ...base, config: { enabled: false }, now: wall('2030-01-05 12:00') }), null);
  });

  it('honours the stored settings, with bad values replaced by defaults', () => {
    const config = { weekends: false, quietStart: 22 * 60, quietEnd: 6 * 60 };
    assert.equal(suggestSendLater({ ...base, config, now: wall('2030-01-05 12:00') }), null);
    assert.equal(suggestSendLater({ ...base, config, now: wall('2030-01-02 21:30') }), null);
    assert.deepEqual(suggestSendLater({ ...base, config, now: wall('2030-01-02 22:00') }), { reason: 'late', at: wall('2030-01-03 08:00') });
    assert.deepEqual(suggestSendLater({ ...base, config: { quietStart: 'late' }, now: wall('2030-01-02 21:00') }), { reason: 'late', at: wall('2030-01-03 08:00') });
  });

  it('offers nothing when the time is beyond what scheduled send allows', () => {
    const fridayNight = wall('2030-01-04 23:00'); // Monday 08:00 is 57 hours away
    assert.equal(suggestSendLater({ ...base, now: fridayNight, maxHours: 48 }), null);
    assert.deepEqual(suggestSendLater({ ...base, now: fridayNight, maxHours: 72 }), { reason: 'late', at: wall('2030-01-07 08:00') });
  });

  it('prefers the weekend reason over the hour', () => {
    assert.equal(suggestSendLater({ ...base, now: wall('2030-01-05 23:00') }).reason, 'weekend');
    assert.equal(suggestSendLater({ ...base, config: { weekends: false }, now: wall('2030-01-05 23:00') }).reason, 'late');
  });
});

describe('describeNudge', () => {
  const context = (now, zone = NY) => ({ now, timeZone: zone, language: 'en', time: time(zone) });

  it('words the late-night prompt', () => {
    const now = wall('2030-01-02 22:00');
    assert.deepEqual(describeNudge({ reason: 'late', at: wall('2030-01-03 08:00') }, context(now)), { message: 'It is late. Send tomorrow at 8:00 AM instead?', actionLabel: 'Schedule for 8:00 AM' });
  });

  it('says today for an early morning and tomorrow after midnight is not mistaken for the same day', () => {
    const early = wall('2030-01-02 05:00');
    assert.equal(describeNudge({ reason: 'early', at: wall('2030-01-02 08:00') }, context(early)).message, 'It is early. Send today at 8:00 AM instead?');
    const justBeforeMidnight = wall('2030-01-02 23:59');
    assert.equal(describeNudge({ reason: 'late', at: wall('2030-01-03 08:00') }, context(justBeforeMidnight)).message, 'It is late. Send tomorrow at 8:00 AM instead?');
  });

  it('names the weekday when the morning is further away', () => {
    const saturday = wall('2030-01-05 11:00');
    assert.equal(describeNudge({ reason: 'weekend', at: wall('2030-01-07 08:00') }, context(saturday)).message, 'It is the weekend. Send on Monday at 8:00 AM instead?');
    const fridayNight = wall('2030-01-04 22:00');
    assert.equal(describeNudge({ reason: 'late', at: wall('2030-01-07 08:00') }, context(fridayNight)).message, 'It is late. Send on Monday at 8:00 AM instead?');
  });

  it('counts calendar days across a daylight saving change', () => {
    const saturdayNight = wall('2030-03-09 23:30');
    assert.equal(describeNudge({ reason: 'late', at: wall('2030-03-10 08:00') }, context(saturdayNight)).message, 'It is late. Send tomorrow at 8:00 AM instead?');
  });

  it('shows the time in the user format and zone', () => {
    const tokyo = 'Asia/Tokyo';
    const now = wall('2030-01-02 22:00', tokyo);
    const offer = describeNudge({ reason: 'late', at: wall('2030-01-03 09:00', tokyo) }, { now, timeZone: tokyo, language: 'en', time: (date) => `${date.toISOString().slice(11, 16)} UTC` });
    assert.equal(offer.actionLabel, 'Schedule for 00:00 UTC');
  });

  it('plugs into the suggestion end to end', () => {
    const now = wall('2030-01-04 23:15');
    const suggestion = suggestSendLater({ now, timeZone: NY, config: undefined, maxHours: 168 });
    assert.equal(describeNudge(suggestion, context(now)).message, 'It is late. Send on Monday at 8:00 AM instead?');
  });
});
