import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatDate, formatDateRange, formatDateTime, formatMoney, formatWallMinutes, isTimeZone, parseCardDate, relativeHint, userLocale, userTimeZone } from '../../web/js/views/mail/cards/format.js';
import { isTrustedHost, openAction, safeUrl } from '../../web/js/views/mail/cards/links.js';
import { describeRecurrence } from '../../web/js/views/mail/cards/recurrence.js';

const NOW = new Date('2026-11-18T12:00:00Z');
const BERLIN = { locale: 'en-US', timeZone: 'Europe/Berlin', now: NOW };

describe('card dates', () => {
  it('reads the four shapes and nothing else', () => {
    assert.equal(parseCardDate('2026-11-20').kind, 'day');
    assert.equal(parseCardDate('2026-11-20T15:00:00').kind, 'floating');
    assert.equal(parseCardDate('2026-11-20T15:00').kind, 'floating');
    assert.equal(parseCardDate('2026-11-20T14:00:00Z').kind, 'instant');
    assert.equal(parseCardDate('2026-11-20T15:00:00+01:00').kind, 'instant');
    for (const bad of ['', 'tomorrow', '2026-13-01', '2026-02-30', '2026-11-20T25:00:00', '2026-11-20T10:61:00', '20261120', null, undefined, 5, {}, '2026-11-20T15:00:00+1']) {
      assert.equal(parseCardDate(bad), null, String(bad));
    }
  });

  it('knows real time zones', () => {
    assert.ok(isTimeZone('Europe/Berlin'));
    assert.ok(isTimeZone('UTC'));
    for (const bad of ['', 'Nowhere/Land', null, undefined, 5, 'CET-1']) assert.equal(isTimeZone(bad), false, String(bad));
    // preferences are not loaded here, so the browser's zone is used, and it is a real one
    assert.ok(isTimeZone(userTimeZone()));
    assert.match(userLocale(), /^[a-z]{2,3}/i);
  });
});

