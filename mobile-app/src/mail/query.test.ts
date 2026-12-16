import { must } from './test-support';
import {
  ATTACHMENT_FILTER,
  cleanBody,
  cleanCutoff,
  defaultScope,
  deleteBody,
  filterRequests,
  flagBody,
  rightsBody,
  searchFilters,
  sortFromSettings,
  transferBody,
  viewBody,
  FLAG_FLAGGED,
  FLAG_SEEN,
  MAIL_RIGHTS,
  MIN_SEARCH_LENGTH,
  SEARCH_SCOPES,
  changesBody,
} from './query';

describe('search and request bodies', () => {
  it('expands search scopes', () => {
    expect(searchFilters('subject_or_from', ' hi ')).toStrictEqual({
      filters: [
        { searchBy: 'subject', searchInput: 'hi' },
        { searchBy: 'from', searchInput: 'hi' },
      ],
      match: 'OR',
    });
    expect(searchFilters('body', 'x')).toStrictEqual({
      filters: [{ searchBy: 'body', searchInput: 'x' }],
      match: 'AND',
    });
    expect(searchFilters('subject', '  ')).toStrictEqual({ filters: [], match: 'AND' });
    expect(defaultScope('sent')).toBe('subject_or_to');
    expect(defaultScope('inbox')).toBe('subject_or_from');
  });

  it('asks for a filter that must hold beside an "a or b" search on its own, because SOGo joins all filters of a request with one match', () => {
    const either = searchFilters('subject_or_from', 'hi');
    expect(filterRequests(either, [])).toStrictEqual([either]);
    expect(filterRequests(either, [ATTACHMENT_FILTER])).toStrictEqual([
      either,
      { filters: [ATTACHMENT_FILTER], match: 'AND' },
    ]);
    // One field, or no search at all: everything fits in one request joined with AND.
    expect(filterRequests(searchFilters('body', 'hi'), [ATTACHMENT_FILTER])).toStrictEqual([
      { filters: [{ searchBy: 'body', searchInput: 'hi' }, ATTACHMENT_FILTER], match: 'AND' },
    ]);
    expect(filterRequests(searchFilters('subject_or_from', ''), [ATTACHMENT_FILTER])).toStrictEqual([
      { filters: [ATTACHMENT_FILTER], match: 'AND' },
    ]);
  });

  it('builds the view body', () => {
    expect(viewBody({ sort: 'date', asc: false })).toStrictEqual({
      sortingAttributes: { sort: 'date', asc: 0, match: 'AND' },
    });
    const full = viewBody(
      { sort: 'subject', asc: true },
      {
        filters: [ATTACHMENT_FILTER],
        unseenOnly: true,
        flaggedOnly: true,
        labels: ['$label1'],
        dry: true,
        match: 'OR',
      },
    );
    expect(full).toStrictEqual({
      sortingAttributes: { sort: 'subject', asc: 1, match: 'OR', dry: 1 },
      filters: [ATTACHMENT_FILTER],
      unseenOnly: 1,
      flaggedOnly: 1,
      labels: ['$label1'],
    });
  });

  it('reads the saved sort order', () => {
    expect(sortFromSettings({ Mail: { SortingState: ['subject', '1'] } })).toStrictEqual({
      sort: 'subject',
      asc: true,
    });
    expect(sortFromSettings({ Mail: { SortingState: ['bogus', '1'] } })).toStrictEqual({ sort: 'arrival', asc: false });
    expect(sortFromSettings({})).toStrictEqual({ sort: 'arrival', asc: false });
  });

  it('builds flag, move, delete, clean and rights bodies', () => {
    expect(flagBody([1, 2], '\\Flagged', 'add')).toStrictEqual({
      msgUIDs: [1, 2],
      flags: '\\Flagged',
      operation: 'add',
    });
    expect(transferBody([1], '/0/folderArchive')).toStrictEqual({ uids: [1], folder: '/0/folderArchive' });
    expect(deleteBody([1], false)).toStrictEqual({ uids: [1] });
    expect(deleteBody([1], true)).toStrictEqual({ uids: [1], withoutTrash: 1 });
    expect(cleanCutoff(3, new Date(2026, 10, 13))).toBe('2026-08-13');
    expect(cleanCutoff(12, new Date(2026, 0, 5))).toBe('2025-01-05');
    expect(cleanBody('2026-01-01', 1, 0)).toStrictEqual({
      date: '2026-01-01',
      applyToSubfolders: true,
      permanentlyDelete: false,
      folders: [],
    });
    const rights = rightsBody([{ uid: 'a', rights: { userCanViewFolder: true, userCanReadMails: 0 } }]);
    const first = must(rights[0], 'rights');
    expect(first.rights.userCanViewFolder).toBe(1);
    expect(first.rights.userCanReadMails).toBe(0);
    expect(first.rights.userIsAdministrator).toBe(0);
  });
});

describe('constants and the changes body', () => {
  it('keeps the search limits, scopes, flags and rights', () => {
    expect(MIN_SEARCH_LENGTH).toBe(2);
    expect(SEARCH_SCOPES.map((scope) => scope.id)).toStrictEqual([
      'subject_or_from',
      'subject_or_to',
      'subject',
      'from',
      'to_or_cc',
      'body',
    ]);
    expect(FLAG_SEEN).toBe('seen');
    expect(FLAG_FLAGGED).toBe('\\Flagged');
    expect(MAIL_RIGHTS.length).toBe(11);
    expect(new Set(MAIL_RIGHTS.map((right) => right.key)).size).toBe(MAIL_RIGHTS.length);
  });

  it('builds the changes body without saving the sort order', () => {
    expect(changesBody('tok', { sort: 'date', asc: true })).toStrictEqual({
      syncToken: 'tok',
      sortingAttributes: { sort: 'date', asc: 1, dry: 1 },
    });
    expect(changesBody('tok', { sort: 'arrival', asc: false }).sortingAttributes.asc).toBe(0);
  });
});
