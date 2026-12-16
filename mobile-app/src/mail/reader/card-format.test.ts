import {
  describeRecurrence,
  formatDate,
  formatDateRange,
  formatDateTime,
  formatMoney,
  isTimeZone,
  joinWords,
  parseCardDate,
  readerTimeZone,
  relativeHint,
  type FormatContext,
} from './card-format';

const CONTEXT: FormatContext = { locale: 'en-US', timeZone: 'UTC', now: new Date('2026-11-15T10:00:00Z') };
const IN_BERLIN: FormatContext = { ...CONTEXT, timeZone: 'Europe/Berlin' };

describe('parseCardDate', () => {
  it('tells the three shapes apart', () => {
    expect(parseCardDate('2026-11-20')).toMatchObject({ kind: 'day', year: 2026, month: 11, day: 20 });
    expect(parseCardDate('2026-11-20T15:00:00')).toMatchObject({ kind: 'floating', hour: 15 });
    expect(parseCardDate('2026-11-20T15:00:00+01:00')).toMatchObject({
      kind: 'instant',
      ms: Date.parse('2026-11-20T14:00:00Z'),
    });
    expect(parseCardDate('2026-11-20T15:00Z')).toMatchObject({
      kind: 'instant',
      ms: Date.parse('2026-11-20T15:00:00Z'),
    });
  });

  it('refuses dates that do not exist', () => {
    for (const text of ['2026-02-30', '2026-13-01', '2026-11-20T25:00:00', 'tomorrow', '', null, 5])
      expect(parseCardDate(text)).toBeNull();
  });
});

describe('formatDateRange', () => {
  it('shows an instant in the reader zone and names the zone', () => {
    expect(formatDateRange({ start: '2026-11-20T14:00:00Z', end: '2026-11-20T15:00:00Z' }, IN_BERLIN)).toMatch(
      /^Fri, Nov 20, 3:00 PM to 4:00 PM \(GMT\+1\)$/,
    );
  });

  it('shows a floating time as written, without a zone', () => {
    expect(formatDateRange({ start: '2026-11-20T15:00:00', end: '2026-11-20T16:30:00' }, IN_BERLIN)).toBe(
      'Fri, Nov 20, 3:00 PM to 4:30 PM',
    );
  });

  it('shows whole days, in one month and across months, and the year only when it is not this one', () => {
    expect(formatDateRange({ start: '2026-11-20', allDay: true }, CONTEXT)).toBe('Fri, Nov 20');
    expect(formatDateRange({ start: '2026-11-20', end: '2026-11-22' }, CONTEXT)).toBe('Nov 20 to 22');
    expect(formatDateRange({ start: '2026-11-30', end: '2026-12-02' }, CONTEXT)).toBe('Nov 30 to Dec 2');
    expect(formatDateRange({ start: '2027-01-05', allDay: true }, CONTEXT)).toBe('Tue, Jan 5, 2027');
  });

  it('is empty without a readable start', () => {
    expect(formatDateRange({ start: 'soon' }, CONTEXT)).toBe('');
    expect(formatDateRange({}, CONTEXT)).toBe('');
  });
});

describe('dates and money', () => {
  it('formats a date and a date with a time', () => {
    expect(formatDate('2026-11-20', CONTEXT)).toBe('Nov 20, 2026');
    expect(formatDateTime('2026-11-20T15:00:00', CONTEXT)).toBe('Nov 20, 2026, 3:00 PM');
    expect(formatDateTime('2026-11-20', CONTEXT)).toBe('Nov 20, 2026');
    expect(formatDate('nope', CONTEXT)).toBe('');
  });

  it('formats money and never throws', () => {
    expect(formatMoney('24.99', 'usd', 'en-US')).toBe('$24.99');
    expect(formatMoney(1200, 'EUR', 'en-US')).toBe('€1,200.00');
    expect(formatMoney(5, 'zz', 'en-US')).toBe('5 ZZ');
    expect(formatMoney(5, '', 'en-US')).toBe('5');
    expect(formatMoney('abc', 'USD', 'en-US')).toBe('');
    expect(formatMoney(undefined, 'USD', 'en-US')).toBe('');
  });
});