describe('formatDateRange', () => {
  it('shows an instant in the reader\'s zone, with the zone named', () => {
    const text = formatDateRange({ start: '2026-11-20T15:00:00+01:00', end: '2026-11-20T16:00:00+01:00' }, BERLIN);
    assert.match(text, /^Fri, Nov 20, 3:00 PM to 4:00 PM \(\S+\)$/);
    assert.equal(formatDateRange({ start: '2026-11-20T15:00:00+01:00', end: '2026-11-20T16:00:00+01:00' }, { ...BERLIN, locale: 'en-GB' }).endsWith('(CET)'), true);
    const newYork = formatDateRange({ start: '2026-11-20T15:00:00+01:00', end: '2026-11-20T16:00:00+01:00' }, { ...BERLIN, timeZone: 'America/New_York' });
    assert.match(newYork, /^Fri, Nov 20, 9:00 AM to 10:00 AM \(EST\)$/);
  });

  it('converts Z dates and moves the day when the zone does', () => {
    assert.match(formatDateRange({ start: '2026-11-20T23:30:00Z', end: '2026-11-21T00:30:00Z' }, BERLIN), /^Sat, Nov 21, 12:30 AM to 1:30 AM/);
    assert.match(formatDateRange({ start: '2026-11-20T23:30:00Z' }, { ...BERLIN, timeZone: 'Asia/Tokyo' }), /^Sat, Nov 21, 8:30 AM/);
  });

  it('follows the clock change on the day it happens', () => {
    // Europe/Berlin moves from +01:00 to +02:00 at 01:00 UTC on 2026-03-29
    const before = formatDateRange({ start: '2026-03-29T00:30:00Z' }, BERLIN);
    const after = formatDateRange({ start: '2026-03-29T01:30:00Z' }, BERLIN);
    assert.match(before, /^Sun, Mar 29, 1:30 AM/);
    assert.match(after, /^Sun, Mar 29, 3:30 AM/);
    // an event across the change: 00:30Z to 02:30Z is one real hour apart and two on the wall clock
    assert.match(formatDateRange({ start: '2026-03-29T00:30:00Z', end: '2026-03-29T02:30:00Z' }, BERLIN), /^Sun, Mar 29, 1:30 AM to 4:30 AM/);
  });

  it('leaves a floating time as written, whatever the zone', () => {
    const text = formatDateRange({ start: '2026-11-20T15:00:00', end: '2026-11-20T16:00:00' }, { ...BERLIN, timeZone: 'Asia/Tokyo' });
    assert.equal(text, 'Fri, Nov 20, 3:00 PM to 4:00 PM');
  });

  it('writes whole days as days', () => {
    assert.equal(formatDateRange({ start: '2026-11-20', allDay: true }, BERLIN), 'Fri, Nov 20');
    assert.equal(formatDateRange({ start: '2026-11-20', end: '2026-11-20', allDay: true }, BERLIN), 'Fri, Nov 20');
    assert.equal(formatDateRange({ start: '2026-11-20', end: '2026-11-22', allDay: true }, BERLIN), 'Nov 20 to 22');
    assert.equal(formatDateRange({ start: '2026-11-29', end: '2026-12-02', allDay: true }, BERLIN), 'Nov 29 to Dec 2');
    assert.equal(formatDateRange({ start: '2026-12-30', end: '2027-01-02', allDay: true }, BERLIN), 'Dec 30, 2026 to Jan 2, 2027');
    // a whole day is the same day in every zone
    assert.equal(formatDateRange({ start: '2026-11-20', allDay: true }, { ...BERLIN, timeZone: 'Pacific/Auckland' }), 'Fri, Nov 20');
  });

  it('spells out a second day, and the year when it is not this one', () => {
    assert.match(formatDateRange({ start: '2026-11-20T15:00:00', end: '2026-11-21T10:00:00' }, BERLIN), /^Fri, Nov 20, 3:00 PM to Sat, Nov 21, 10:00 AM$/);
    assert.equal(formatDateRange({ start: '2027-01-05T09:00:00', end: '2027-01-05T10:00:00' }, BERLIN), 'Tue, Jan 5, 2027, 9:00 AM to 10:00 AM');
  });

  it('shows only the start when there is no real end, and nothing for a bad date', () => {
    assert.equal(formatDateRange({ start: '2026-11-20T15:00:00', end: '2026-11-20T15:00:00' }, BERLIN), 'Fri, Nov 20, 3:00 PM');
    assert.equal(formatDateRange({ start: '2026-11-20T15:00:00', end: 'garbage' }, BERLIN), 'Fri, Nov 20, 3:00 PM');
    assert.equal(formatDateRange({ start: 'nope' }, BERLIN), '');
    assert.equal(formatDateRange({}, BERLIN), '');
  });
});

describe('relativeHint', () => {
  const hint = (date, options = {}) => relativeHint(date, NOW, { locale: 'en-US', timeZone: 'Europe/Berlin', ...options });

  it('counts calendar days in the reader\'s zone', () => {
    assert.equal(hint('2026-11-18T09:00:00Z'), 'Today');
    assert.equal(hint('2026-11-19T15:00:00+01:00'), 'Tomorrow');
    assert.equal(hint('2026-11-21T15:00:00'), 'In 3 days');
    assert.equal(hint('2026-11-17'), 'Yesterday');
    assert.equal(hint('2026-11-15T10:00:00Z'), '3 days ago');
  });

  it('uses the reader\'s midnight, not UTC\'s', () => {
    const lateEvening = new Date('2026-11-18T23:30:00Z'); // already the 19th in Berlin
    assert.equal(relativeHint('2026-11-19T10:00:00Z', lateEvening, { locale: 'en-US', timeZone: 'Europe/Berlin' }), 'Today');
    assert.equal(relativeHint('2026-11-19T10:00:00Z', lateEvening, { locale: 'en-US', timeZone: 'America/New_York' }), 'Tomorrow');
  });

  it('keeps quiet about dates far away or invalid', () => {
    assert.equal(hint('2026-12-20'), null);
    assert.equal(hint('2026-10-01'), null);
    assert.equal(hint('later'), null);
    assert.equal(hint('2026-12-02'), 'In 14 days');
    assert.equal(hint('2026-12-03'), null);
  });
});

