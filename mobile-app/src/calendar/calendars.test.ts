import { must } from '@/mail/test-support';
import {
  COLOR_PALETTE,
  activationPayload,
  allCalendars,
  calendarLinks,
  colorFor,
  contrastingText,
  defaultCalendarId,
  groupCalendars,
  normalizeColor,
  propertiesPayload,
  writableCalendars,
  type CalendarForm,
} from './calendars';

const response = {
  calendars: [
    {
      id: 'personal',
      name: 'Personal',
      color: '#8653ed',
      active: 1,
      owner: 'me@x.org',
      isWebCalendar: 0,
      acls: { objectCreator: 1, objectEraser: 1 },
      includeInFreeBusy: 1,
      showCalendarAlarms: 1,
      showCalendarTasks: 1,
      synchronize: 1,
      notifications: {
        notifyOnPersonalModifications: 0,
        notifyOnExternalModifications: 1,
        notifyUserOnPersonalModifications: 0,
      },
      urls: {
        calDavURL: 'https://h/SOGo/dav/me/Calendar/personal/',
        webDavICSURL: 'https://h/SOGo/dav/me/Calendar/personal.ics',
      },
    },
    {
      id: 'ann_shared',
      name: 'Shared',
      color: '#abc',
      active: 0,
      owner: 'ann@x.org',
      isWebCalendar: 0,
      acls: { objectCreator: 1, objectEraser: 0 },
      urls: { webDavICSURL: 'https://h/SOGo/dav/ann@x.org/Calendar/shared.ics' },
    },
    {
      id: 'web1',
      name: 'Holidays',
      active: 1,
      owner: 'me@x.org',
      isWebCalendar: 1,
      acls: { objectCreator: 0, objectEraser: 0 },
      urls: { webCalendarURL: 'https://h/h.ics' },
      reloadOnLogin: 1,
    },
  ],
};
const groups = groupCalendars(response, 'me@x.org');
const own = must(groups.own[0]);
const shared = must(groups.subscriptions[0]);
const web = must(groups.web[0]);

describe('calendars', () => {
  it('groups calendars and finds writable ones', () => {
    expect([groups.own.length, groups.subscriptions.length, groups.web.length]).toEqual([1, 1, 1]);
    expect(writableCalendars(groups).map((calendar) => calendar.id)).toEqual(['personal', 'ann_shared']);
    expect(allCalendars(groups).map((calendar) => calendar.id)).toEqual(['personal', 'ann_shared', 'web1']);
    expect(shared.color).toBe('#AABBCC');
    expect(own.urls.calDavURL).toBe('https://h/SOGo/dav/me/Calendar/personal/');
    expect(groupCalendars(null, 'me@x.org')).toEqual({ own: [], subscriptions: [], web: [] });
  });

  it('picks the calendar for new events', () => {
    expect(defaultCalendarId(groups, 'first')).toBe('personal');
    expect(defaultCalendarId(groups, 'selected')).toBe('personal');
    expect(defaultCalendarId({ own: [], subscriptions: [], web: [] }, 'personal')).toBe('personal');
  });

  it('builds the activation payload', () => {
    expect(activationPayload([own, shared])).toEqual({ personal: 1, ann_shared: 0 });
  });

  it('builds property payloads', () => {
    const form: CalendarForm = {
      name: ' Mine ',
      color: '#123456',
      includeInFreeBusy: true,
      showAlarms: false,
      showTasks: true,
      synchronize: true,
      reloadOnLogin: false,
      notifyPersonal: true,
      notifyExternal: false,
      notifyUser: true,
      notifiedUser: ' a@b.co ',
    };
    expect(propertiesPayload(form, own)).toEqual({
      name: 'Mine',
      color: '#123456',
      includeInFreeBusy: 1,
      showCalendarAlarms: 0,
      showCalendarTasks: 1,
      synchronize: 1,
      notifications: {
        notifyOnPersonalModifications: 1,
        notifyOnExternalModifications: 0,
        notifyUserOnPersonalModifications: 1,
      },
      notifiedUserOnPersonalModifications: 'a@b.co',
    });
    expect(propertiesPayload(form, web).reloadOnLogin).toBe(0);
    expect('synchronize' in propertiesPayload(form, web)).toBe(false);
  });

  it('lists the links of a calendar', () => {
    expect(calendarLinks(web)).toHaveLength(1);
    expect(calendarLinks(own).filter((link) => link.url)).toHaveLength(2);
  });

  it('normalises colours and picks readable text', () => {
    expect(normalizeColor('#fff')).toBe('#FFFFFF');
    expect(normalizeColor('red')).toBe('#AAAAAA');
    expect(contrastingText('#000000')).toBe('#ffffff');
    expect(contrastingText('#ffffff')).toBe('#1b1526');
    expect(COLOR_PALETTE.every((color) => normalizeColor(color) === color)).toBe(true);
  });

  it('colours an event by its calendar', () => {
    const byId = new Map(allCalendars(groups).map((calendar) => [calendar.id, calendar]));
    expect(colorFor(byId, 'personal')).toBe('#8653ED');
    expect(colorFor(byId, 'missing')).toBe('#AAAAAA');
  });
});
