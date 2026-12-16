/** Sample address books, contacts and a group for the tests of the contacts screens. */
import { parseBooks, type Book } from '../books';
import { parseCard, type ParsedCard } from '../card-form';
import { toSummary, type CardSummary } from '../cards';
import { parseList, type ListForm } from '../lists';

export const LOGIN = 'dana@example.com';

export function sampleBooks(): Book[] {
  return parseBooks(
    {
      addressbooks: [
        { id: 'personal', name: 'Personal Address Book', owner: LOGIN, isEditable: 1 },
        { id: 'clients', name: 'Clients', owner: LOGIN, isEditable: 1 },
        {
          id: 'team',
          name: 'Team',
          owner: 'sam@example.com',
          isEditable: 1,
          acls: { objectCreator: 1, objectEditor: 1, objectEraser: 1 },
        },
        { id: 'partners', name: 'Partners', owner: 'sam@example.com', isEditable: 0 },
        { id: 'directory', name: 'Company directory', owner: '', isRemote: 1, listRequiresDot: 1 },
      ],
    },
    LOGIN,
  );
}

export function book(id: string): Book {
  const found = sampleBooks().find((entry) => entry.id === id);
  if (!found) throw new Error(`no sample book ${id}`);
  return found;
}

/** A row of the card list. */
export function summary(name: string, extra: Record<string, unknown> = {}, bookId = 'personal'): CardSummary {
  return toSummary({ id: `${name.toLowerCase().replace(/\W+/g, '-')}.vcf`, c_cn: name, ...extra }, bookId);
}

export function sampleSummaries(): CardSummary[] {
  return [
    summary('Ada Lovelace', { c_o: 'Analytical Engines', emails: [{ type: 'work', value: 'ada@engines.test' }] }),
    summary('Alan Turing', { c_mail: 'alan@bletchley.test' }),
    summary('Bea Arthur', { c_telephonenumber: '+1 555 0102' }),
    summary('Cleo Nguyen', { c_o: 'Nguyen & Co' }),
    summary('Design team', { c_component: 'vlist' }),
    summary('Zed Zimmer'),
  ];
}

export const CARD_PAYLOAD = {
  id: 'ada.vcf',
  pid: 'personal',
  c_component: 'vcard',
  c_cn: 'Ada Lovelace',
  c_givenname: 'Ada',
  c_sn: 'Lovelace',
  org: 'Analytical Engines',
  title: 'Mathematician',
  birthday: '1815-12-10',
  emails: [
    { type: 'work', value: 'ada@engines.test' },
    { type: 'home', value: 'ada@home.test' },
  ],
  phones: [
    { type: 'cell', value: '+1 555 0100' },
    { type: 'work', value: '+1 555 0111' },
  ],
  urls: [
    { type: 'work', value: 'https://engines.test/ada' },
    { type: 'home', value: 'javascript:alert(1)' },
  ],
  addresses: [{ type: 'work', street: '1 Babbage Way', locality: 'London', postalcode: 'N1 9GU', country: 'UK' }],
  notes: ['First programmer.'],
  categories: [{ value: 'Friends' }],
  allCategories: ['Friends', 'Clients'],
};

export function sampleCard(patch: Record<string, unknown> = {}): ParsedCard {
  return parseCard({ ...CARD_PAYLOAD, ...patch });
}

export function sampleList(patch: Record<string, unknown> = {}): ListForm {
  return parseList({
    id: 'design.vcf',
    pid: 'personal',
    c_component: 'vlist',
    c_cn: 'Design team',
    description: 'People on the design side.',
    refs: [
      { reference: 'ada.vcf', c_cn: 'Ada Lovelace', email: 'ada@engines.test' },
      { reference: '', c_cn: 'Guest', email: 'guest@elsewhere.test' },
    ],
    ...patch,
  });
}
