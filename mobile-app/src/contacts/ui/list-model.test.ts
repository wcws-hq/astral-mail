import { DEFAULT_SORT } from '../cards';
import { must } from '@/mail/test-support';
import { book, sampleSummaries, summary } from './fixtures';
import {
  buildLayout,
  countLabel,
  detailParams,
  emptyCopy,
  itemIndexForLetter,
  listStatus,
  railLetterAt,
  rowModel,
  stepLetter,
} from './list-model';

describe('rows', () => {
  it('shows the organisation, else the email, else the phone', () => {
    const [ada, alan, bea, cleo] = sampleSummaries();
    expect(rowModel(must(ada)).secondary).toBe('Analytical Engines');
    expect(rowModel(must(alan)).secondary).toBe('alan@bletchley.test');
    expect(rowModel(must(bea)).secondary).toBe('+1 555 0102');
    expect(rowModel(must(cleo)).secondary).toBe('Nguyen & Co');
    expect(rowModel(summary('Nobody')).secondary).toBe('');
  });

  it('marks groups and reads them as groups', () => {
    const group = rowModel(summary('Design team', { c_component: 'vlist' }));
    expect(group.isGroup).toBe(true);
    expect(group.secondary).toBe('');
    expect(group.label).toBe('Design team. Group');
    expect(rowModel(must(sampleSummaries()[0])).label).toBe('Ada Lovelace. Analytical Engines');
  });
});

describe('layout', () => {
  const layout = buildLayout(sampleSummaries(), DEFAULT_SORT);

  it('puts a header before the rows of each letter and keeps the headers sticky', () => {
    expect(layout.items.map((item) => (item.type === 'header' ? item.letter : item.card.name))).toEqual([
      'A',
      'Ada Lovelace',
      'Alan Turing',
      'B',
      'Bea Arthur',
      'C',
      'Cleo Nguyen',
      'D',
      'Design team',
      'Z',
      'Zed Zimmer',
    ]);
    expect(layout.stickyIndices).toEqual([0, 3, 5, 7, 9]);
  });

  it('leaves the separator off the last row of a section', () => {
    const rows = layout.items.filter((item) => item.type === 'row');
    expect(rows.map((row) => row.last)).toEqual([false, true, true, true, true, true]);
  });

  it('enables the rail letters that have contacts', () => {
    expect(layout.letters.filter((entry) => entry.enabled).map((entry) => entry.letter)).toEqual([
      'A',
      'B',
      'C',
      'D',
      'Z',
    ]);
  });

  it('finds where a letter scrolls to, the next section when it has none', () => {
    expect(itemIndexForLetter(layout, 'B')).toBe(3);
    expect(itemIndexForLetter(layout, 'M')).toBe(9);
    expect(itemIndexForLetter(buildLayout([], DEFAULT_SORT), 'A')).toBe(-1);
  });
});

describe('rail', () => {
  const letters = buildLayout(sampleSummaries(), DEFAULT_SORT).letters;

  it('maps a touch to a letter and clamps at both ends', () => {
    expect(railLetterAt(0, 16, letters)).toBe('A');
    expect(railLetterAt(17, 16, letters)).toBe('B');
    expect(railLetterAt(-30, 16, letters)).toBe('A');
    expect(railLetterAt(9999, 16, letters)).toBe('Z');
    expect(railLetterAt(10, 0, letters)).toBe('');
  });

  it('steps between letters that have contacts', () => {
    expect(stepLetter(letters, 'A', 1)).toBe('B');
    expect(stepLetter(letters, 'D', 1)).toBe('Z');
    expect(stepLetter(letters, 'Z', 1)).toBe('Z');
    expect(stepLetter(letters, 'A', -1)).toBe('A');
    expect(stepLetter(letters, '', 1)).toBe('A');
    expect(stepLetter(letters, '', -1)).toBe('Z');
  });
});

describe('status and words', () => {
  const normal = book('personal');
  const directory = book('directory');
  const base = { book: normal, search: '', count: 0, isLoading: false, isError: false };

  it('tells loading, error, empty and ready apart', () => {
    expect(listStatus({ ...base, isLoading: true })).toBe('loading');
    expect(listStatus({ ...base, isError: true })).toBe('error');
    expect(listStatus(base)).toBe('empty');
    expect(listStatus({ ...base, count: 3 })).toBe('ready');
    expect(listStatus({ ...base, search: 'zzz' })).toBe('no-match');
  });

  it('never loads for a search that is too short or a directory that wants one', () => {
    expect(listStatus({ ...base, search: 'a', isLoading: true })).toBe('short');
    expect(listStatus({ ...base, book: directory, isLoading: true })).toBe('browse');
    expect(listStatus({ ...base, book: directory, search: '.', count: 4 })).toBe('ready');
  });

  it('keeps a loaded list on screen when a refresh fails', () => {
    expect(listStatus({ ...base, count: 3, isError: true })).toBe('ready');
  });

  it('says what to do for each empty state', () => {
    expect(emptyCopy('browse', directory, '').text).toContain('Company directory');
    expect(emptyCopy('no-match', normal, ' zed ').text).toBe('Nothing in Personal Address Book matches "zed".');
    expect(emptyCopy('empty', normal, '').canAdd).toBe(true);
    expect(emptyCopy('empty', book('partners'), '').canAdd).toBe(false);
    expect(emptyCopy('error', normal, '').title).toBe('Could not load contacts');
  });

  it('counts in words', () => {
    expect(countLabel(128, false)).toBe('128 contacts');
    expect(countLabel(1, false)).toBe('1 contact');
    expect(countLabel(0, true)).toBe('0 matches');
    expect(countLabel(1, true)).toBe('1 match');
  });

  it('flags directory groups for the detail route', () => {
    expect(detailParams(summary('Ada'))).toEqual({ book: 'personal', id: 'ada.vcf' });
    expect(detailParams(summary('Staff', { isgroup: 1 }, 'directory'))).toEqual({
      book: 'directory',
      id: 'staff.vcf',
      directory: '1',
    });
    expect(detailParams(summary('Team', { c_component: 'vlist' }))).toEqual({ book: 'personal', id: 'team.vcf' });
  });
});
