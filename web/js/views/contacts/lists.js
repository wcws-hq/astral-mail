/**
 * DOM-free model of a contact list (SOGo's distribution list, vlist). Derived from SOGo 5.12.13
 * UI/Contacts/UIxListView.m (dataAction), UIxListEditor.m (saveAction, setReferences) and js/Contacts/Card.service.js
 * ($addMember, $save).
 */
import { formatAddress } from './cards.js';
import { isValidEmail } from './card-form.js';

const MAX_NAME_LENGTH = 255;

function str(value) {
  return typeof value === 'string' ? value : '';
}

/**
 * Parses the response of GET Contacts/<book>/<list>/view for a vlist. Members are {reference, c_cn, email}.
 * @param {object} payload
 */
export function parseList(payload) {
  const members = (Array.isArray(payload.refs) ? payload.refs : []).map((ref) => ({
    id: str(ref.reference) || str(ref.id),
    name: str(ref.c_cn).trim(),
    email: str(ref.email).trim(),
    sourceId: '',
  }));
  return {
    id: str(payload.id),
    pid: str(payload.pid),
    component: 'vlist',
    name: str(payload.c_cn).trim() || 'Unnamed list',
    nickname: str(payload.nickname).trim(),
    description: str(payload.description).trim(),
    members,
  };
}

/**
 * A blank list for the editor.
 * @param {string} bookId
 * @param {Array<{id: string, name: string, email: string, sourceId?: string}>} [members]
 */
export function emptyList(bookId, members = []) {
  return { id: '', pid: bookId, component: 'vlist', name: '', nickname: '', description: '', members: dedupeMembers(members) };
}

/** A list member for a card summary (a row of the card table or an allContactSearch result). */
export function memberFromSummary(summary) {
  return { id: summary.id, name: summary.name, email: summary.email, sourceId: summary.sourceId ?? '' };
}

/**
 * Parses what a person types in the member box: "a@b.c" or "Name <a@b.c>". Returns null when there is no valid address.
 * A member without a card id makes SOGo create a card for the address (UIxListEditor.m setReferences).
 */
export function memberFromText(input) {
  const text = input.trim();
  const angled = /^(.*)<([^<>]+)>$/.exec(text);
  const email = (angled ? angled[2] : text).trim();
  if (!isValidEmail(email)) return null;
  const name = angled ? (angled[1] ?? '').trim().replace(/^"(.*)"$/, '$1').trim() : '';
  return { id: '', name: name || email, email, sourceId: '' };
}

/** Whether two members are the same: same card, or the same address when either has no card. */
function sameMember(a, b) {
  if (a.id && b.id) return a.id === b.id;
  return a.email !== '' && a.email.toLowerCase() === b.email.toLowerCase();
}

/** Adds a member unless the list already has it (Card.prototype.$addMember skips repeated addresses). */
export function addMember(members, member) {
  return members.some((entry) => sameMember(entry, member)) ? members : [...members, member];
}

/** Removes repeated members (same card, or same address for members without a card). */
export function dedupeMembers(members) {
  return members.reduce((unique, member) => addMember(unique, member), []);
}

/** Members without the one at an index. */
export function removeMember(members, index) {
  return members.filter((_member, position) => position !== index);
}

/** Addresses of the members that have one, for a message to the whole list. */
export function listRecipients(members) {
  const seen = new Set();
  const addresses = [];
  for (const member of members) {
    if (member.email === '' || seen.has(member.email.toLowerCase())) continue;
    seen.add(member.email.toLowerCase());
    addresses.push(formatAddress(member.name, member.email));
  }
  return addresses;
}

/**
 * Checks a list form. Returns {valid, errors} with errors keyed by field name.
 * @param {ReturnType<typeof emptyList>} form
 */
export function validateList(form) {
  const errors = {};
  const name = form.name.trim();
  if (name === '') errors.name = 'Give the list a name.';
  else if (name.length > MAX_NAME_LENGTH) errors.name = `Use at most ${MAX_NAME_LENGTH} characters.`;
  return { valid: Object.keys(errors).length === 0, errors };
}

/**
 * Body for POST Contacts/<book>/<list or _new_>/saveAsList. UIxListEditor.m reads refs (id of an existing card, or
 * email and c_cn to create one; sourceid and c_mail for entries of a global address book), c_cn, nickname and description.
 * @param {ReturnType<typeof emptyList>} form
 */
export function buildListPayload(form) {
  return {
    pid: form.pid,
    id: form.id,
    c_component: 'vlist',
    c_cn: form.name.trim(),
    nickname: form.nickname.trim(),
    description: form.description.trim(),
    refs: form.members.map((member) => {
      const ref = { c_cn: member.name, email: member.email, c_mail: member.email };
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
export function parseGroupMembers(payload) {
  const members = Array.isArray(payload?.members) ? payload.members : [];
  return members.map((member) => ({
    id: str(member.c_uid),
    name: str(member.c_cn).trim(),
    email: (Array.isArray(member.emails) ? member.emails : []).map((entry) => str(entry?.value).trim()).find(Boolean) ?? '',
    sourceId: '',
  }));
}