describe('relativeHint', () => {
  it('words the distance in calendar days, and only when it is near', () => {
    expect(relativeHint('2026-11-15', CONTEXT)).toBe('Today');
    expect(relativeHint('2026-11-16', CONTEXT)).toBe('Tomorrow');
    expect(relativeHint('2026-11-14', CONTEXT)).toBe('Yesterday');
    expect(relativeHint('2026-11-18', CONTEXT)).toBe('In 3 days');
    expect(relativeHint('2026-11-10', CONTEXT)).toBe('5 days ago');
    expect(relativeHint('2026-12-25', CONTEXT)).toBeNull();
    expect(relativeHint('garbage', CONTEXT)).toBeNull();
  });
});

describe('time zones', () => {
  it('uses the mailbox zone when it is real and the phone zone otherwise', () => {
    expect(isTimeZone('Europe/Berlin')).toBe(true);
    expect(isTimeZone('Mars/Olympus')).toBe(false);
    expect(isTimeZone(undefined)).toBe(false);
    expect(readerTimeZone('Europe/Berlin')).toBe('Europe/Berlin');
    expect(isTimeZone(readerTimeZone('Mars/Olympus'))).toBe(true);
  });
});

describe('describeRecurrence', () => {
  it('words common rules', () => {
    expect(describeRecurrence({ freq: 'DAILY' }, 'en-US')).toBe('Every day');
    expect(describeRecurrence({ freq: 'WEEKLY', byDay: ['MO', 'TU', 'WE', 'TH', 'FR'] }, 'en-US')).toBe('Weekdays');
    expect(describeRecurrence({ freq: 'WEEKLY', interval: 2, byDay: ['WE', 'MO'] }, 'en-US')).toBe(
      'Every 2 weeks on Monday and Wednesday',
    );
    expect(describeRecurrence({ freq: 'WEEKLY' }, 'en-US', '2026-11-20')).toBe('Every week on Friday');
    expect(describeRecurrence({ freq: 'MONTHLY', byDay: ['2TU'] }, 'en-US')).toBe('Every month on the second Tuesday');
    expect(describeRecurrence({ freq: 'MONTHLY', byMonthDay: [1, -1] }, 'en-US')).toBe(
      'Every month on day 1 and the last day',
    );
    expect(describeRecurrence({ freq: 'YEARLY' }, 'en-US', '2026-11-20')).toBe('Every year on November 20');
  });

  it('adds how it ends', () => {
    expect(describeRecurrence({ freq: 'DAILY', count: 5 }, 'en-US')).toBe('Every day, 5 times');
    expect(describeRecurrence({ freq: 'DAILY', count: 1 }, 'en-US')).toBe('Every day, once');
    expect(describeRecurrence({ freq: 'WEEKLY', until: '2026-12-31' }, 'en-US', '2026-11-20')).toBe(
      'Every week on Friday, until Dec 31, 2026',
    );
  });

  it('falls back to a plain word for rules it does not understand', () => {
    expect(describeRecurrence({ freq: 'WEEKLY', complex: true }, 'en-US')).toBe('Repeats weekly');
    expect(describeRecurrence({ freq: 'HOURLY' }, 'en-US')).toBe('Repeats hourly');
    expect(describeRecurrence({}, 'en-US')).toBe('Repeats');
    expect(describeRecurrence(null, 'en-US')).toBe('Repeats');
  });
});

describe('joinWords', () => {
  it('joins with commas and "and"', () => {
    expect(joinWords([])).toBe('');
    expect(joinWords(['a'])).toBe('a');
    expect(joinWords(['a', 'b'])).toBe('a and b');
    expect(joinWords(['a', 'b', 'c'])).toBe('a, b and c');
  });
});
