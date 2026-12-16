import { AGENDA_FILTERS, calendarSettingsFrom } from './settings';

describe('calendarSettingsFrom', () => {
  it('has sane values when the preferences are empty', () => {
    const settings = calendarSettingsFrom({ defaults: {}, settings: {} });
    expect(settings.timeZone).not.toBe('');
    expect(settings.firstDay).toBe(0);
    expect(settings.weekdays).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(settings.weekRules).toEqual({ firstDayOfWeek: 0, firstWeekOfYear: 'January1' });
    expect([settings.dayStart, settings.dayEnd]).toEqual([480, 1080]);
    expect(settings.language).toBe('en');
    expect(settings.defaultCalendarPreference).toBe('selected');
    expect(settings.categories).toEqual([]);
    expect(settings.categoryColors).toEqual({});
    expect(settings.agendaFilter).toBe('view_next7');
    expect(settings.defaults).toEqual({});
  });

  it('reads the SOGo preferences', () => {
    const defaults = {
      SOGoTimeZone: 'Europe/Berlin',
      SOGoFirstDayOfWeek: 1,
      SOGoCalendarWeekdays: ['MO', 'TU', 'WE', 'TH', 'FR'],
      SOGoFirstWeekOfYear: 'First4DayWeek',
      SOGoDayStartTime: '07:30',
      SOGoDayEndTime: '19:00',
      SOGoLanguage: 'German',
      SOGoDefaultCalendar: 'first',
      SOGoCalendarCategories: ['Work', 'Home'],
      SOGoCalendarCategoriesColors: { Work: '#ff0000' },
    };
    const settings = calendarSettingsFrom({
      defaults,
      settings: { Calendar: { EventsFilterState: 'view_thismonth' } },
    });
    expect(settings.timeZone).toBe('Europe/Berlin');
    expect(settings.firstDay).toBe(1);
    expect(settings.weekdays).toEqual([1, 2, 3, 4, 5]);
    expect(settings.weekRules).toEqual({ firstDayOfWeek: 1, firstWeekOfYear: 'First4DayWeek' });
    expect([settings.dayStart, settings.dayEnd]).toEqual([450, 1140]);
    expect(settings.language).toBe('de');
    expect(settings.defaultCalendarPreference).toBe('first');
    expect(settings.categories).toEqual(['Work', 'Home']);
    expect(settings.categoryColors).toEqual({ Work: '#ff0000' });
    expect(settings.agendaFilter).toBe('view_thismonth');
    expect(settings.defaults).toBe(defaults);
  });

  it('falls back from invalid times and an unknown agenda filter', () => {
    const settings = calendarSettingsFrom({
      defaults: { SOGoDayStartTime: 'soon', SOGoDayEndTime: '' },
      settings: { Calendar: { EventsFilterState: 'nonsense' } },
    });
    expect([settings.dayStart, settings.dayEnd]).toEqual([480, 1080]);
    expect(settings.agendaFilter).toBe('view_next7');
    expect(AGENDA_FILTERS.map((filter) => filter.id)).toContain('view_next7');
  });
});
