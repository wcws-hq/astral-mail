/** Query keys of the calendar. One root, so sync and mutations can invalidate everything below it. */
export const calendarKeys = {
  all: ['calendar'] as const,
  calendars: (login: string) => ['calendar', 'calendars', login] as const,
  /** `first` and `last` are "YYYYMMDD"; `timeZone` is part of the key because the parsed times depend on it. */
  range: (view: string, first: string, last: string, timeZone: string) =>
    ['calendar', 'range', view, first, last, timeZone] as const,
  agenda: (filter: string, search: string, timeZone: string) =>
    ['calendar', 'agenda', filter, search, timeZone] as const,
  event: (pid: string, id: string, occurrenceId: string) => ['calendar', 'event', pid, id, occurrenceId] as const,
  people: (term: string) => ['calendar', 'people', term] as const,
};
