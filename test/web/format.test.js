import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { avatarColor, formatBytes, initials, languageTag, makeFormatter, relativeAge, strftime } from '../../web/js/core/format.js';

const MOMENT = new Date('2026-11-13T15:42:09Z');

describe('strftime', () => {
  it('formats in the requested time zone, not the machine zone', () => {
    assert.equal(strftime(MOMENT, '%Y-%m-%d %H:%M', { timeZone: 'UTC' }), '2026-11-13 15:42');
    assert.equal(strftime(MOMENT, '%Y-%m-%d %H:%M', { timeZone: 'Asia/Tokyo' }), '2026-11-14 00:42');
  });

  it('supports 12-hour clocks and SOGo-style patterns', () => {
    assert.equal(strftime(MOMENT, '%I:%M %p', { timeZone: 'UTC' }), '03:42 PM');
    assert.equal(strftime(new Date('2026-11-13T00:05:00Z'), '%I:%M %p', { timeZone: 'UTC' }), '12:05 AM');
    assert.equal(strftime(MOMENT, '%d/%m/%y', { timeZone: 'UTC' }), '13/11/26');
    assert.equal(strftime(MOMENT, '%A, %B %e', { timeZone: 'UTC', language: 'en' }), 'Friday, November 13');
  });

  it('leaves unknown tokens and literal percent signs alone', () => {
    assert.equal(strftime(MOMENT, '%Q 100%%', { timeZone: 'UTC' }), '%Q 100%');
  });

  it('falls back to the local zone when the zone name is invalid', () => {
    assert.match(strftime(MOMENT, '%Y', { timeZone: 'Not/AZone' }), /^20\d\d$/);
  });
});

describe('makeFormatter', () => {
  it('uses the SOGo format preferences when set and locale defaults when "default"', () => {
    const custom = makeFormatter({ SOGoTimeZone: 'UTC', SOGoTimeFormat: '%H:%M', SOGoShortDateFormat: '%d.%m.%Y' });
    assert.equal(custom.time(MOMENT), '15:42');
    assert.equal(custom.shortDate(MOMENT), '13.11.2026');
    const fallback = makeFormatter({ SOGoTimeZone: 'UTC', SOGoLanguage: 'English', SOGoTimeFormat: 'default' });
    assert.match(fallback.time(MOMENT), /3:42\s?PM/);
  });

  it('labels message dates relative to today in the user zone', () => {
    const fmt = makeFormatter({ SOGoTimeZone: 'UTC', SOGoTimeFormat: '%H:%M', SOGoShortDateFormat: '%Y-%m-%d' });
    const now = new Date('2026-11-13T20:00:00Z');
    assert.equal(fmt.relative(new Date('2026-11-13T01:00:00Z'), now), '01:00');
    assert.equal(fmt.relative(new Date('2026-11-12T23:00:00Z'), now), 'Yesterday');
    assert.equal(fmt.relative(new Date('2026-11-10T12:00:00Z'), now), 'Tue');
    assert.equal(fmt.relative(new Date('2026-10-01T12:00:00Z'), now), '2026-10-01');
  });
});

describe('small helpers', () => {
  it('formats byte sizes', () => {
    assert.equal(formatBytes(0), '0 B');
    assert.equal(formatBytes(1536), '1.5 KB');
    assert.equal(formatBytes(2_516_582), '2.4 MB');
    assert.equal(formatBytes(-1), '');
    assert.equal(formatBytes('abc'), '');
  });

  it('derives initials and stable avatar colours', () => {
    assert.equal(initials('Olivia Rhye'), 'OR');
    assert.equal(initials('olivia@studiohorizon.design'), 'OS');
    assert.equal(initials('Noah <noah@x.co>'), 'N');
    assert.equal(initials(''), '?');
    assert.equal(avatarColor('same'), avatarColor('same'));
  });

  it('maps SOGo language names to language tags', () => {
    assert.equal(languageTag('BrazilianPortuguese'), 'pt-BR');
    assert.equal(languageTag('Klingon'), 'en');
  });
});

describe('relativeAge', () => {
  const now = Date.parse('2026-11-14T12:00:00Z');
  const ago = (seconds) => relativeAge(now - seconds * 1000, now);

  it('reads like the age next to a mail date', () => {
    assert.equal(ago(5), 'just now');
    assert.equal(ago(60), '1 minute ago');
    assert.equal(ago(59 * 60), '59 minutes ago');
    assert.equal(ago(14 * 3600), '14 hours ago');
    assert.equal(ago(86_400), '1 day ago');
    assert.equal(ago(6 * 86_400), '6 days ago');
    assert.equal(ago(14 * 86_400), '2 weeks ago');
    assert.equal(ago(45 * 86_400), '1 month ago');
    assert.equal(ago(800 * 86_400), '2 years ago');
  });

  it('says nothing for a time it cannot use', () => {
    assert.equal(relativeAge(Number.NaN, now), '');
    assert.equal(ago(-120), '');
    assert.equal(relativeAge(Date.parse('not a date'), now), '');
  });
});
