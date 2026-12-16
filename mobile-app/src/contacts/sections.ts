/** Groups a sorted card list into alphabet sections for a sectioned list with an A-Z index rail. */
import type { CardSummary, SortState } from './cards';

export const OTHER_LETTER = '#';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

/** Letters that do not decompose into a base letter plus a mark. */
const FOLDED: Record<string, string> = { Ø: 'O', Æ: 'A', Œ: 'O', ß: 'S', Ł: 'L', Đ: 'D', Ð: 'D', Þ: 'T' };

export interface Section {
  /** 'A' to 'Z', or '#' for names that start with something else. */
  letter: string;
  cards: CardSummary[];
}

export interface IndexLetter {
  letter: string;
  /** False when no card falls under the letter. */
  enabled: boolean;
}

/** The text a card is filed under for a sort field (SOGo's sort keys); falls back to the display name. */
function sortText(card: CardSummary, field: string): string {
  let value: string;
  switch (field) {
    case 'c_sn':
      value = card.surname;
      break;
    case 'c_givenname':
      value = card.givenName;
      break;
    case 'c_o':
      value = card.org;
      break;
    case 'c_mail':
      value = card.email;
      break;
    case 'c_telephonenumber':
      value = card.phone;
      break;
    default:
      value = card.name;
  }
  return value.trim() !== '' ? value : card.name;
}

/** The section letter of a text: the first letter with accents removed ('Élodie' is E), '#' for anything else. */
export function letterOf(text: string): string {
  const first = Array.from(text.trim())[0] ?? '';
  const upper = first.toLocaleUpperCase('en');
  const folded = FOLDED[upper] ?? upper.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return folded.length === 1 && ALPHABET.includes(folded) ? folded : OTHER_LETTER;
}

function rank(letter: string): number {
  const index = ALPHABET.indexOf(letter);
  return index < 0 ? ALPHABET.length : index;
}

/**
 * Sections in display order: A to Z then '#' (Z to A then '#' when the sort is descending). The cards keep their order
 * inside a section, so a list the server already sorted stays sorted.
 */
export function sectionize(cards: CardSummary[], sort: SortState): Section[] {
  const byLetter = new Map<string, CardSummary[]>();
  for (const card of cards) {
    const letter = letterOf(sortText(card, sort.field));
    const group = byLetter.get(letter);
    if (group) group.push(card);
    else byLetter.set(letter, [card]);
  }
  const sections = [...byLetter].map(([letter, group]) => ({ letter, cards: group }));
  const direction = sort.ascending ? 1 : -1;
  return sections.sort((a, b) => {
    if (a.letter === OTHER_LETTER || b.letter === OTHER_LETTER) return rank(a.letter) - rank(b.letter);
    return (rank(a.letter) - rank(b.letter)) * direction;
  });
}

/** The index rail: A to Z always, and '#' when a section needs it. Letters without cards are disabled. */
export function indexLetters(sections: Section[]): IndexLetter[] {
  const present = new Set(sections.map((section) => section.letter));
  const letters = present.has(OTHER_LETTER) ? [...ALPHABET, OTHER_LETTER] : ALPHABET;
  return letters.map((letter) => ({ letter, enabled: present.has(letter) }));
}

/**
 * The section to scroll to when a rail letter is touched: its own, or the next one in the alphabet when it has none
 * (the last one when none follows). Returns -1 for an empty list.
 */
export function sectionIndexOf(sections: Section[], letter: string): number {
  const exact = sections.findIndex((section) => section.letter === letter);
  if (exact >= 0) return exact;
  const target = rank(letter);
  let after = -1;
  let last = -1;
  sections.forEach((section, index) => {
    const value = rank(section.letter);
    if (value > target && (after < 0 || value < rank(sections[after]?.letter ?? ''))) after = index;
    if (last < 0 || value > rank(sections[last]?.letter ?? '')) last = index;
  });
  return after >= 0 ? after : last;
}
