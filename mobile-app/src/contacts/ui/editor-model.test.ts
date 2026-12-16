import { emptyCard } from '../card-form';
import { must } from '@/mail/test-support';
import {
  addAddress,
  addTyped,
  birthdayToDate,
  canSave,
  dateToBirthday,
  editorErrors,
  isDirty,
  newCardForm,
  notesText,
  removeAddress,
  removeTyped,
  setAddress,
  setTyped,
  splitName,
  withNotes,
  withValue,
  withoutCategory,
} from './editor-model';
import { sampleCard } from './fixtures';

describe('rows', () => {
  it('adds a row with a type no other row has', () => {
    let form = emptyCard('personal');
    form = addTyped(form, 'phones');
    form = addTyped(form, 'phones');
    form = addTyped(form, 'phones');
    expect(form.phones.map((entry) => entry.type)).toEqual(['cell', 'work', 'home']);
    expect(addTyped(emptyCard('personal'), 'emails').emails).toEqual([{ type: 'home', value: '' }]);
    expect(addTyped(emptyCard('personal'), 'urls').urls).toEqual([{ type: 'home', value: '' }]);
  });

  it('falls back to the first type when all are used', () => {
    let form = emptyCard('personal');
    for (let count = 0; count < 4; count += 1) form = addTyped(form, 'emails');
    expect(must(form.emails[3]).type).toBe('home');
  });

  it('sets a type and a value, and removes a row, without touching the original', () => {
    const original = addTyped(emptyCard('personal'), 'phones');
    const changed = setTyped(setTyped(original, 'phones', 0, { type: 'fax' }), 'phones', 0, { value: '555' });
    expect(changed.phones).toEqual([{ type: 'fax', value: '555' }]);
    expect(original.phones).toEqual([{ type: 'cell', value: '' }]);
    expect(removeTyped(changed, 'phones', 0).phones).toEqual([]);
  });

  it('adds, edits and removes addresses', () => {
    let form = addAddress(emptyCard('personal'));
    form = addAddress(form);
    expect(form.addresses.map((entry) => entry.type)).toEqual(['work', 'home']);
    form = setAddress(form, 1, { street: '2 Side St', type: 'work' });
    expect(must(form.addresses[1]).street).toBe('2 Side St');
    expect(must(form.addresses[1]).type).toBe('work');
    expect(removeAddress(form, 0).addresses).toHaveLength(1);
  });

  it('removes a category by name', () => {
    expect(withoutCategory(sampleCard(), 'Friends').categories).toEqual([]);
  });

  it('edits the notes as one text', () => {
    const form = withNotes(sampleCard(), 'Line one\nLine two');
    expect(form.notes).toEqual(['Line one\nLine two']);
    expect(notesText(form)).toBe('Line one\nLine two');
  });
});

describe('names', () => {
  it('splits a name at the last word', () => {
    expect(splitName('Ada King Lovelace')).toEqual({ givenName: 'Ada King', surname: 'Lovelace' });
    expect(splitName('Ada')).toEqual({ givenName: 'Ada', surname: '' });
    expect(splitName('  ')).toEqual({ givenName: '', surname: '' });
  });

  it('keeps the display name in step with the name fields until it was set on purpose', () => {
    let form = withValue(emptyCard('personal'), 'givenName', 'Ann');
    expect(form.fullName).toBe('Ann');
    form = withValue(form, 'surname', 'Lee');
    expect(form.fullName).toBe('Ann Lee');
    form = withValue(withValue(emptyCard('personal'), 'org', 'Acme'), 'givenName', 'Ann');
    expect(form.fullName).toBe('Ann');
    const custom = withValue({ ...sampleCard(), fullName: 'Countess of Lovelace' }, 'givenName', 'Augusta');
    expect(custom.fullName).toBe('Countess of Lovelace');
    expect(withValue(sampleCard(), 'surname', 'King').fullName).toBe('Ada King');
  });

  it('prefills a new contact from an Add to contacts link', () => {
    const form = newCardForm('clients', { name: 'Ada Lovelace', email: 'ada@engines.test' });
    expect(form.pid).toBe('clients');
    expect([form.givenName, form.surname, form.fullName]).toEqual(['Ada', 'Lovelace', 'Ada Lovelace']);
    expect(form.emails).toEqual([{ type: 'home', value: 'ada@engines.test' }]);
    const bare = newCardForm('clients', { name: 'ada@engines.test', email: 'ada@engines.test' });
    expect(bare.givenName).toBe('');
    expect(bare.emails).toHaveLength(1);
    expect(newCardForm('clients').emails).toEqual([]);
  });
});

describe('changes and validation', () => {
  it('is not dirty for a blank row or stray spaces, and dirty for a real change', () => {
    const initial = sampleCard();
    expect(isDirty(initial, initial)).toBe(false);
    expect(isDirty(initial, addTyped(initial, 'phones'))).toBe(false);
    expect(isDirty(initial, withValue(initial, 'org', 'Analytical Engines '))).toBe(false);
    expect(isDirty(initial, withValue(initial, 'org', 'Difference Engines'))).toBe(true);
    expect(isDirty(initial, withoutCategory(initial, 'Friends'))).toBe(true);
  });

  it('keeps the complaints quiet until the form changed', () => {
    const initial = emptyCard('personal');
    expect(editorErrors(initial, initial)).toEqual({ errors: {}, valid: false });
    const typed = setTyped(addTyped(initial, 'emails'), 'emails', 0, { value: 'nope' });
    const { errors, valid } = editorErrors(initial, typed);
    expect(valid).toBe(false);
    expect(errors['emails.0']).toBe('Enter a valid email address.');
  });

  it('shows a missing name under the first name once something else was touched', () => {
    const initial = emptyCard('personal');
    const touched = withValue(initial, 'title', 'Chief');
    const { errors } = editorErrors(initial, touched);
    expect(errors['givenName']).toBe('Add a name, an organization or an email address.');
    expect(errors['fullName']).toBeUndefined();
  });

  it('allows Save for a valid new contact and only for a changed existing one', () => {
    const empty = emptyCard('personal');
    const named = withValue(empty, 'givenName', 'Ann');
    expect(canSave(empty, empty, true)).toBe(false);
    expect(canSave(empty, named, true)).toBe(true);
    const existing = sampleCard();
    expect(canSave(existing, existing, false)).toBe(false);
    expect(canSave(existing, withValue(existing, 'title', 'Countess'), false)).toBe(true);
    expect(canSave(existing, withValue(existing, 'givenName', ''), false)).toBe(true);
    expect(canSave(existing, setTyped(existing, 'emails', 0, { value: 'bad' }), false)).toBe(false);
  });
});

describe('birthday', () => {
  it('reads a civil date as UTC midnight and back', () => {
    const date = birthdayToDate('1815-12-10');
    expect(date.toISOString()).toBe('1815-12-10T00:00:00.000Z');
    expect(dateToBirthday(date)).toBe('1815-12-10');
    expect(dateToBirthday(new Date('0099-03-04T00:00:00.000Z'))).toBe('0099-03-04');
  });

  it('starts on today when there is no birthday', () => {
    const today = new Date(2026, 10, 15, 23, 30);
    expect(dateToBirthday(birthdayToDate('', today))).toBe('2026-11-15');
  });
});
