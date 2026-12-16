import {
  EMPTY_CONTACT,
  LABELS,
  addressKey,
  canonContact,
  canonLabel,
  emailKey,
  mergeContacts,
  nativeLabel,
  phoneKey,
  serverType,
  urlKey,
  type CanonContact,
  type EntryKind,
} from './canon';

const contact = (over: Partial<CanonContact> = {}): CanonContact => ({ ...EMPTY_CONTACT, ...over });

describe('label vocabulary', () => {
  const cases: [EntryKind, string, string][] = [
    ['phone', 'cell', 'mobile'],
    ['phone', 'CELL,PREF', 'mobile'],
    ['phone', 'mobile', 'mobile'],
    ['phone', 'iPhone', 'mobile'],
    ['phone', 'workMobile', 'mobile'],
    ['phone', 'home', 'home'],
    ['phone', 'work,voice', 'work'],
    ['phone', 'pref', 'main'],
    ['phone', 'main', 'main'],
    ['phone', 'companyMain', 'main'],
    ['phone', 'faxHome', 'fax'],
    ['phone', 'faxWork', 'fax'],
    ['phone', 'otherFax', 'fax'],
    ['phone', 'work,fax', 'fax'],
    ['phone', 'pager', 'pager'],
    ['phone', 'workPager', 'pager'],
    ['phone', 'appleWatch', 'other'],
    ['phone', 'Granny', 'other'],
    ['phone', '', 'other'],
    ['email', 'work', 'work'],
    ['email', 'home,pref', 'home'],
    ['email', 'pref', 'other'],
    ['email', 'iCloud', 'other'],
    ['email', 'internet', 'other'],
    ['url', 'homepage', 'home'],
    ['url', 'work', 'work'],
    ['url', 'blog', 'other'],
    ['address', 'home', 'home'],
    ['address', 'school', 'other'],
    ['address', 'Work address', 'work'],
  ];

  it.each(cases)('%s label %j is %s', (kind, raw, expected) => {
    expect(canonLabel(kind, raw)).toBe(expected);
  });

  it('maps every member of the vocabulary to itself, so a canonical label never changes', () => {
    for (const kind of Object.keys(LABELS) as EntryKind[]) {
      for (const label of LABELS[kind]) expect(canonLabel(kind, label)).toBe(label);
    }
  });

  it('writes labels that read back as the same canonical label on both sides', () => {
    for (const kind of Object.keys(LABELS) as EntryKind[]) {
      for (const label of LABELS[kind]) {
        expect(canonLabel(kind, serverType(kind, label))).toBe(label);
        expect(canonLabel(kind, nativeLabel(kind, label))).toBe(label);
      }
    }
  });

  it('writes the server and phone forms', () => {
    expect(serverType('phone', 'mobile')).toBe('cell');
    expect(serverType('phone', 'main')).toBe('pref');
    expect(serverType('email', 'work')).toBe('work');
    expect(nativeLabel('phone', 'fax')).toBe('faxWork');
    expect(nativeLabel('url', 'home')).toBe('homepage');
    expect(nativeLabel('phone', 'mobile')).toBe('mobile');
  });
});

