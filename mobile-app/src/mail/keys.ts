/** Query keys for server state. One place, so a mutation invalidates exactly what it changed. */
export const mailKeys = {
  all: ['mail'] as const,
  accounts: () => ['mail', 'accounts'] as const,
  preferences: () => ['mail', 'preferences'] as const,
  folders: (accountId: string) => ['mail', 'folders', accountId] as const,
  unseen: () => ['mail', 'unseen'] as const,
  /** `scope` identifies the filters of a list: search text, chip, labels. */
  list: (folderId: string, scope: string) => ['mail', 'list', folderId, scope] as const,
  lists: () => ['mail', 'list'] as const,
  message: (folderId: string, uid: number) => ['mail', 'message', folderId, uid] as const,
  card: (folderId: string, uid: number) => ['mail', 'card', folderId, uid] as const,
  contacts: (search: string) => ['mail', 'contacts', search] as const,
  scheduled: () => ['mail', 'scheduled'] as const,
  reminders: () => ['mail', 'reminders'] as const,
  passkeys: () => ['mail', 'passkeys'] as const,
};

/** Marks a query to be saved on the device for offline reading. */
export const PERSIST = { persist: true } as const;
