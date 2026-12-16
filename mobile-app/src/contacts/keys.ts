/** Query keys for the contacts server state, all under one root so a sync can invalidate everything at once. */
export const contactsKeys = {
  all: ['contacts'] as const,
  books: () => ['contacts', 'books'] as const,
  /** `scope` identifies the search and sort of a list. */
  list: (bookId: string, scope: string) => ['contacts', 'list', bookId, scope] as const,
  entry: (bookId: string, id: string) => ['contacts', 'entry', bookId, id] as const,
  members: (bookId: string, groupId: string) => ['contacts', 'members', bookId, groupId] as const,
  search: (term: string) => ['contacts', 'search', term] as const,
};

/** Marks a query to be saved on the device for offline reading. */
export const PERSIST = { persist: true } as const;
