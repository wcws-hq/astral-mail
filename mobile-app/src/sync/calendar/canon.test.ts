import { buildSavePayload, modelFromView, type AlarmModel, type EventView } from '@/calendar/event-model';
import { repeatToPayload } from '@/calendar/recurrence';
import { SyncError } from '../feature';
import {
  alarmFromMinutes,
  alarmMinutesOf,
  applyCanon,
  canonFromModel,
  modelForNewEvent,
  repeatToModel,
  type CanonEvent,
  type CanonRepeat,
} from './canon';

const DEFAULTS = { SOGoCalendarDefaultReminder: '-PT15M', SOGoCalendarEventsDefaultClassification: 'PUBLIC' };

const view = (over: Partial<EventView> = {}): EventView => ({
  pid: 'personal',
  id: 'a.ics',
  calendar: 'Personal',
  summary: 'Lunch',
  location: 'Cafe',
  comment: 'Bring notes',
  categories: ['Work'],
  classification: 'PRIVATE',
  priority: 5,
  status: 'tentative',
  isAllDay: 0,
  isTransparent: 0,
  attendees: [{ name: 'Ann', email: 'ann@example.com', role: 'req-participant', partstat: 'accepted' }],
  alarm: { action: 'display', quantity: 15, unit: 'MINUTES', reference: 'BEFORE', relation: 'START' },
  isEditable: 1,
  isErasable: 1,
  startDate: '2030-06-12T12:00:00+00:00',
  endDate: '2030-06-12T13:00:00+00:00',
  ...over,
});

const timed: CanonEvent = {
  title: 'Lunch',
  location: 'Cafe',
  notes: 'Bring notes',
  allDay: false,
  start: '2030-06-12T12:00',
  end: '2030-06-12T13:00',
  alarmMinutes: 15,
};

const alarm = (over: Partial<AlarmModel>): AlarmModel => ({
  enabled: true,
  action: 'display',
  quantity: 15,
  unit: 'MINUTES',
  reference: 'BEFORE',
  relation: 'START',
  attendees: 0,
  organizer: 0,
  ...over,
});

describe('alarms', () => {
  it('read as minutes before the start for every unit', () => {
    expect(alarmMinutesOf(alarm({}))).toBe(15);
    expect(alarmMinutesOf(alarm({ quantity: 2, unit: 'HOURS' }))).toBe(120);
    expect(alarmMinutesOf(alarm({ quantity: 1, unit: 'DAYS' }))).toBe(1440);
    expect(alarmMinutesOf(alarm({ quantity: 1, unit: 'WEEKS' }))).toBe(10_080);
    expect(alarmMinutesOf(alarm({ quantity: 0 }))).toBe(0);
    expect(alarmMinutesOf(alarm({ enabled: false }))).toBeNull();
  });

  it('read as none when they are not a plain reminder before the start', () => {
    expect(alarmMinutesOf(alarm({ action: 'email' }))).toBeNull();
    expect(alarmMinutesOf(alarm({ reference: 'AFTER' }))).toBeNull();
    expect(alarmMinutesOf(alarm({ relation: 'END' }))).toBeNull();
  });

  it('are written with the largest unit that divides evenly', () => {
    const write = (minutes: number | null) => {
      const result = alarmFromMinutes(minutes, alarm({ enabled: false }));
      return result.enabled ? [result.quantity, result.unit] : null;
    };
    expect(write(0)).toEqual([0, 'MINUTES']);
    expect(write(5)).toEqual([5, 'MINUTES']);
    expect(write(90)).toEqual([90, 'MINUTES']);
    expect(write(120)).toEqual([2, 'HOURS']);
    expect(write(1440)).toEqual([1, 'DAYS']);
    expect(write(2880)).toEqual([2, 'DAYS']);
    expect(write(10_080)).toEqual([1, 'WEEKS']);
    expect(write(null)).toBeNull();
  });

  it('survive a round trip through the model', () => {
    for (const minutes of [0, 1, 5, 10, 45, 60, 90, 1440, 4320, 10_080, 20_160]) {
      expect(alarmMinutesOf(alarmFromMinutes(minutes, alarm({ enabled: false })))).toBe(minutes);
    }
  });
});

describe('canonFromModel', () => {
  it('reads a timed event', () => {
    expect(canonFromModel(modelFromView(view(), DEFAULTS))).toEqual(timed);
  });

  it('reads an all-day event with its last day', () => {
    const item = canonFromModel(
      modelFromView(
        view({
          isAllDay: 1,
          startDate: '2030-06-12T00:00:00+00:00',
          endDate: '2030-06-14T00:00:00+00:00',
          alarm: null,
        }),
        DEFAULTS,
      ),
    );
    expect(item).toMatchObject({ allDay: true, start: '2030-06-12', end: '2030-06-14', alarmMinutes: null });
  });

  it('refuses an event without a usable date', () => {
    expect(() => canonFromModel(modelFromView(view({ startDate: undefined }), DEFAULTS))).toThrow(SyncError);
  });
});

