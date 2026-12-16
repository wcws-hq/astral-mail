import {
  avatarColor,
  formatBytes,
  initials,
  languageTag,
  makeFormatter,
  relativeAge,
  strftime,
  zonedParts,
} from './format';

const MOMENT = new Date('2026-11-13T15:42:09Z');

describe('strftime', () => {
  it('formats in the requested time zone, not the machine zone', () => {
    expect(strftime(MOMENT, '%Y-%m-%d %H:%M', { timeZone: 'UTC' })).toBe('2026-11-13 15:42');
    expect(strftime(MOMENT, '%Y-%m-%d %H:%M', { timeZone: 'Asia/Tokyo' })).toBe('2026-11-14 00:42');
  });

  it('supports 12-hour clocks and SOGo-style patterns', () => {
    expect(strftime(MOMENT, '%I:%M %p', { timeZone: 'UTC' })).toBe('03:42 PM');
    expect(strftime(new Date('2026-11-13T00:05:00Z'), '%I:%M %p', { timeZone: 'UTC' })).toBe('12:05 AM');
    expect(strftime(MOMENT, '%d/%m/%y', { timeZone: 'UTC' })).toBe('13/11/26');
    expect(strftime(MOMENT, '%A, %B %e', { timeZone: 'UTC', language: 'en' })).toBe('Friday, November 13');
  });

  it('leaves unknown tokens and literal percent signs alone', () => {
    expect(strftime(MOMENT, '%Q 100%%', { timeZone: 'UTC' })).toBe('%Q 100%');
  });

  it('falls back to the local zone when the zone name is invalid', () => {
    expect(strftime(MOMENT, '%Y', { timeZone: 'Not/AZone' })).toMatch(/^20\d\d$/);
  });
});

describe('makeFormatter', () => {
  it('uses the SOGo format preferences when set and locale defaults when "default"', () => {
    const custom = makeFormatter({ SOGoTimeZone: 'UTC', SOGoTimeFormat: '%H:%M', SOGoShortDateFormat: '%d.%m.%Y' });
    expect(custom.time(MOMENT)).toBe('15:42');
    expect(custom.shortDate(MOMENT)).toBe('13.11.2026');
    const fallback = makeFormatter({ SOGoTimeZone: 'UTC', SOGoLanguage: 'English', SOGoTimeFormat: 'default' });
    expect(fallback.time(MOMENT)).toMatch(/3:42\s?PM/);
  });

  it('labels message dates relative to today in the user zone', () => {
    const fmt = makeFormatter({ SOGoTimeZone: 'UTC', SOGoTimeFormat: '%H:%M', SOGoShortDateFormat: '%Y-%m-%d' });
    const now = new Date('2026-11-13T20:00:00Z');
    expect(fmt.relative(new Date('2026-11-13T01:00:00Z'), now)).toBe('01:00');
    expect(fmt.relative(new Date('2026-11-12T23:00:00Z'), now)).toBe('Yesterday');
    expect(fmt.relative(new Date('2026-11-10T12:00:00Z'), now)).toBe('Tue');
    expect(fmt.relative(new Date('2026-10-01T12:00:00Z'), now)).toBe('2026-10-01');
  });
});

describe('small helpers', () => {
  it('formats byte sizes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(2_516_582)).toBe('2.4 MB');
    expect(formatBytes(-1)).toBe('');
    expect(formatBytes('abc')).toBe('');
  });

  it('derives initials and stable avatar colours', () => {
    expect(initials('Olivia Rhye')).toBe('OR');
    expect(initials('olivia@studiohorizon.design')).toBe('OS');
    expect(initials('Noah <noah@x.co>')).toBe('N');
    expect(initials('')).toBe('?');
    expect(avatarColor('same')).toBe(avatarColor('same'));
  });

  it('maps SOGo language names to language tags', () => {
    expect(languageTag('BrazilianPortuguese')).toBe('pt-BR');
    expect(languageTag('Klingon')).toBe('en');
  });
});

describe('relativeAge', () => {
  const now = Date.parse('2026-11-14T12:00:00Z');
  const ago = (seconds: number) => relativeAge(now - seconds * 1000, now);

  it('reads like the age next to a mail date', () => {
    expect(ago(5)).toBe('just now');
    expect(ago(60)).toBe('1 minute ago');
    expect(ago(59 * 60)).toBe('59 minutes ago');
    expect(ago(14 * 3600)).toBe('14 hours ago');
    expect(ago(86_400)).toBe('1 day ago');
    expect(ago(6 * 86_400)).toBe('6 days ago');
    expect(ago(14 * 86_400)).toBe('2 weeks ago');
    expect(ago(45 * 86_400)).toBe('1 month ago');
    expect(ago(800 * 86_400)).toBe('2 years ago');
  });

  it('says nothing for a time it cannot use', () => {
    expect(relativeAge(Number.NaN, now)).toBe('');
    expect(ago(-120)).toBe('');
    expect(relativeAge(Date.parse('not a date'), now)).toBe('');
  });
});

describe('zonedParts', () => {
  it('reads the wall clock of a zone, with the weekday', () => {
    expect(zonedParts(MOMENT, 'UTC')).toStrictEqual({
      year: 2026,
      month: 11,
      day: 13,
      hour: 15,
      minute: 42,
      second: 9,
      weekday: 5,
    });
    expect(zonedParts(MOMENT, 'Asia/Tokyo')).toStrictEqual({
      year: 2026,
      month: 11,
      day: 14,
      hour: 0,
      minute: 42,
      second: 9,
      weekday: 6,
    });
    expect(zonedParts(MOMENT, 'Not/AZone').year).toBe(2026);
  });
});
