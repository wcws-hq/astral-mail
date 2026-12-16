import { must } from '@/mail/test-support';
import { calendarSections, formFromCalendar, removedMessage } from './calendars-model';
import { groups } from './fixtures';

describe('calendar sections', () => {
  const sections = calendarSections(groups);

  it('groups the calendars under their titles', () => {
    expect(sections.map((section) => [section.title, section.rows.map((row) => row.name)])).toEqual([
      ['My calendars', ['Personal', 'Work']],
      ['Shared with me', ['Team']],
      ['Subscribed', ['Holidays']],
    ]);
  });

  it('says who shares a calendar and what can be done with each row', () => {
    const rows = sections.flatMap((section) => section.rows);
    const row = (name: string) => must(rows.find((item) => item.name === name));
    expect(row('Team')).toMatchObject({
      note: 'Shared by ann@example.org',
      editable: false,
      removeLabel: 'Unsubscribe',
      active: false,
    });
    expect(row('Personal')).toMatchObject({ note: '', editable: true, removeLabel: null });
    expect(row('Work')).toMatchObject({ editable: true, removeLabel: 'Delete calendar' });
    expect(row('Holidays')).toMatchObject({ editable: true, removeLabel: 'Delete calendar' });
  });

  it('leaves out groups without calendars and handles no data', () => {
    expect(calendarSections({ own: groups.own, subscriptions: [], web: [] })).toHaveLength(1);
    expect(calendarSections(undefined)).toEqual([]);
  });

  it('keeps the other properties when a name or color changes', () => {
    const form = formFromCalendar(groups.own[0]!, { name: 'Home', color: '#2EAE82' });
    expect(form).toMatchObject({ name: 'Home', color: '#2EAE82', includeInFreeBusy: false, synchronize: false });
  });

  it('words what happened after a removal', () => {
    expect(removedMessage({ name: 'Team', removeLabel: 'Unsubscribe' })).toBe('Unsubscribed from Team');
    expect(removedMessage({ name: 'Work', removeLabel: 'Delete calendar' })).toBe('Work deleted');
  });
});