describe('money and plain dates', () => {
  it('formats with Intl', () => {
    assert.equal(formatMoney('24.99', 'USD', 'en-US'), '$24.99');
    assert.equal(formatMoney(24.99, 'usd', 'en-US'), '$24.99');
    assert.equal(formatMoney('1234.5', 'EUR', 'de-DE'), '1.234,50 €');
    assert.equal(formatMoney(1500, 'JPY', 'en-US'), '¥1,500');
  });

  it('never throws on a currency or amount it cannot use', () => {
    assert.equal(formatMoney('24.99', 'ZZZZ', 'en-US'), '24.99 ZZZZ');
    assert.equal(formatMoney('24.99', 'US', 'en-US'), '24.99 US');
    assert.equal(formatMoney('24.99', '', 'en-US'), '24.99');
    assert.equal(formatMoney('24.99', null, 'en-US'), '24.99');
    assert.equal(formatMoney('24.99', '<b>', 'en-US'), '24.99 <B>');
    assert.equal(formatMoney('abc', 'USD', 'en-US'), '');
    assert.equal(formatMoney(undefined, 'USD', 'en-US'), '');
    assert.equal(formatMoney(Number.NaN, 'USD', 'en-US'), '');
    assert.equal(formatMoney('24.99', 'USD', 'not a locale'), '24.99 USD');
  });

  it('formats dates and times', () => {
    const options = { locale: 'en-US', timeZone: 'Europe/Berlin' };
    assert.equal(formatDate('2026-11-14', options), 'Nov 14, 2026');
    assert.equal(formatDate('2026-11-14T23:30:00Z', options), 'Nov 15, 2026');
    assert.equal(formatDateTime('2026-11-14T14:00:00Z', options), 'Nov 14, 2026, 3:00 PM');
    assert.equal(formatDateTime('2026-11-14', options), 'Nov 14, 2026');
    assert.equal(formatDate('not a date', options), '');
    assert.equal(formatDateTime('', options), '');
    assert.equal(formatWallMinutes(Date.UTC(2026, 10, 20, 15, 5) / 60_000, { locale: 'en-US' }), '3:05 PM');
  });
});

