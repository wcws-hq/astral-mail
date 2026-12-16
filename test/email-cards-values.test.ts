import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cleanCount, cleanImageUrl, cleanMoney, cleanParagraphs, cleanText, cleanUrl, parseIsoDate, previousDay, registrableDomain, sameOwner } from '../server/email-cards/values.ts';

describe('cleanText', () => {
  it('drops control, bidirectional-override and zero-width characters and collapses spaces', () => {
    assert.equal(cleanText('  Acme\u0000\u0007 \u202eStore\u202c\u200b\ufeff   Inc\u2066 '), 'Acme Store Inc');
    assert.equal(cleanText('line one\nline\ttwo'), 'line one line two');
    assert.equal(cleanText('a\u2028b\u2029c'), 'abc');
  });

  it('caps the length at the number of characters asked for, ending with an ellipsis', () => {
    assert.equal(cleanText('abcdef', 4), 'abc\u2026');
    assert.equal(cleanText('abc', 4), 'abc');
    assert.equal(cleanText('\u{1f600}'.repeat(10), 3), '\u{1f600}\u{1f600}\u2026', 'whole code points are kept');
  });

  it('handles a one-megabyte string without reading all of it', () => {
    const started = performance.now();
    const text = cleanText('x'.repeat(1_048_576), 120);
    assert.equal(text?.length, 120);
    assert.ok(performance.now() - started < 200);
  });

  it('gives undefined for anything that is not text or is empty after cleaning', () => {
    for (const value of [undefined, null, {}, [], true, '', '   ', '\u200b\u202e']) assert.equal(cleanText(value), undefined);
    assert.equal(cleanText(42), '42');
  });

  it('never returns markup-looking input as anything but the same characters (the page escapes them)', () => {
    assert.equal(cleanText('<img src=x onerror=alert(1)>'), '<img src=x onerror=alert(1)>');
  });
});

describe('cleanParagraphs', () => {
  it('keeps line breaks, collapses blank runs, and limits lines and characters', () => {
    assert.equal(cleanParagraphs('one\r\n\r\n\r\ntwo\u202e\nthree'), 'one\n\ntwo\nthree');
    assert.equal(cleanParagraphs('a\nb\nc\nd', 100, 2), 'a\nb');
    assert.equal(cleanParagraphs('abcdef', 4), 'abc\u2026');
    assert.equal(cleanParagraphs('\n\n  \n'), undefined);
  });
});

describe('cleanUrl', () => {
  it('accepts absolute http and https addresses and normalizes them', () => {
    assert.equal(cleanUrl('https://shop.example/orders/1?a=b'), 'https://shop.example/orders/1?a=b');
    assert.equal(cleanUrl(' http://shop.example '), 'http://shop.example/');
  });

  it('refuses every other scheme, credentials, whitespace and control tricks', () => {
    const refused = [
      'javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', 'java\nscript:alert(1)', ' \u0001javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'mailto:a@b.example', 'ftp://shop.example/x', 'file:///etc/passwd',
      'vbscript:x', '//evil.example/x', 'https://user:pw@shop.example/', 'https://user@shop.example/', 'https://', 'https://shop.example/a b', 'https://shop.example/\u202e', 'https:\\\\shop.example', '', 'x'.repeat(3000),
    ];
    for (const value of refused) assert.equal(cleanUrl(value), undefined, JSON.stringify(value).slice(0, 60));
    for (const value of [null, undefined, 5, {}, ['https://a.example/']]) assert.equal(cleanUrl(value), undefined);
  });

  it('resolves a relative address only when there is an absolute http(s) base', () => {
    assert.equal(cleanUrl('/orders/1', 'https://shop.example/mail/'), 'https://shop.example/orders/1');
    assert.equal(cleanUrl('/orders/1'), undefined);
    assert.equal(cleanUrl('javascript:alert(1)', 'https://shop.example/'), undefined);
  });
});

describe('cleanImageUrl', () => {
  it('upgrades http to https because the image proxy fetches nothing else', () => {
    assert.equal(cleanImageUrl('http://cdn.example/a.png'), 'https://cdn.example/a.png');
    assert.equal(cleanImageUrl('https://cdn.example/a.png'), 'https://cdn.example/a.png');
    assert.equal(cleanImageUrl('data:image/png;base64,AAAA'), undefined);
    assert.equal(cleanImageUrl('cid:logo'), undefined);
  });
});

