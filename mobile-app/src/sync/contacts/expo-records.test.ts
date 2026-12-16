import { legacyBirthday, toPatch, toRecord } from './expo-records';
import type { NativeChange, NativeDraft } from './store';

describe('legacyBirthday', () => {
  it('uses a 0 based month', () => {
    expect(legacyBirthday({ year: 1815, month: 12, day: 10 })).toEqual({ year: 1815, month: 11, day: 10 });
    expect(legacyBirthday({ year: 1990, month: 1, day: 1 })).toEqual({ year: 1990, month: 0, day: 1 });
  });

  it('accepts the edges of a valid date', () => {
    expect(legacyBirthday({ year: 1, month: 1, day: 1 })).toEqual({ year: 1, month: 0, day: 1 });
    expect(legacyBirthday({ year: 9999, month: 12, day: 31 })).toEqual({ year: 9999, month: 11, day: 31 });
    expect(legacyBirthday({ year: 2000, month: 2, day: 29 })).toEqual({ year: 2000, month: 1, day: 29 });
    expect(legacyBirthday({ year: 2024, month: 4, day: 30 })).toEqual({ year: 2024, month: 3, day: 30 });
  });

  const invalid: [string, { year?: number; month: number; day: number }][] = [
    ['no year', { month: 3, day: 4 }],
    ['year 0', { year: 0, month: 3, day: 4 }],
    ['negative year', { year: -5, month: 3, day: 4 }],
    ['year above 9999', { year: 10000, month: 3, day: 4 }],
    ['fractional year', { year: 1990.5, month: 3, day: 4 }],
    ['NaN year', { year: Number.NaN, month: 3, day: 4 }],
    ['month 0', { year: 1990, month: 0, day: 4 }],
    ['month 13', { year: 1990, month: 13, day: 4 }],
    ['fractional month', { year: 1990, month: 2.5, day: 4 }],
    ['day 0', { year: 1990, month: 3, day: 0 }],
    ['day 32', { year: 1990, month: 3, day: 32 }],
    ['31 April', { year: 1990, month: 4, day: 31 }],
    ['29 February in a common year', { year: 2023, month: 2, day: 29 }],
    ['29 February in 1900', { year: 1900, month: 2, day: 29 }],
    ['fractional day', { year: 1990, month: 3, day: 4.5 }],
    ['infinite day', { year: 1990, month: 3, day: Number.POSITIVE_INFINITY }],
  ];

  it.each(invalid)('skips a birthday with %s', (_name, birthday) => {
    expect(legacyBirthday(birthday)).toBeNull();
  });
});

describe('toPatch', () => {
  it('never carries a birthday, not even to clear one', () => {
    expect(toPatch({ birthday: { year: 1815, month: 12, day: 10 } })).toEqual({});
    expect(toPatch({ birthday: null })).toEqual({});
    expect(Object.keys(toPatch({ givenName: 'Ada', birthday: { year: 1815, month: 12, day: 10 } }))).toEqual([
      'givenName',
    ]);
  });

  it('sets text fields, and clears an empty one with null', () => {
    expect(toPatch({ givenName: 'Ada', familyName: '', nickname: 'A', company: '', jobTitle: 'Count' })).toEqual({
      givenName: 'Ada',
      familyName: null,
      nickname: 'A',
      company: null,
      jobTitle: 'Count',
    });
  });

  it('writes list entries by id or as new records with the keys the phone expects', () => {
    const change: NativeChange = {
      emails: [{ id: 'e1' }, { label: 'work', value: 'a@x.test' }],
      phones: [{ label: 'mobile', value: '1' }],
      urls: [{ label: 'homepage', value: 'https://a.example' }],
      addresses: [
        { id: 'a1' },
        { label: 'home', street: '1 Main', city: 'Town', region: 'CA', postalCode: '12345', country: 'US' },
      ],
    };
    expect(toPatch(change)).toEqual({
      emails: [{ id: 'e1' }, { label: 'work', address: 'a@x.test' }],
      phones: [{ label: 'mobile', number: '1' }],
      urlAddresses: [{ label: 'homepage', url: 'https://a.example' }],
      addresses: [
        { id: 'a1' },
        { label: 'home', street: '1 Main', city: 'Town', region: 'CA', postcode: '12345', country: 'US' },
      ],
    });
  });

  it('turns an emptied list into an empty list, which clears it', () => {
    expect(toPatch({ emails: [], phones: [] })).toEqual({ emails: [], phones: [] });
  });
});

describe('toRecord', () => {
  const draft: NativeDraft = {
    givenName: 'Ada',
    familyName: '',
    nickname: 'Countess',
    company: '',
    jobTitle: '',
    emails: [{ label: 'work', value: 'a@x.test' }],
    phones: [],
    urls: [],
    addresses: [{ label: 'home', street: '1 Main', city: '', region: '', postalCode: '1', country: '' }],
    birthday: { year: 1815, month: 12, day: 10 },
  };

  it('leaves out empty text, the nickname and the birthday', () => {
    const record = toRecord(draft);
    expect(record.givenName).toBe('Ada');
    expect(record.familyName).toBeUndefined();
    expect(record).not.toHaveProperty('nickname');
    expect(record).not.toHaveProperty('birthday');
    expect(record.emails).toEqual([{ label: 'work', address: 'a@x.test' }]);
    expect(record.addresses).toEqual([
      { label: 'home', street: '1 Main', city: '', region: '', postcode: '1', country: '' },
    ]);
  });
});
