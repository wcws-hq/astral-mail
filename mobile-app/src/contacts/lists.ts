/**
 * Model of a contact list (SOGo's distribution list, vlist). Derived from SOGo 5.12.13 UI/Contacts/UIxListView.m
 * (dataAction), UIxListEditor.m (saveAction, setReferences) and js/Contacts/Card.service.js ($addMember, $save).
 * A port of web/js/views/contacts/lists.js.
 */
import { isValidEmail } from './card-form';
import { formatAddress } from './cards';
import { asRecord, str } from './raw';

const MAX_NAME_LENGTH = 255;

export interface ListMember {
  /** Card id; '' for an address typed in, for which SOGo creates a card. */
  id: string;
  name: string;
  email: string;
  /** Global address book the card comes from, or ''. */
  sourceId: string;
}

export interface ListForm {
  id: string;
  pid: string;
  component: 'vlist';
  name: string;
  nickname: string;
  description: string;
  members: ListMember[];
}

/** Parses the response of GET Contacts/<book>/<list>/view for a vlist. Members are {reference, c_cn, email}. */
export function parseList(payloadInput: unknown): ListForm {
  const payload = asRecord(payloadInput);
  const refs = payload['refs'];
  const members = (Array.isArray(refs) ? (refs as unknown[]) : []).map((entry) => {
    const ref = asRecord(entry);
    return {
      id: str(ref['reference']) || str(ref['id']),
      name: str(ref['c_cn']).trim(),
      email: str(ref['email']).trim(),
      sourceId: '',
    };
  });
  return {
    id: str(payload['id']),
    pid: str(payload['pid']),
    component: 'vlist',
    name: str(payload['c_cn']).trim() || 'Unnamed list',
    nickname: str(payload['nickname']).trim(),
    description: str(payload['description']).trim(),
    members,
  };
}

/** A blank list for the editor. */
export function emptyList(bookId: string, members: ListMember[] = []): ListForm {
  return {
    id: '',
    pid: bookId,
    component: 'vlist',
    name: '',
    nickname: '',
    description: '',
    members: members.reduce<ListMember[]>((unique, member) => addMember(unique, member), []),
  };
}

/** A list member for a card summary (a row of the card list or an allContactSearch result). */
export function memberFromSummary(summary: { id: string; name: string; email: string; sourceId?: string }): ListMember {
  return { id: summary.id, name: summary.name, email: summary.email, sourceId: summary.sourceId ?? '' };
}

/**
 * Parses what a person types in the member box: "a@b.c" or "Name <a@b.c>". Returns null when there is no valid address.
 * A member without a card id makes SOGo create a card for the address (UIxListEditor.m setReferences).
 */
export function memberFromText(input: string): ListMember | null {
  const text = input.trim();
  const angled = /^(.*)<([^<>]+)>$/.exec(text);
  const email = (angled ? (angled[2] ?? '') : text).trim();
  if (!isValidEmail(email)) return null;
  const name = angled
    ? (angled[1] ?? '')
        .trim()
        .replace(/^"(.*)"$/, '$1')
        .trim()
    : '';
  return { id: '', name: name || email, email, sourceId: '' };
}

/** Whether two members are the same: same card, or the same address when either has no card. */
function sameMember(a: ListMember, b: ListMember): boolean {
  if (a.id && b.id) return a.id === b.id;
  return a.email !== '' && a.email.toLowerCase() === b.email.toLowerCase();
}

/** Adds a member unless the list already has it (Card.prototype.$addMember skips repeated addresses). */
export function addMember(members: ListMember[], member: ListMember): ListMember[] {
  return members.some((entry) => sameMember(entry, member)) ? members : [...members, member];
}

/** Members without the one at an index. */
export function removeMember(members: ListMember[], index: number): ListMember[] {
  return members.filter((_member, position) => position !== index);
}

/** Addresses of the members that have one, for a message to the whole list. */
export function listRecipients(members: ListMember[]): string[] {
  const seen = new Set<string>();
  const addresses: string[] = [];
  for (const member of members) {
    if (member.email === '' || seen.has(member.email.toLowerCase())) continue;
    seen.add(member.email.toLowerCase());
    addresses.push(formatAddress(member.name, member.email));
  }
  return addresses;
}

/** Checks a list form. errors is keyed by field name. */
export function validateList(form: ListForm): { valid: boolean; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const name = form.name.trim();
  if (name === '') errors['name'] = 'Give the list a name.';
  else if (name.length > MAX_NAME_LENGTH) errors['name'] = `Use at most ${MAX_NAME_LENGTH} characters.`;
  return { valid: Object.keys(errors).length === 0, errors };
}

export interface ListPayload {
  pid: string;
  id: string;
  c_component: 'vlist';
  c_cn: string;
  nickname: string;
  description: string;
  refs: { id?: string; sourceid?: string; c_cn: string; email: string; c_mail: string }[];
}

/**
 * Body for POST Contacts/<book>/<list or _new_>/saveAsList. UIxListEditor.m reads refs (id of an existing card, or
 * email and c_cn to create one; sourceid and c_mail for entries of a global address book), c_cn, nickname and description.
 */
export function buildListPayload(form: ListForm): ListPayload {
  return {
    pid: form.pid,
    id: form.id,
    c_component: 'vlist',
    c_cn: form.name.trim(),
    nickname: form.nickname.trim(),
    description: form.description.trim(),
    refs: form.members.map((member) => {
      const ref: ListPayload['refs'][number] = { c_cn: member.name, email: member.email, c_mail: member.email };
      if (member.id) ref.id = member.id;
      if (member.sourceId) ref.sourceid = member.sourceId;
      return ref;
    }),
  };
}

/**
 * Members of an LDAP group from GET Contacts/<book>/<group>/members (UIxContactView.m membersAction:
 * {members: [{c_uid, c_cn, emails: [{value, type}]}]}).
 */
export function parseGroupMembers(payload: unknown): ListMember[] {
  const members = asRecord(payload)['members'];
  return (Array.isArray(members) ? (members as unknown[]) : []).map((entry) => {
    const member = asRecord(entry);
    const emails = member['emails'];
    return {
      id: str(member['c_uid']),
      name: str(member['c_cn']).trim(),
      email:
        (Array.isArray(emails) ? (emails as unknown[]) : [])
          .map((item) => str(asRecord(item)['value']).trim())
          .find(Boolean) ?? '',
      sourceId: '',
    };
  });
}