describe('registrableDomain and sameOwner', () => {
  it('names the owner of a host', () => {
    assert.equal(registrableDomain('www.shop.example'), 'shop.example');
    assert.equal(registrableDomain('mail.example.co.uk'), 'example.co.uk');
    assert.equal(registrableDomain('shop.example'), 'shop.example');
    assert.equal(registrableDomain('localhost'), 'localhost');
    assert.equal(registrableDomain('SHOP.example.'), 'shop.example');
  });

  it('matches a link to the sender only for the same owner', () => {
    assert.equal(sameOwner('www.northwind.example', 'northwind.example'), true);
    assert.equal(sameOwner('orders.northwind.example', 'mail.northwind.example'), true);
    assert.equal(sameOwner('northwind.example.evil.example', 'northwind.example'), false);
    assert.equal(sameOwner('evilnorthwind.example', 'northwind.example'), false);
    assert.equal(sameOwner('www.northwind.example', ''), false);
  });
});

describe('cleanMoney', () => {
  it('reads plain, thousands-separated and comma-decimal amounts', () => {
    assert.deepEqual(cleanMoney('29.99', 'usd'), { amount: '29.99', currency: 'USD' });
    assert.deepEqual(cleanMoney(29.5, 'EUR'), { amount: '29.5', currency: 'EUR' });
    assert.deepEqual(cleanMoney('1,299.00', 'GBP'), { amount: '1299', currency: 'GBP' });
    assert.deepEqual(cleanMoney('1 249,00', 'NOK'), { amount: '1249', currency: 'NOK' });
    assert.deepEqual(cleanMoney('12,5', 'EUR'), { amount: '12.5', currency: 'EUR' });
    assert.deepEqual(cleanMoney('0', 'EUR'), { amount: '0', currency: 'EUR' });
  });

  it('refuses negative, enormous, non-numeric and malformed amounts and any currency that is not three letters', () => {
    for (const amount of ['-5', '1e9', '1e400', '9999999999', 'NaN', 'Infinity', 'twelve', '12.34.56', '$12', '', Number.NaN, Number.POSITIVE_INFINITY, {}, null]) {
      assert.equal(cleanMoney(amount, 'EUR'), undefined, JSON.stringify(amount));
    }
    for (const currency of ['€', 'EURO', 'eu', '', 'E1R', undefined, 5]) assert.equal(cleanMoney('10', currency), undefined, String(currency));
  });
});

describe('parseIsoDate', () => {
  it('reads dates, floating times, UTC and offsets', () => {
    assert.deepEqual(parseIsoDate('2026-11-13'), { iso: '2026-11-13', allDay: true, floating: false, ms: Date.UTC(2026, 10, 13) });
    assert.equal(parseIsoDate('2026-11-13T10:05:00+01:00')?.iso, '2026-11-13T10:05:00+01:00');
    assert.equal(parseIsoDate('2026-11-13T10:05:00+01:00')?.ms, Date.UTC(2026, 10, 13, 9, 5));
    assert.equal(parseIsoDate('2026-11-13T10:05:00Z')?.iso, '2026-11-13T10:05:00Z');
    assert.equal(parseIsoDate('2026-11-13T10:05')?.iso, '2026-11-13T10:05:00');
    assert.equal(parseIsoDate('2026-11-13T10:05')?.floating, true);
    assert.equal(parseIsoDate('2026-11-13T10:05:00.123-0800')?.iso, '2026-11-13T10:05:00-08:00');
  });

  it('refuses impossible, out of range and badly formed dates', () => {
    for (const value of ['2026-02-30', '2026-13-01', '2026-00-10', '2026-11-13T25:00:00Z', '2026-11-13T10:61:00Z', '1969-01-01', '2101-01-01', '13 Nov 2026', 'tomorrow', '', '2026-11-13T10:05:00+25:00', '2026-11-13T10:05:00+01:99', 5, null, undefined, {}]) {
      assert.equal(parseIsoDate(value), undefined, JSON.stringify(value));
    }
  });
});

describe('small helpers', () => {
  it('previousDay steps one calendar day back across months and years', () => {
    assert.equal(previousDay('2027-03-01'), '2027-02-28');
    assert.equal(previousDay('2027-01-01'), '2026-12-31');
  });

  it('cleanCount accepts whole numbers only', () => {
    assert.equal(cleanCount('2'), 2);
    assert.equal(cleanCount(3), 3);
    for (const value of ['-1', '1.5', 'x', 1.5, -1, 100_000, undefined, null, {}]) assert.equal(cleanCount(value), undefined, JSON.stringify(value));
  });
});