describe('applyCanon', () => {
  it('changes only the canonical fields and keeps everything else of the server record', () => {
    const current = modelFromView(view(), DEFAULTS);
    const next = applyCanon(current, {
      ...timed,
      title: ' Dinner ',
      location: ' Pub ',
      notes: 'x',
      start: '2030-06-13T18:00',
      end: '2030-06-13T19:30',
    });
    expect(next).toMatchObject({
      summary: 'Dinner',
      location: 'Pub',
      comment: 'x',
      startDate: '2030-06-13',
      startTime: '18:00',
      endDate: '2030-06-13',
      endTime: '19:30',
    });
    expect(next.isTransparent).toBe(false);
    expect(next.attendees).toEqual(current.attendees);
    expect(next.categories).toEqual(['Work']);
    expect(next.classification).toBe('private');
    expect(next.priority).toBe(5);
    expect(next.status).toBe('tentative');
    const payload = buildSavePayload(next);
    expect(payload.attendees).toHaveLength(1);
    expect(payload.status).toBe('tentative');
    expect(payload.categories).toEqual(['Work']);
  });

  it('never asks the server to email attendees', () => {
    const current = modelFromView(view({ sendAppointmentNotifications: 1 }), DEFAULTS);
    expect(current.sendAppointmentNotifications).toBe(1);
    expect(buildSavePayload(applyCanon(current, timed)).sendAppointmentNotifications).toBe(0);
  });

  it('leaves an alarm the canonical form cannot express alone, and replaces it when the phone changes it', () => {
    const emailAlarm = view({
      alarm: { action: 'email', quantity: 1, unit: 'DAYS', reference: 'BEFORE', relation: 'START' },
    });
    const kept = applyCanon(modelFromView(emailAlarm, DEFAULTS), { ...timed, alarmMinutes: null });
    expect(kept.alarm).toMatchObject({ enabled: true, action: 'email', quantity: 1, unit: 'DAYS' });
    const replaced = applyCanon(modelFromView(emailAlarm, DEFAULTS), { ...timed, alarmMinutes: 30 });
    expect(replaced.alarm).toMatchObject({ enabled: true, action: 'display', quantity: 30, unit: 'MINUTES' });
  });

  it('keeps the alarm unchanged when the phone agrees, and removes it for none', () => {
    const current = modelFromView(view(), DEFAULTS);
    expect(applyCanon(current, timed).alarm).toEqual(current.alarm);
    expect(applyCanon(current, { ...timed, alarmMinutes: null }).alarm.enabled).toBe(false);
  });

  it('turns an event into an all-day event and back', () => {
    const current = modelFromView(view(), DEFAULTS);
    const allDay = applyCanon(current, { ...timed, allDay: true, start: '2030-06-12', end: '2030-06-13' });
    expect(buildSavePayload(allDay)).toMatchObject({
      isAllDay: 1,
      startDate: '2030-06-12',
      startTime: '',
      endDate: '2030-06-13',
      endTime: '',
    });
    const back = applyCanon(allDay, timed);
    expect(buildSavePayload(back)).toMatchObject({ isAllDay: 0, startTime: '12:00', endTime: '13:00' });
  });
});

describe('modelForNewEvent', () => {
  it('overrides the default reminder and classification only where the event says so', () => {
    const none = modelForNewEvent('personal', { ...timed, alarmMinutes: null }, DEFAULTS);
    expect(none.alarm.enabled).toBe(false);
    expect(none.isNew).toBe(true);
    expect(none.classification).toBe('public');
    expect(none.calendar).toBe('personal');
    const same = modelForNewEvent('personal', timed, DEFAULTS);
    expect(same.alarm).toMatchObject({ enabled: true, quantity: 15, unit: 'MINUTES' });
  });

  it('refuses an event without a date', () => {
    expect(() => modelForNewEvent('personal', { ...timed, start: 'later', end: 'later' }, DEFAULTS)).toThrow(SyncError);
  });
});

describe('repeat to the server model', () => {
  const base: CanonRepeat = { frequency: 'daily', interval: 1, days: [], monthDays: [], count: null, until: null };
  const payload = (repeat: CanonRepeat) => repeatToPayload(repeatToModel(repeat));

  it('writes daily, weekly, monthly and yearly rules with interval, weekdays, month days, count and end day', () => {
    expect(payload(base)).toEqual({ frequency: 'daily', interval: 1 });
    expect(payload({ ...base, interval: 3, count: 5 })).toEqual({ frequency: 'daily', interval: 3, count: 5 });
    expect(payload({ ...base, frequency: 'weekly', days: ['MO', 'WE'], until: '2030-12-31' })).toEqual({
      frequency: 'weekly',
      interval: 1,
      days: [{ day: 'MO' }, { day: 'WE' }],
      until: '2030-12-31',
    });
    expect(payload({ ...base, frequency: 'monthly', monthDays: [1, 15] })).toEqual({
      frequency: 'monthly',
      interval: 1,
      monthdays: [1, 15],
    });
    expect(payload({ ...base, frequency: 'monthly' })).toEqual({ frequency: 'monthly', interval: 1 });
    expect(payload({ ...base, frequency: 'yearly', interval: 2 })).toEqual({ frequency: 'yearly', interval: 2 });
  });

  it('sends a repeat only with a new event, not with one occurrence of an existing event', () => {
    const created = modelForNewEvent(
      'personal',
      { ...timed, repeat: { ...base, frequency: 'weekly', days: ['WE'] } },
      DEFAULTS,
    );
    expect(buildSavePayload(created).repeat).toEqual({ frequency: 'weekly', interval: 1, days: [{ day: 'WE' }] });
    const occurrence = modelFromView(view({ occurrenceId: 'occurence1' }), DEFAULTS);
    expect(buildSavePayload(applyCanon(occurrence, { ...timed, repeat: base })).repeat).toBeUndefined();
  });
});
