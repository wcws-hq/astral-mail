/** What the contacts list shows: rows, section headers, the A-Z rail and the words for each state. Pure, so tests need no rendering. */
import type { Book } from '../books';
import { classifySearch, type CardSummary, type SortState } from '../cards';
import type { IconName } from '@/ui';
import { indexLetters, sectionIndexOf, sectionize, type IndexLetter, type Section } from '../sections';

export interface RowModel {
  id: string;
  name: string;
  /** Organisation, else the first email, else the phone; '' for a group. */
  secondary: string;
  isGroup: boolean;
  /** What a screen reader says for the row. */
  label: string;
}

export function rowModel(card: CardSummary): RowModel {
  const isGroup = card.isList || card.isGroup;
  const secondary = isGroup ? '' : card.org || card.email || card.phone;
  const parts = [card.name, isGroup ? 'Group' : secondary].filter((part) => part !== '');
  return { id: card.id, name: card.name, secondary, isGroup, label: parts.join('. ') };
}

export interface HeaderItem {
  type: 'header';
  key: string;
  letter: string;
}

export interface RowItem {
  type: 'row';
  key: string;
  letter: string;
  card: CardSummary;
  model: RowModel;
  /** The last row of its section draws no separator. */
  last: boolean;
}

export type ListItem = HeaderItem | RowItem;

export interface ContactLayout {
  /** Section headers and rows in one flat list, so a virtualized list can hold thousands of contacts. */
  items: ListItem[];
  sections: Section[];
  letters: IndexLetter[];
  /** Positions of the headers in `items`, which stay at the top while their section scrolls. */
  stickyIndices: number[];
  /** Position of each section's header in `items`. */
  headerIndex: number[];
}

export function buildLayout(cards: CardSummary[], sort: SortState): ContactLayout {
  const sections = sectionize(cards, sort);
  const items: ListItem[] = [];
  const headerIndex: number[] = [];
  for (const section of sections) {
    headerIndex.push(items.length);
    items.push({ type: 'header', key: `header-${section.letter}`, letter: section.letter });
    section.cards.forEach((card, index) => {
      items.push({
        type: 'row',
        key: card.key,
        letter: section.letter,
        card,
        model: rowModel(card),
        last: index === section.cards.length - 1,
      });
    });
  }
  return { items, sections, letters: indexLetters(sections), stickyIndices: headerIndex, headerIndex };
}

/** The position in `items` a rail letter scrolls to: its own section, or the next one that has contacts. -1 for an empty list. */
export function itemIndexForLetter(layout: ContactLayout, letter: string): number {
  const section = sectionIndexOf(layout.sections, letter);
  return layout.headerIndex[section] ?? -1;
}

/** The rail letter under a touch, `offset` points from the top of the rail. Clamped to the first and last letter. */
export function railLetterAt(offset: number, cell: number, letters: IndexLetter[]): string {
  if (letters.length === 0 || cell <= 0) return '';
  const index = Math.min(letters.length - 1, Math.max(0, Math.floor(offset / cell)));
  return letters[index]?.letter ?? '';
}

/** The next (1) or previous (-1) letter that has contacts, for a screen reader's swipe up and down on the rail. */
export function stepLetter(letters: IndexLetter[], current: string, direction: 1 | -1): string {
  const enabled = letters.filter((entry) => entry.enabled);
  const at = enabled.findIndex((entry) => entry.letter === current);
  const next = at < 0 ? (direction === 1 ? 0 : enabled.length - 1) : at + direction;
  return enabled[Math.min(enabled.length - 1, Math.max(0, next))]?.letter ?? current;
}

export type ListStatus = 'loading' | 'error' | 'browse' | 'short' | 'no-match' | 'empty' | 'ready';

export interface StatusInput {
  book: Pick<Book, 'listRequiresDot'>;
  search: string;
  count: number;
  isLoading: boolean;
  isError: boolean;
}

/** Which of the list's states applies. A search that is too short or a book that wants one never shows a loading state. */
export function listStatus({ book, search, count, isLoading, isError }: StatusInput): ListStatus {
  const { mode } = classifySearch(search, book);
  if (mode === 'browse' || mode === 'short') return mode;
  if (count > 0) return 'ready';
  if (isError) return 'error';
  if (isLoading) return 'loading';
  return mode === 'search' ? 'no-match' : 'empty';
}

export interface EmptyCopy {
  icon: IconName;
  title: string;
  text: string;
  /** The empty book offers to add a contact when the person may. */
  canAdd: boolean;
}

/** Plain words for a list that has nothing to show. */
export function emptyCopy(status: ListStatus, book: Pick<Book, 'name' | 'can'>, search: string): EmptyCopy {
  switch (status) {
    case 'browse':
      return {
        icon: 'search',
        title: 'Search to see contacts',
        text: `${book.name} is too big to list. Type a name, or a dot to list everyone.`,
        canAdd: false,
      };
    case 'short':
      return { icon: 'search', title: 'Keep typing', text: 'Type at least 2 characters to search.', canAdd: false };
    case 'no-match':
      return {
        icon: 'search',
        title: 'No contacts found',
        text: `Nothing in ${book.name} matches "${search.trim()}".`,
        canAdd: false,
      };
    case 'error':
      return {
        icon: 'alert-triangle',
        title: 'Could not load contacts',
        text: 'Check your connection and try again.',
        canAdd: false,
      };
    default:
      return {
        icon: 'users',
        title: 'No contacts yet',
        text: book.can.create ? `Add someone to ${book.name}.` : `${book.name} has no contacts.`,
        canAdd: book.can.create,
      };
  }
}

/** The count at the end of the list, in words. */
export function countLabel(total: number, searching: boolean): string {
  const noun = searching ? 'match' : 'contact';
  if (total === 1) return `1 ${noun}`;
  return searching ? `${total} matches` : `${total} contacts`;
}

/** Route parameters that open a row: groups of a directory (SOGo's isgroup) carry a flag, because their members come from another request. */
export function detailParams(card: CardSummary): Record<string, string> {
  return { book: card.bookId, id: card.id, ...(card.isGroup ? { directory: '1' } : {}) };
}
