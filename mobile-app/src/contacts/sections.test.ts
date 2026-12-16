import { toSummary, type CardSummary, type SortState } from './cards';
import { indexLetters, letterOf, sectionIndexOf, sectionize } from './sections';

const NAME: SortState = { field: 'c_cn', ascending: true };

const card = (name: string, extra: Record<string, unknown> = {}): CardSummary =>
  toSummary({ id: `${name}.vcf`, c_cn: name, ...extra }, 'personal');

describe('sections', () => {
  it('files names under their first letter with accents folded', () => {
    expect(letterOf('Élodie')).toBe('E');
    expect(letterOf('ångström')).toBe('A');
    expect(letterOf('Øystein')).toBe('O');
    expect(letterOf('  ñandú')).toBe('N');
    expect(letterOf('9 to 5')).toBe('#');
    expect(letterOf('Иван')).toBe('#');
    expect(letterOf('')).toBe('#');
  });

  it('groups sorted cards into A to Z sections with # last and keeps card order', () => {
    const sections = sectionize(
      [card('1Password'), card('Ada'), card('Élodie'), card('Eve'), card('Zed'), card('_x')],
      NAME,
    );
    expect(sections.map((section) => section.letter)).toEqual(['A', 'E', 'Z', '#']);
    expect(sections[1]?.cards.map((entry) => entry.name)).toEqual(['Élodie', 'Eve']);
    expect(sections[3]?.cards.map((entry) => entry.name)).toEqual(['1Password', '_x']);
  });

  it('reverses the letters for a descending sort but keeps # last', () => {
    const sections = sectionize([card('Zed'), card('Ada'), card('7up')], { field: 'c_cn', ascending: false });
    expect(sections.map((section) => section.letter)).toEqual(['Z', 'A', '#']);
  });

  it('files by the sort field and falls back to the name when it is empty', () => {
    const cards = [card('Ann Lee', { c_sn: 'Lee' }), card('Bob Zed', { c_sn: 'Zed' }), card('Cy', { c_o: 'Acme' })];
    expect(sectionize(cards, { field: 'c_sn', ascending: true }).map((section) => section.letter)).toEqual([
      'C',
      'L',
      'Z',
    ]);
    expect(sectionize(cards, { field: 'c_o', ascending: true }).map((section) => section.letter)).toEqual(['A', 'B']);
  });

  it('builds the index rail and finds the section of a letter', () => {
    const sections = sectionize([card('Ada'), card('Eve'), card('Zed'), card('42')], NAME);
    const rail = indexLetters(sections);
    expect(rail).toHaveLength(27);
    expect(rail.find((entry) => entry.letter === 'E')?.enabled).toBe(true);
    expect(rail.find((entry) => entry.letter === 'F')?.enabled).toBe(false);
    expect(rail.at(-1)).toEqual({ letter: '#', enabled: true });
    expect(indexLetters(sectionize([card('Ada')], NAME))).toHaveLength(26);
    expect(sectionIndexOf(sections, 'E')).toBe(1);
    expect(sectionIndexOf(sections, 'B')).toBe(1);
    expect(sectionIndexOf(sections, 'Y')).toBe(2);
    expect(sectionIndexOf(sections, '#')).toBe(3);
    expect(sectionIndexOf(sectionize([card('Ada')], NAME), 'Q')).toBe(0);
    expect(sectionIndexOf([], 'A')).toBe(-1);
  });
});
