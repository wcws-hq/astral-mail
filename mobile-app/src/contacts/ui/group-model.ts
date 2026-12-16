/** The group editor: who can be suggested as a member, what a typed address becomes, and whether anything changed. */
import type { CardSummary } from '../cards';
import {
  addMember,
  buildListPayload,
  memberFromSummary,
  memberFromText,
  type ListForm,
  type ListMember,
} from '../lists';

const MAX_SUGGESTIONS = 6;

/**
 * Members to suggest for a search: people with an address who are not in the group yet. Groups cannot be members of
 * a group, and one address is suggested once however many books list the person.
 */
export function memberSuggestions(results: CardSummary[], members: ListMember[]): ListMember[] {
  const suggestions: ListMember[] = [];
  const seen = new Set(members.map((member) => member.email.toLowerCase()));
  for (const result of results) {
    if (result.isList || result.isGroup || result.email === '') continue;
    const member = memberFromSummary(result);
    const address = member.email.toLowerCase();
    if (seen.has(address) || addMember(members, member).length === members.length) continue;
    seen.add(address);
    suggestions.push(member);
    if (suggestions.length === MAX_SUGGESTIONS) break;
  }
  return suggestions;
}

export interface TypedMember {
  members: ListMember[];
  /** Why nothing was added: the text is no address, or the group already has it. */
  problem: string;
}

/** Adds what was typed in the member box ("a@b.c" or "Name <a@b.c>"). */
export function addTypedMember(members: ListMember[], text: string): TypedMember {
  const member = memberFromText(text);
  if (!member) return { members, problem: 'Enter an email address, like name@example.com.' };
  const next = addMember(members, member);
  return next.length === members.length
    ? { members, problem: `${member.email} is already in this group.` }
    : { members: next, problem: '' };
}

/** Whether two list forms would save the same group. */
export function isListDirty(initial: ListForm, current: ListForm): boolean {
  return JSON.stringify(buildListPayload(initial)) !== JSON.stringify(buildListPayload(current));
}

/** A member's second line: the address, unless the name is the address. */
export function memberDetail(member: ListMember): string {
  return member.name === member.email ? '' : member.email;
}