describe('describeRecurrence', () => {
  const words = (rule, options = {}) => describeRecurrence(rule, { locale: 'en-US', ...options });

  it('says common rules in plain words', () => {
    assert.equal(words({ freq: 'DAILY', interval: 1 }), 'Every day');
    assert.equal(words({ freq: 'DAILY', interval: 3 }), 'Every 3 days');
    assert.equal(words({ freq: 'WEEKLY', interval: 2, byDay: ['MO', 'WE'] }), 'Every 2 weeks on Monday and Wednesday');
    assert.equal(words({ freq: 'WEEKLY', interval: 1, byDay: ['FR', 'MO', 'WE'] }), 'Every week on Monday, Wednesday, and Friday');
    assert.equal(words({ freq: 'WEEKLY', interval: 1, byDay: ['MO', 'TU', 'WE', 'TH', 'FR'] }), 'Weekdays');
    assert.equal(words({ freq: 'DAILY', interval: 1, byDay: ['MO', 'TU', 'WE', 'TH', 'FR'] }), 'Weekdays');
    assert.equal(words({ freq: 'WEEKLY', interval: 1, byDay: ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] }), 'Every day');
    assert.equal(words({ freq: 'MONTHLY', interval: 1, byMonthDay: [15] }), 'Every month on day 15');
    assert.equal(words({ freq: 'MONTHLY', interval: 1, byDay: ['1MO'] }), 'Every month on the first Monday');
    assert.equal(words({ freq: 'MONTHLY', interval: 2, byDay: ['-1FR'] }), 'Every 2 months on the last Friday');
    assert.equal(words({ freq: 'YEARLY', interval: 1 }), 'Every year');
    assert.equal(words({ freq: 'YEARLY', interval: 1, byMonth: [3], byMonthDay: [4] }), 'Every year on March 4');
  });

  it('takes the day from the first occurrence when the rule leaves it out', () => {
    assert.equal(words({ freq: 'WEEKLY', interval: 1 }, { startDate: '2026-11-20T15:00:00+01:00' }), 'Every week on Friday');
    assert.equal(words({ freq: 'MONTHLY', interval: 1 }, { startDate: '2026-11-20' }), 'Every month on day 20');
    assert.equal(words({ freq: 'YEARLY', interval: 1 }, { startDate: '2026-03-04' }), 'Every year on March 4');
    assert.equal(words({ freq: 'WEEKLY', interval: 1 }), 'Every week');
  });

  it('adds how it ends', () => {
    assert.equal(words({ freq: 'DAILY', interval: 1, until: '2026-12-31' }), 'Every day, until Dec 31, 2026');
    assert.equal(words({ freq: 'WEEKLY', interval: 1, byDay: ['MO'], count: 5 }), 'Every week on Monday, 5 times');
    assert.equal(words({ freq: 'DAILY', interval: 1, count: 1 }), 'Every day, once');
    assert.equal(words({ freq: 'DAILY', interval: 1, until: 'someday' }), 'Every day');
  });

  it('names weekdays in the reader\'s language', () => {
    assert.equal(words({ freq: 'WEEKLY', interval: 1, byDay: ['MO'] }, { locale: 'de-DE' }), 'Every week on Montag');
  });

  it('falls back to "Repeats" for rules it cannot word, and never throws', () => {
    assert.equal(words({ freq: 'WEEKLY', interval: 1, byDay: ['1MO'] }), 'Repeats weekly');
    assert.equal(words({ freq: 'DAILY', interval: 1, byDay: ['MO', 'WE'] }), 'Repeats daily');
    assert.equal(words({ freq: 'MONTHLY', interval: 1, byMonth: [2], byMonthDay: [1] }), 'Repeats monthly');
    assert.equal(words({ freq: 'YEARLY', byDay: ['MO'] }), 'Repeats yearly');
    assert.equal(words({ freq: 'HOURLY', interval: 4 }), 'Repeats hourly');
    assert.equal(words({ freq: 'SOMETIMES' }), 'Repeats');
    assert.equal(words({ freq: 'WEEKLY', interval: 1, byDay: ['MO'], count: 3, complex: true }), 'Repeats weekly');
    assert.equal(words({ freq: 'WEEKLY', byDay: ['XX'] }), 'Repeats weekly');
    assert.equal(words({}), 'Repeats');
    assert.equal(words(null), 'Repeats');
    assert.equal(words('weekly'), 'Repeats');
    assert.equal(words({ freq: 'WEEKLY', interval: -2, byDay: 7, byMonthDay: 'x', byMonth: {} }), 'Every week');
    assert.equal(describeRecurrence({ freq: 'WEEKLY', interval: 1, byDay: ['MO'] }, { locale: 'not-a-locale-at-all-x' }), 'Repeats');
  });
});

describe('safeUrl', () => {
  it('passes plain http and https addresses, normalised', () => {
    assert.equal(safeUrl('https://example.com/orders/1?a=b#c'), 'https://example.com/orders/1?a=b#c');
    assert.equal(safeUrl('http://example.com'), 'http://example.com/');
    assert.equal(safeUrl('HTTPS://EXAMPLE.COM/Path'), 'https://example.com/Path');
    assert.equal(safeUrl('https://example.com:8443/x'), 'https://example.com:8443/x');
  });

  it('refuses everything else', () => {
    const refused = [
      'javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'mailto:a@example.com', 'tel:+123', 'file:///etc/passwd',
      'ftp://example.com', 'blob:https://example.com/x', 'https://user:pw@example.com/', 'https://user@example.com/', '//example.com/x', '/relative/path',
      'example.com', 'https://', 'https://exa mple.com', 'https://example.com/\nx', 'https://example.com/\u0000', 'https://example.com/\u007f',
      `https://example.com/${'a'.repeat(3000)}`, '', null, undefined, 42, {}, [], ['https://example.com'],
    ];
    for (const value of refused) assert.equal(safeUrl(value), null, JSON.stringify(value)?.slice(0, 60));
  });
});

