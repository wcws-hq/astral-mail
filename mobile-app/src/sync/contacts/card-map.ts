/**
 * The SOGo side of the canonical contact: a parsed card (the same form the app's contact editor uses) read into
 * CanonContact, and a CanonContact written onto an existing card form. Writing changes only the canonical fields; every
 * other part of the card (notes, categories, custom fields, organisation units, role, screen name, post office boxes,
 * the photo and the certificate flag) travels through untouched because the card is saved as a whole.
 *
 * An entry that is already on the card with the same value and the same canonical label keeps its exact server type
 * (for example 'cell,pref'), so a sync never rewrites types it does not need to.
 *
 * | canonical    | SOGo card                                              |
 * | givenName    | c_givenname                                            |
 * | familyName   | c_sn                                                   |
 * | nickname     | nickname                                               |
 * | company      | org                                                    |
 * | jobTitle     | title                                                  |
 * | emails       | emails: type, value                                    |
 * | phones       | phones: type, value (cell is mobile, pref is main)     |
 * | urls         | urls: type, value                                      |
 * | addresses    | street + street2 (second line), locality (city),       |
 * |              | region, postalcode, country, type                      |
 * | birthday     | birthday                                               |
 * The display name (c_cn) follows the names while it was derived from them.
 */
import type { Address, CardForm } from '@/contacts/card-form';
import type { Typed } from '@/contacts/cards';
import {
  canonAddress,
  canonContact,
  canonEntry,
  cleanLines,
  serverType,
  type CanonAddress,
  type CanonContact,
  type EntryKind,
  type LabeledValue,
} from './canon';

const typed = (entries: readonly Typed[]): LabeledValue[] =>
  entries.map((entry) => ({ label: entry.type, value: entry.value }));

function canonicalAddress(address: Address): CanonAddress | null {
  return canonAddress({
    label: address.type,
    street: [address.street, address.street2].join('\n'),
    city: address.locality,
    region: address.region,
    postalCode: address.postalcode,
    country: address.country,
  });
}

export function cardToCanon(card: CardForm): CanonContact {
  return canonContact({
    givenName: card.givenName,
    familyName: card.surname,
    nickname: card.nickname,
    company: card.org,
    jobTitle: card.title,
    emails: typed(card.emails),
    phones: typed(card.phones),
    urls: typed(card.urls),
    addresses: card.addresses.flatMap((address) => canonicalAddress(address) ?? []),
    birthday: card.birthday,
  });
}

/** The name a card is filed under when nobody typed a display name: first and last name, else the organisation. */
function derivedName(givenName: string, surname: string, org: string): string {
  const names = [givenName.trim(), surname.trim()].filter(Boolean).join(' ');
  return names || org.trim();
}

function typedList(
  kind: Exclude<EntryKind, 'address'>,
  existing: readonly Typed[],
  target: readonly LabeledValue[],
): Typed[] {
  const pool = existing.map((entry) => ({
    entry,
    canon: canonEntry(kind, { label: entry.type, value: entry.value }),
    used: false,
  }));
  return target.map((wanted) => {
    const hit = pool.find(
      (candidate) =>
        !candidate.used && candidate.canon?.label === wanted.label && candidate.canon.value === wanted.value,
    );
    if (hit) {
      hit.used = true;
      return { type: hit.entry.type, value: hit.entry.value };
    }
    return { type: serverType(kind, wanted.label), value: wanted.value };
  });
}

function sameAddress(a: CanonAddress, b: CanonAddress): boolean {
  return (
    a.label === b.label &&
    a.street === b.street &&
    a.city === b.city &&
    a.region === b.region &&
    a.postalCode === b.postalCode &&
    a.country === b.country
  );
}

function addressList(existing: readonly Address[], target: readonly CanonAddress[]): Address[] {
  const pool = existing.map((address) => ({ address, canon: canonicalAddress(address), used: false }));
  return target.map((wanted) => {
    const hit = pool.find(
      (candidate) => !candidate.used && candidate.canon !== null && sameAddress(candidate.canon, wanted),
    );
    if (hit) {
      hit.used = true;
      return hit.address;
    }
    const [street = '', ...more] = cleanLines(wanted.street).split('\n');
    return {
      type: serverType('address', wanted.label),
      postoffice: '',
      street,
      street2: more.join('\n'),
      locality: wanted.city,
      region: wanted.region,
      postalcode: wanted.postalCode,
      country: wanted.country,
    };
  });
}

/** A new form: the card with the canonical fields set from `canon`. */
export function applyCanon(form: CardForm, canon: CanonContact): CardForm {
  const keepsDerivedName =
    form.fullName.trim() === '' || form.fullName === derivedName(form.givenName, form.surname, form.org);
  return {
    ...form,
    givenName: canon.givenName,
    surname: canon.familyName,
    nickname: canon.nickname,
    org: canon.company,
    title: canon.jobTitle,
    fullName: keepsDerivedName ? derivedName(canon.givenName, canon.familyName, canon.company) : form.fullName,
    birthday: canon.birthday,
    emails: typedList('email', form.emails, canon.emails),
    phones: typedList('phone', form.phones, canon.phones),
    urls: typedList('url', form.urls, canon.urls),
    addresses: addressList(form.addresses, canon.addresses),
  };
}
