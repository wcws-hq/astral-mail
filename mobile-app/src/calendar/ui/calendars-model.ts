/** The calendars screen's rows: groups with titles, what each row may do, and the form a rename or color change saves. Pure. */
import type { CalendarForm, CalendarGroups, CalendarInfo } from '../calendars';

/** The personal calendar is the one every mailbox has; it cannot be deleted. */
export const PERSONAL_CALENDAR = 'personal';

export interface CalendarRow {
  id: string;
  name: string;
  color: string;
  active: boolean;
  /** 'Shared by dana@example.com' for calendars of other people. */
  note: string;
  /** Name and color can be changed: only your own calendars. */
  editable: boolean;
  /** 'Delete calendar', 'Unsubscribe', or null for the personal calendar. */
  removeLabel: 'Delete calendar' | 'Unsubscribe' | null;
  calendar: CalendarInfo;
}

export interface CalendarSection {
  key: 'own' | 'subscriptions' | 'web';
  title: string;
  rows: CalendarRow[];
}

function rowOf(calendar: CalendarInfo): CalendarRow {
  const shared = calendar.isSubscription;
  let removeLabel: CalendarRow['removeLabel'] = 'Delete calendar';
  if (shared) removeLabel = 'Unsubscribe';
  else if (calendar.id === PERSONAL_CALENDAR) removeLabel = null;
  return {
    id: calendar.id,
    name: calendar.name,
    color: calendar.color,
    active: calendar.active,
    note: shared && calendar.owner !== '' ? `Shared by ${calendar.owner}` : '',
    editable: calendar.isOwned,
    removeLabel,
    calendar,
  };
}

const TITLES = { own: 'My calendars', subscriptions: 'Shared with me', web: 'Subscribed' } as const;

/** The groups that have calendars, in the order a person looks for them. */
export function calendarSections(groups: CalendarGroups | undefined): CalendarSection[] {
  if (!groups) return [];
  return (['own', 'subscriptions', 'web'] as const)
    .map((key) => ({ key, title: TITLES[key], rows: groups[key].map(rowOf) }))
    .filter((section) => section.rows.length > 0);
}

/** The form of a calendar's properties with a new name and color; everything else stays as it is. */
export function formFromCalendar(calendar: CalendarInfo, change: { name: string; color: string }): CalendarForm {
  return {
    name: change.name,
    color: change.color,
    includeInFreeBusy: calendar.includeInFreeBusy,
    showAlarms: calendar.showAlarms,
    showTasks: calendar.showTasks,
    synchronize: calendar.synchronize ?? false,
    reloadOnLogin: calendar.reloadOnLogin,
    notifyPersonal: calendar.notifications?.personal ?? false,
    notifyExternal: calendar.notifications?.external ?? false,
    notifyUser: calendar.notifications?.notifyUser ?? false,
    notifiedUser: calendar.notifiedUser,
  };
}

/** What the person is told after deleting or unsubscribing. */
export function removedMessage(row: Pick<CalendarRow, 'name' | 'removeLabel'>): string {
  return row.removeLabel === 'Unsubscribe' ? `Unsubscribed from ${row.name}` : `${row.name} deleted`;
}

export const HIDDEN_NOTE = 'Hidden calendars are not shown here or copied to the Calendar app on this phone.';