describe('isTrustedHost', () => {
  it('trusts meeting services and their subdomains, not look-alikes', () => {
    for (const host of ['meet.google.com', 'zoom.us', 'us02web.zoom.us', 'teams.microsoft.com', 'teams.live.com', 'acme.webex.com', 'MEET.GOOGLE.COM']) assert.equal(isTrustedHost(host, undefined), true, host);
    for (const host of ['evilzoom.us', 'zoom.us.evil.example', 'google.com', 'microsoft.com', 'notmeet.google.com.evil.test', '', undefined, null]) assert.equal(isTrustedHost(host, undefined), false, String(host));
  });

  it('trusts the sender\'s own domain and its subdomains', () => {
    const sender = { domain: 'shop.example' };
    assert.equal(isTrustedHost('shop.example', sender), true);
    assert.equal(isTrustedHost('orders.shop.example', sender), true);
    assert.equal(isTrustedHost('evilshop.example', sender), false);
    assert.equal(isTrustedHost('shop.example.evil.test', sender), false);
    assert.equal(isTrustedHost('shop.example', { domain: '' }), false);
  });
});

describe('openAction', () => {
  const run = async (action, options = {}) => {
    const log = { confirm: [], open: [] };
    const result = await openAction(action, {
      confirm: async (dialog) => {
        log.confirm.push(dialog);
        return options.answer ?? true;
      },
      open: (...args) => log.open.push(args),
      sender: options.sender,
    });
    return { result, log };
  };

  it('asks first, naming the host, for an address that is neither the sender\'s nor a meeting service', async () => {
    const { result, log } = await run({ url: 'https://tracker.example.net/click?id=1', sameDomain: false });
    assert.equal(result, true);
    assert.equal(log.confirm.length, 1);
    assert.equal(log.confirm[0].title, 'Open this link?');
    assert.equal(log.confirm[0].message, 'This opens tracker.example.net in a new tab. The sender and that site may see your visit.');
    assert.equal(log.confirm[0].confirmLabel, 'Open');
    assert.deepEqual(log.open, [['https://tracker.example.net/click?id=1', '_blank', 'noopener,noreferrer']]);
  });

  it('opens nothing when the question is declined', async () => {
    const { result, log } = await run({ url: 'https://tracker.example.net/', sameDomain: false }, { answer: false });
    assert.equal(result, false);
    assert.equal(log.open.length, 0);
  });

  it('opens at once for the sender\'s own site and for meeting services', async () => {
    for (const action of [{ url: 'https://shop.example/orders/1', sameDomain: true }, { url: 'https://meet.google.com/abc-defg-hij', sameDomain: false }, { url: 'https://us02web.zoom.us/j/1', sameDomain: false }]) {
      const { result, log } = await run(action);
      assert.equal(result, true, action.url);
      assert.equal(log.confirm.length, 0, action.url);
      assert.equal(log.open.length, 1, action.url);
    }
    const own = await run({ url: 'https://www.shop.example/x', sameDomain: false }, { sender: { domain: 'shop.example' } });
    assert.equal(own.log.confirm.length, 0);
    assert.equal(own.log.open.length, 1);
  });

  it('shows the host it computed, not the one the server named, and refuses unsafe addresses without asking', async () => {
    const lying = await run({ url: 'https://evil.example/x', host: 'shop.example', sameDomain: false });
    assert.match(lying.log.confirm[0].message, /evil\.example/);
    for (const url of ['javascript:alert(1)', 'data:text/html,x', 'https://user:pw@example.com/', null]) {
      const refused = await run({ url, sameDomain: true });
      assert.equal(refused.result, false, String(url));
      assert.equal(refused.log.open.length, 0, String(url));
      assert.equal(refused.log.confirm.length, 0, String(url));
    }
  });
});
