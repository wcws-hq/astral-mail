import {
  addCategory,
  addressLines,
  buildCardPayload,
  categoryChoices,
  emptyAddress,
  emptyCard,
  isValidDate,
  isValidEmail,
  parseCard,
  safeHref,
  setFieldValue,
  typeLabel,
  validateCard,
} from './card-form';
import { must } from '@/mail/test-support';

const payload = {
  id: 'a.vcf',
  pid: 'personal',
  c_component: 'vcard',
  c_cn: 'Ann Lee',
  c_givenname: 'Ann',
  c_sn: 'Lee',
  org: 'Acme',
  orgs: ['Sales', ''],
  title: 'Director',
  birthday: '1990-02-03',
  emails: [{ type: 'WORK', value: 'ann@acme.test' }],
  phones: [{ type: 'cell', value: '555 0100' }],
  urls: [{ type: 'home', value: 'https://ann.test' }],
  addresses: [
    { type: 'WORK', street: '1 Main St', locality: 'Springfield', postalcode: '12345', country: 'US' },
    { type: 'home' },
  ],
  notes: ['Met at the fair'],
  categories: [{ value: 'Client' }],
  allCategories: ['Client', 'Family'],
  customFields: { 2: 'Badge 7' },
  hasCertificate: 1,
  photoURL: '/photo',
};

describe('card form', () => {
  it('parses a card view response without leaving gaps', () => {
    const card = parseCard(payload);
    expect(card.name).toBe('Ann Lee');
    expect(card.email).toBe('ann@acme.test');
    expect(card.emails).toEqual([{ type: 'work', value: 'ann@acme.test' }]);
    expect(card.orgUnits).toEqual(['Sales']);
    expect(card.addresses).toHaveLength(1);
    expect(must(card.addresses[0]).type).toBe('work');
    expect(card.categories).toEqual(['Client']);
    expect(card.customFields).toEqual({ 1: '', 2: 'Badge 7', 3: '', 4: '' });
    expect(card.hasPhoto).toBe(true);
    expect(card.hasCertificate).toBe(true);
    const bare = parseCard({ id: 'b.vcf', pid: 'personal', c_component: 'vcard', birthday: 'nonsense' });
    expect(bare.name).toBe('Unnamed contact');
    expect(bare.notes).toEqual(['']);
    expect(bare.birthday).toBe('');
    expect(bare.phones).toEqual([]);
  });

  it('builds the payload SOGo saves, clearing optional values explicitly', () => {
    const form = parseCard(payload);
    form.emails.push({ type: 'home', value: '   ' });
    form.screenName = '';
    form.notes = ['  Met at the fair ', ''];
    form.customFields['3'] = '';
    const body = buildCardPayload(form);
    expect(body.c_component).toBe('vcard');
    expect(body.c_cn).toBe('Ann Lee');
    expect(body.emails).toEqual([{ type: 'work', value: 'ann@acme.test' }]);
    expect(body.orgs).toEqual(['Sales']);
    expect(body.c_screenname).toBe('');
    expect(body.notes).toEqual(['Met at the fair']);
    expect(body.categories).toEqual([{ value: 'Client' }]);
    expect(body.customFields).toEqual({ 1: '', 2: 'Badge 7', 3: '', 4: '' });
    expect(body.hasCertificate).toBe(1);
    expect(body.birthday).toBe('1990-02-03');
    expect('ignoreDuplicate' in body).toBe(false);
    expect(buildCardPayload(form, { ignoreDuplicate: true }).ignoreDuplicate).toBe(1);
    expect(buildCardPayload(emptyCard('personal')).hasCertificate).toBe(0);
  });

  it('drops empty address rows when saving', () => {
    const form = emptyCard('personal');
    form.fullName = 'X';
    form.addresses = [emptyAddress(), { ...emptyAddress(), locality: 'Paris' }];
    expect(buildCardPayload(form).addresses).toHaveLength(1);
  });

  it('validates cards', () => {
    const form = emptyCard('personal');
    expect(validateCard(form).valid).toBe(false);
    expect(validateCard(form).errors['fullName']).toMatch(/Add a name/);
    form.org = 'Acme';
    expect(validateCard(form).valid).toBe(true);
    form.emails = [{ type: 'work', value: 'not-an-address' }];
    const result = validateCard(form);
    expect(result.valid).toBe(false);
    expect(result.errors['emails.0']).toMatch(/valid email/);
    form.emails = [{ type: 'work', value: '' }];
    form.birthday = '2023-02-30';
    expect(validateCard(form).errors['birthday']).toMatch(/valid date/);
    form.birthday = '';
    form.givenName = 'x'.repeat(256);
    expect(validateCard(form).errors['givenName']).toMatch(/at most/);
  });

  it('checks emails and dates', () => {
    expect(isValidEmail('a@b.co')).toBe(true);
    expect(isValidEmail('a@b')).toBe(false);
    expect(isValidEmail('a b@c.de')).toBe(false);
    expect(isValidDate('2024-02-29')).toBe(true);
    expect(isValidDate('2023-02-29')).toBe(false);
    expect(isValidDate('24-02-29')).toBe(false);
  });

  it('only links http, https and ftp addresses and adds http to bare hosts', () => {
    expect(safeHref('example.test/x')).toBe('http://example.test/x');
    expect(safeHref('https://example.test')).toBe('https://example.test/');
    expect(safeHref('javascript:alert(1)')).toBe('');
    expect(safeHref('data:text/html,x')).toBe('');
    expect(safeHref('   ')).toBe('');
  });

  it('labels types and address lines', () => {
    expect(typeLabel('cell')).toBe('Mobile');
    expect(typeLabel('pref')).toBe('Preferred');
    expect(typeLabel('assistant')).toBe('Assistant');
    expect(typeLabel('')).toBe('');
    expect(addressLines({ street: '1 Main', postalcode: '123', locality: 'Town', country: 'US' })).toEqual([
      '1 Main',
      '123 Town',
      'US',
    ]);
  });

  it('handles categories in the editor', () => {
    expect(addCategory(['A'], ' b ')).toEqual(['A', 'b']);
    expect(addCategory(['A'], 'a')).toEqual(['A']);
    expect(addCategory(['A'], '  ')).toEqual(['A']);
    expect(categoryChoices(['Friend'], parseCard(payload))).toEqual(['Friend', 'Client', 'Family']);
  });

  it('sets nested values and ignores unknown or unsafe paths', () => {
    const form = emptyCard('personal');
    form.emails = [{ type: 'work', value: '' }];
    setFieldValue(form, 'emails.0.value', 'a@b.co');
    setFieldValue(form, 'customFields.2', 'x');
    setFieldValue(form, 'givenName', 'Ann');
    setFieldValue(form, 'nothing.here', 'x');
    setFieldValue(form, '__proto__.polluted', 'x');
    setFieldValue(form, 'emails.5.value', 'x');
    expect(must(form.emails[0]).value).toBe('a@b.co');
    expect(form.customFields['2']).toBe('x');
    expect(form.givenName).toBe('Ann');
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(form.emails).toHaveLength(1);
  });
});