describe('canonContact', () => {
  const weird: [string, CanonContact][] = [
    ['empty', contact()],
    [
      'padded names and mixed spaces',
      contact({
        givenName: '  Ada\u00a0 ',
        familyName: '\tLove   lace\n',
        nickname: ' ',
        company: ' Analytical  Engines ',
        jobTitle: 'Count',
      }),
    ],
    ['decomposed unicode', contact({ givenName: 'Jose\u0301', familyName: 'Mu\u0308ller' })],
    [
      'unknown and odd labels',
      contact({
        emails: [
          { label: 'Personal', value: ' ada@example.com ' },
          { label: '', value: 'ADA@example.com' },
          { label: 'WORK', value: 'a@work.test' },
        ],
        phones: [
          { label: 'cell,pref', value: '+1 555 0100' },
          { label: 'Granny', value: '+1-555-0100' },
          { label: 'faxHome', value: '555-0111' },
          { label: 'pref', value: '   ' },
        ],
        urls: [
          { label: 'homepage', value: ' https://a.example ' },
          { label: 'blog', value: 'HTTPS://A.EXAMPLE' },
        ],
      }),
    ],
    [
      'addresses with blanks and lines',
      contact({
        addresses: [
          {
            label: 'Home',
            street: ' 1  Main St \n\n Apt 2 ',
            city: ' Town ',
            region: '',
            postalCode: ' 12345',
            country: ' ',
          },
          { label: 'x', street: '', city: '', region: '', postalCode: '', country: '' },
          { label: 'work', street: '1 Main St\nApt 2', city: 'Town', region: '', postalCode: '12345', country: '' },
        ],
      }),
    ],
    ['dates', contact({ birthday: '1815-12-10' })],
    ['bad dates', contact({ birthday: '1815-13-40' })],
    ['partial dates', contact({ birthday: '--12-10' })],
    ['spaced dates', contact({ birthday: ' 1815-12-10 ' })],
  ];

  it.each(weird)('is idempotent for: %s', (_name, input) => {
    const once = canonContact(input);
    expect(canonContact(once)).toEqual(once);
  });

  it('normalises whitespace, unicode and labels', () => {
    const [, input] = weird[1] ?? ['', contact()];
    expect(canonContact(input)).toEqual(
      contact({ givenName: 'Ada', familyName: 'Love lace', company: 'Analytical Engines', jobTitle: 'Count' }),
    );
    expect(canonContact(contact({ givenName: 'Jose\u0301' })).givenName).toBe('Jos\u00e9');
  });

  it('drops empty entries and keeps each key once, in the order given', () => {
    const canon = canonContact(weird[3]?.[1] ?? contact());
    expect(canon.emails).toEqual([
      { label: 'other', value: 'ada@example.com' },
      { label: 'work', value: 'a@work.test' },
    ]);
    expect(canon.phones).toEqual([
      { label: 'mobile', value: '+1 555 0100' },
      { label: 'fax', value: '555-0111' },
    ]);
    expect(canon.urls).toEqual([{ label: 'home', value: 'https://a.example' }]);
  });

  it('keeps street lines, drops empty addresses and keeps an address once', () => {
    const canon = canonContact(weird[4]?.[1] ?? contact());
    expect(canon.addresses).toEqual([
      { label: 'home', street: '1 Main St\nApt 2', city: 'Town', region: '', postalCode: '12345', country: '' },
    ]);
  });

  it('keeps a valid birthday and empties anything else', () => {
    expect(canonContact(contact({ birthday: ' 1815-12-10 ' })).birthday).toBe('1815-12-10');
    expect(canonContact(contact({ birthday: '1815-13-40' })).birthday).toBe('');
    expect(canonContact(contact({ birthday: '--12-10' })).birthday).toBe('');
  });
});

describe('merge keys', () => {
  it('lower-cases emails and urls, reduces phones to digits and joins address parts', () => {
    expect(emailKey({ label: 'work', value: 'Ada@Example.COM' })).toBe('ada@example.com');
    expect(urlKey({ label: 'home', value: 'https://A.example' })).toBe('https://a.example');
    expect(phoneKey({ label: 'mobile', value: '+1 (555) 010-0' })).toBe('15550100');
    expect(phoneKey({ label: 'mobile', value: 'ext' })).toBe('ext');
    expect(
      addressKey({ label: 'home', street: '1 Main', city: 'Town', region: '', postalCode: '1', country: 'US' }),
    ).toBe('1 main|town||1|us');
  });
});

describe('mergeContacts', () => {
  const base = contact({ givenName: 'Ada', phones: [{ label: 'mobile', value: '+1 555 0100' }] });

  it('keeps a phone added on each side', () => {
    const remote = contact({ ...base, phones: [...base.phones, { label: 'work', value: '+1 555 0111' }] });
    const native = contact({ ...base, phones: [...base.phones, { label: 'home', value: '+1 555 0122' }] });
    const merged = mergeContacts(base, remote, native);
    expect(merged.value.phones.map((phone) => phone.value)).toEqual(['+1 555 0100', '+1 555 0111', '+1 555 0122']);
    expect(merged.conflicts).toEqual([]);
  });

  it('removes a phone the phone deleted and keeps the server edit of another field', () => {
    const remote = contact({ ...base, company: 'Engines' });
    const native = contact({ ...base, phones: [] });
    const merged = mergeContacts(base, remote, native);
    expect(merged.value.phones).toEqual([]);
    expect(merged.value.company).toBe('Engines');
  });

  it('lets the server win a field both sides changed', () => {
    const merged = mergeContacts(
      base,
      contact({ ...base, givenName: 'Augusta' }),
      contact({ ...base, givenName: 'Ada L.' }),
    );
    expect(merged.value.givenName).toBe('Augusta');
    expect(merged.conflicts).toEqual(['givenName']);
  });

  it('keeps a label changed on the phone when the server did not touch that phone number', () => {
    const merged = mergeContacts(base, base, contact({ ...base, phones: [{ label: 'work', value: '+1 555 0100' }] }));
    expect(merged.value.phones).toEqual([{ label: 'work', value: '+1 555 0100' }]);
  });
});
