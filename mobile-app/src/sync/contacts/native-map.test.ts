import { EMPTY_CONTACT, canonContact, type CanonContact } from './canon';
import { canonToChange, canonToDraft, nativeToCanon } from './native-map';
import type { NativeAddress, NativeContact, NativeLabeled } from './store';

const labeled = (id: string, label: string, value: string): NativeLabeled => ({ id, label, value });
const place = (id: string, over: Partial<NativeAddress> = {}): NativeAddress => ({
  id,
  label: 'work',
  street: '',
  city: '',
  region: '',
  postalCode: '',
  country: '',
  ...over,
});
const phone = (over: Partial<NativeContact> = {}): NativeContact => ({
  id: 'c1',
  givenName: '',
  familyName: '',
  nickname: '',
  company: '',
  jobTitle: '',
  emails: [],
  phones: [],
  urls: [],
  addresses: [],
  birthday: null,
  ...over,
});
const canon = (over: Partial<CanonContact> = {}): CanonContact => canonContact({ ...EMPTY_CONTACT, ...over });

describe('nativeToCanon', () => {
  it('reads every supported field and maps the phone labels', () => {
    const contact = phone({
      givenName: ' Ada ',
      familyName: 'Lovelace',
      nickname: 'Countess',
      company: 'Analytical Engines',
      jobTitle: 'Programmer',
      emails: [labeled('e1', 'iCloud', 'ada@icloud.test'), labeled('e2', 'work', 'ada@work.test')],
      phones: [
        labeled('p1', 'iPhone', '+1 555 0100'),
        labeled('p2', 'faxWork', '+1 555 0111'),
        labeled('p3', 'Dad', '+1 555 0122'),
      ],
      urls: [labeled('u1', 'homepage', 'https://ada.example')],
      addresses: [
        place('a1', {
          label: 'home',
          street: '1 Main St',
          city: 'Town',
          region: 'CA',
          postalCode: '12345',
          country: 'USA',
        }),
      ],
      birthday: { year: 1815, month: 12, day: 10 },
    });
    expect(nativeToCanon(contact)).toEqual({
      givenName: 'Ada',
      familyName: 'Lovelace',
      nickname: 'Countess',
      company: 'Analytical Engines',
      jobTitle: 'Programmer',
      emails: [
        { label: 'other', value: 'ada@icloud.test' },
        { label: 'work', value: 'ada@work.test' },
      ],
      phones: [
        { label: 'mobile', value: '+1 555 0100' },
        { label: 'fax', value: '+1 555 0111' },
        { label: 'other', value: '+1 555 0122' },
      ],
      urls: [{ label: 'home', value: 'https://ada.example' }],
      addresses: [
        { label: 'home', street: '1 Main St', city: 'Town', region: 'CA', postalCode: '12345', country: 'USA' },
      ],
      birthday: '1815-12-10',
    });
  });

  it('does not carry a birthday without a year', () => {
    expect(nativeToCanon(phone({ birthday: { month: 3, day: 4 } })).birthday).toBe('');
  });

  it('is stable: reading the draft of a canonical contact gives the contact back', () => {
    const wanted = canon({
      givenName: 'Ada',
      emails: [{ label: 'home', value: 'ada@example.com' }],
      phones: [
        { label: 'fax', value: '555 0111' },
        { label: 'main', value: '555 0100' },
      ],
      urls: [{ label: 'home', value: 'https://ada.example' }],
      addresses: [{ label: 'work', street: '1 Main', city: 'Town', region: '', postalCode: '', country: '' }],
      birthday: '1815-12-10',
    });
    const draft = canonToDraft(wanted);
    const stored = phone({
      givenName: draft.givenName,
      emails: draft.emails.map((entry, index) => labeled(`e${index}`, entry.label, entry.value)),
      phones: draft.phones.map((entry, index) => labeled(`p${index}`, entry.label, entry.value)),
      urls: draft.urls.map((entry, index) => labeled(`u${index}`, entry.label, entry.value)),
      addresses: draft.addresses.map((entry, index) => ({ ...entry, id: `a${index}` })),
      birthday: draft.birthday,
    });
    expect(nativeToCanon(stored)).toEqual(wanted);
  });
});

describe('canonToDraft', () => {
  it('writes phone labels and a birthday with its parts', () => {
    const draft = canonToDraft(
      canon({
        phones: [
          { label: 'fax', value: '1' },
          { label: 'mobile', value: '2' },
        ],
        urls: [{ label: 'home', value: 'https://a.example' }],
        birthday: '1815-12-10',
      }),
    );
    expect(draft.phones).toEqual([
      { label: 'faxWork', value: '1' },
      { label: 'mobile', value: '2' },
    ]);
    expect(draft.urls).toEqual([{ label: 'homepage', value: 'https://a.example' }]);
    expect(draft.birthday).toEqual({ year: 1815, month: 12, day: 10 });
    expect(canonToDraft(canon()).birthday).toBeNull();
  });
});

describe('canonToChange', () => {
  it('is null when the contact already reads as the target, whatever its other labels or text', () => {
    const contact = phone({
      givenName: 'Ada',
      phones: [labeled('p1', 'iPhone', '+1 555 0100')],
      emails: [labeled('e1', 'iCloud', 'ada@example.com')],
    });
    expect(canonToChange(contact, nativeToCanon(contact))).toBeNull();
  });

  it('names only what differs', () => {
    const contact = phone({ givenName: 'Ada', familyName: 'Lovelace', company: 'Engines' });
    expect(canonToChange(contact, canon({ givenName: 'Ada', familyName: 'King', company: '' }))).toEqual({
      familyName: 'King',
      company: '',
    });
  });

  it('leaves a birthday without a year alone and sets or clears a real one', () => {
    const noYear = phone({ birthday: { month: 3, day: 4 } });
    expect(canonToChange(noYear, canon())).toBeNull();
    expect(canonToChange(noYear, canon({ birthday: '1990-03-04' }))).toEqual({
      birthday: { year: 1990, month: 3, day: 4 },
    });
    expect(canonToChange(phone({ birthday: { year: 1990, month: 3, day: 4 } }), canon())).toEqual({ birthday: null });
  });

  it('keeps entries that stay by id and appends new ones', () => {
    const contact = phone({
      phones: [labeled('p1', 'Dad', '+1 555 0100'), labeled('p2', 'work', '+1 555 0111')],
    });
    const change = canonToChange(
      contact,
      canon({
        phones: [
          { label: 'other', value: '+1 555 0100' },
          { label: 'work', value: '+1 555 0111' },
          { label: 'mobile', value: '+1 555 0199' },
        ],
      }),
    );
    expect(change).toEqual({ phones: [{ id: 'p1' }, { id: 'p2' }, { label: 'mobile', value: '+1 555 0199' }] });
  });

  it('removes an entry by leaving its id out', () => {
    const contact = phone({ emails: [labeled('e1', 'home', 'a@x.test'), labeled('e2', 'work', 'b@x.test')] });
    const change = canonToChange(contact, canon({ emails: [{ label: 'work', value: 'b@x.test' }] }));
    expect(change).toEqual({ emails: [{ id: 'e2' }] });
  });

  it('sends every entry as new, keeping the phone label and text of the ones that stay, when the order would change', () => {
    const contact = phone({
      phones: [labeled('p1', 'Dad', '+1 555 0100'), labeled('p2', 'iPhone', '(555) 0111')],
    });
    const change = canonToChange(
      contact,
      canon({
        phones: [
          { label: 'mobile', value: '+1 555 0199' },
          { label: 'mobile', value: '(555) 0111' },
          { label: 'other', value: '+1 555 0100' },
        ],
      }),
    );
    expect(change).toEqual({
      phones: [
        { label: 'mobile', value: '+1 555 0199' },
        { label: 'iPhone', value: '(555) 0111' },
        { label: 'Dad', value: '+1 555 0100' },
      ],
    });
  });

  it('changes a label by replacing the entry', () => {
    const contact = phone({ phones: [labeled('p1', 'home', '+1 555 0100')] });
    expect(canonToChange(contact, canon({ phones: [{ label: 'work', value: '+1 555 0100' }] }))).toEqual({
      phones: [{ label: 'work', value: '+1 555 0100' }],
    });
  });

  it('writes addresses the same way', () => {
    const contact = phone({
      addresses: [place('a1', { label: 'home', street: '1 Main St', city: 'Town' })],
    });
    const change = canonToChange(
      contact,
      canon({
        addresses: [
          { label: 'home', street: '1 Main St', city: 'Town', region: '', postalCode: '', country: '' },
          { label: 'work', street: '9 Side St', city: 'Town', region: '', postalCode: '', country: '' },
        ],
      }),
    );
    expect(change).toEqual({
      addresses: [
        { id: 'a1' },
        { label: 'work', street: '9 Side St', city: 'Town', region: '', postalCode: '', country: '' },
      ],
    });
  });
});
