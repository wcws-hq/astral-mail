import { ApiError } from '@/core/errors';
import { civil } from './dates';
import {
  ALARM_PRESETS,
  alarmFromPreset,
  buildRsvpPayload,
  buildSavePayload,
  conflictFrom,
  describeAlarm,
  durationMinutes,
  eventRange,
  isValidEmail,
  modelFromView,
  moveStart,
  newAttendee,
  newEvent,
  parseDefaultReminder,
  presetOfAlarm,
  setAllDay,
  suggestStart,
  validateModel,
  type AlarmModel,
  type EventModel,
} from './event-model';
import { defaultRepeat } from './recurrence';

const DEFAULTS = {
  SOGoCalendarEventsDefaultClassification: 'PUBLIC',
  SOGoCalendarDefaultReminder: '-PT15M',
  SOGoDayStartTime: '08:00',
  SOGoDayEndTime: '18:00',
};
const NO_REMINDER = { ...DEFAULTS, SOGoCalendarDefaultReminder: 'NONE' };
const day = civil(2026, 11, 13);
const fresh = (changes: Partial<EventModel> = {}, defaults = DEFAULTS): EventModel => ({
  ...newEvent({ pid: 'personal', day, time: '09:00', defaults }),
  ...changes,
});

describe('event model', () => {
  it('reads default reminders', () => {
    expect(parseDefaultReminder('-PT15M')).toEqual({ quantity: 15, unit: 'MINUTES' });
    expect(parseDefaultReminder('-P1D')).toEqual({ quantity: 1, unit: 'DAYS' });
    expect(parseDefaultReminder('-PT2H')).toEqual({ quantity: 2, unit: 'HOURS' });
    expect(parseDefaultReminder('NONE')).toBeNull();
  });

  it('starts new events from preferences', () => {
    const event = fresh();
    expect(event.startDate).toBe('2026-11-13');
    expect(event.endTime).toBe('10:00');
    expect(event.alarm.enabled).toBe(true);
    expect(event.alarm.quantity).toBe(15);
    const late = newEvent({ pid: 'personal', day, time: '23:30', defaults: DEFAULTS });
    expect(late.endDate).toBe('2026-11-14');
    expect(late.endTime).toBe('00:30');
    const allDay = newEvent({ pid: 'personal', day, allDay: true, defaults: DEFAULTS });
    expect([allDay.startTime, allDay.endDate]).toEqual(['', '2026-11-13']);
  });

  it('suggests a start time', () => {
    expect(suggestStart({ isToday: true, nowMinutes: 9 * 60 + 10, dayStart: 480 })).toBe('09:30');
    expect(suggestStart({ isToday: true, nowMinutes: 9 * 60 + 30, dayStart: 480 })).toBe('10:00');
    expect(suggestStart({ isToday: true, nowMinutes: 23 * 60 + 50, dayStart: 480 })).toBe('23:00');
    expect(suggestStart({ isToday: false, nowMinutes: 600, dayStart: 480 })).toBe('08:00');
  });

  it('keeps the duration when the start moves', () => {
    const model = newEvent({ pid: 'p', day, time: '09:00', minutes: 90, defaults: DEFAULTS });
    const moved = moveStart(model, '2026-11-14', '23:00');
    expect(moved.endDate).toBe('2026-11-15');
    expect(moved.endTime).toBe('00:30');
  });

  it('keeps the end while the year of the start is typed digit by digit', () => {
    let model = newEvent({ pid: 'p', day, time: '09:00', minutes: 60, defaults: DEFAULTS });
    for (const typed of ['0002-11-13', '0020-11-13', '0202-11-13', '2027-11-13'])
      model = moveStart(model, typed, model.startTime);
    expect(model.endDate).toBe('2027-11-13');
    expect(model.endTime).toBe('10:00');
  });

  it('keeps the duration across a start time that is empty while it is typed', () => {
    const model = newEvent({ pid: 'p', day, time: '03:00', minutes: 60, defaults: DEFAULTS });
    const duration = durationMinutes(model);
    const halfTyped = moveStart(model, model.startDate, '', duration);
    expect(durationMinutes(halfTyped)).toBeNull();
    expect(halfTyped.endTime).toBe('04:00');
    const typed = moveStart(halfTyped, halfTyped.startDate, '14:30', duration);
    expect([typed.endDate, typed.endTime]).toEqual(['2026-11-13', '15:30']);
  });

  it('handles all-day switching', () => {
    const model = newEvent({ pid: 'p', day, time: '09:00', defaults: DEFAULTS });
    const allDay = setAllDay(model, true, DEFAULTS);
    expect(allDay.startTime).toBe('');
    expect(eventRange(allDay)).toEqual({ start: Date.UTC(2026, 10, 13) / 60000, end: Date.UTC(2026, 10, 14) / 60000 });
    const timed = setAllDay(allDay, false, DEFAULTS);
    expect(timed.startTime).toBe('08:00');
    expect(timed.endTime).toBe('09:00');
    expect(moveStart(allDay, '2026-11-20', '').endDate).toBe('2026-11-20');
  });

  it('builds an event payload with alarms, attendees and repeat', () => {
    const model = fresh({
      summary: ' Planning ',
      categories: ['Meeting'],
      attendees: [newAttendee({ name: 'Ann', email: 'ann@example.org' })],
      repeat: { ...defaultRepeat(), frequency: 'daily', end: 'count', count: 3 },
      isTransparent: true,
    });
    model.alarm = { ...model.alarm, action: 'email', organizer: 0, attendees: 1 };
    const payload = buildSavePayload(model, { ignoreConflicts: true });
    expect(payload.summary).toBe('Planning');
    expect(payload.startDate).toBe('2026-11-13');
    expect(payload.startTime).toBe('09:00');
    expect(payload.isAllDay).toBe(0);
    expect(payload.isTransparent).toBe(1);
    expect(payload.ignoreConflicts).toBe(1);
    expect(payload.destinationCalendar).toBe('personal');
    expect(payload.attendees).toEqual([
      { name: 'Ann', email: 'ann@example.org', role: 'req-participant', partstat: 'needs-action' },
    ]);
    expect(payload.alarm).toEqual({
      action: 'email',
      quantity: 15,
      unit: 'MINUTES',
      reference: 'BEFORE',
      relation: 'START',
      attendees: 1,
      organizer: 0,
    });
    expect(payload.repeat).toEqual({ frequency: 'daily', interval: 1, count: 3 });
    expect('status' in payload).toBe(false);
  });

  it('emails the organizer when an email alarm has no attendees', () => {
    const model = fresh();
    model.alarm = { ...model.alarm, action: 'email', organizer: 0, attendees: 1 };
    expect(buildSavePayload(model).alarm.organizer).toBe(1);
    expect(buildSavePayload(model).alarm.attendees).toBe(0);
    model.alarm.enabled = false;
    expect(buildSavePayload(model).alarm).toEqual({});
  });

  it('leaves the repeat out when saving one occurrence', () => {
    const model = fresh({ occurrenceId: 'occurence123', repeat: { ...defaultRepeat(), frequency: 'daily' } });
    expect('repeat' in buildSavePayload(model)).toBe(false);
  });

  it('parses an event view', () => {
    const model = modelFromView(
      {
        id: 'a.ics',
        pid: 'personal',
        calendar: 'Personal',
        component: 'vevent',
        summary: 'Lunch',
        isAllDay: 0,
        isEditable: 1,
        isErasable: 1,
        startDate: '2026-11-13T12:00+00:00',
        endDate: '2026-11-13T13:00+00:00',
        status: 'tentative',
        classification: 'private',
        categories: ['Meeting'],
        alarm: { action: 'display', quantity: '30', unit: 'MINUTES', reference: 'BEFORE', relation: 'START' },
        attendees: [{ name: 'Ann', email: 'ann@x.org', partstat: 'accepted', role: 'chair', uid: 'ann' }],
        organizer: { name: 'Me', email: 'me@x.org' },
        userHasRSVP: 1,
        reply: 3,
        attachUrls: [{ value: 'https://x.org' }],
        repeat: { frequency: 'daily', interval: 1 },
      } as Parameters<typeof modelFromView>[0],
      DEFAULTS,
    );
    expect(model.isNew).toBe(false);
    expect(model.startTime).toBe('12:00');
    expect(model.status).toBe('tentative');
    expect(model.classification).toBe('private');
    expect(model.alarm.quantity).toBe(30);
    expect(model.attendees[0]?.role).toBe('chair');
    expect(model.reply).toBe('tentative');
    expect(model.repeat.frequency).toBe('daily');
    expect(model.isEditable).toBe(true);
    expect(describeAlarm(model.alarm)).toBe('30 minutes before the start');
  });

  it('reads an all-day view without times', () => {
    const model = modelFromView(
      { id: 'h.ics', pid: 'p', isAllDay: 1, startDate: '2026-11-13T00:00+00:00', endDate: '2026-11-14T00:00+00:00' },
      DEFAULTS,
    );
    expect([model.startTime, model.endTime, model.endDate]).toEqual(['', '', '2026-11-14']);
    expect(model.alarm.enabled).toBe(false);
  });

  it('validates models', () => {
    const model = fresh({}, NO_REMINDER);
    expect(validateModel(model).summary).toBe('Give it a title.');
    model.summary = 'x';
    expect(validateModel(model)).toEqual({});
    model.endTime = '08:00';
    expect(validateModel(model).dates).toBeDefined();
    model.endTime = '10:00';
    model.attendees = [newAttendee({ email: 'bad address' })];
    expect(validateModel(model).attendees).toBeDefined();
    model.attendees = [];
    model.attachUrls = [{ value: 'javascript:alert(1)' }];
    expect(validateModel(model).urls).toBeDefined();
    model.attachUrls = [{ value: 'https://example.org/x' }];
    model.alarm = { ...model.alarm, enabled: true, quantity: -1 };
    expect(validateModel(model).alarm).toBeDefined();
    model.alarm.quantity = 5;
    model.repeat = { ...defaultRepeat(), frequency: 'daily', end: 'until', until: '2026-01-01' };
    expect(validateModel(model).repeat).toBeDefined();
  });

  it('builds replies', () => {
    const model = fresh({}, NO_REMINDER);
    expect(buildRsvpPayload(model, 'accepted')).toEqual({ reply: 1, classification: 'public', alarm: {} });
    expect(buildRsvpPayload(model, 'delegated', ' x@y.org ').delegatedTo).toBe('x@y.org');
    expect(buildRsvpPayload(model, 'declined').reply).toBe(2);
    expect(isValidEmail('a@b.co')).toBe(true);
    expect(isValidEmail('a@b')).toBe(false);
  });
});

describe('conflicts', () => {
  it('reads the details of a 409', () => {
    const details = { conflicts: [{ startDate: 'a', endDate: 'b' }], attendee_email: 'x@y.org' };
    expect(conflictFrom(new ApiError(409, 'request_failed', 'x', undefined, { message: details }))).toEqual(details);
    expect(conflictFrom(new ApiError(409, 'request_failed', 'x', undefined, { message: 'No room' }))).toEqual({
      reject: 'No room',
    });
    expect(conflictFrom(new ApiError(409, 'request_failed', 'Conflict'))).toEqual({ reject: 'Conflict' });
    expect(conflictFrom(new ApiError(500, 'request_failed', 'x'))).toBeNull();
    expect(conflictFrom(new Error('x'))).toBeNull();
  });
});

describe('alarm presets', () => {
  const base: AlarmModel = {
    enabled: false,
    action: 'display',
    quantity: 5,
    unit: 'MINUTES',
    reference: 'BEFORE',
    relation: 'START',
    attendees: 0,
    organizer: 0,
  };

  it('offers none, at time, 5/10/15/30 minutes, 1 and 2 hours, 1 and 2 days, 1 week', () => {
    expect(ALARM_PRESETS.map((preset) => preset.id)).toEqual([
      'none',
      'at-time',
      '5-minutes',
      '10-minutes',
      '15-minutes',
      '30-minutes',
      '1-hour',
      '2-hours',
      '1-day',
      '2-days',
      '1-week',
    ]);
  });

  it('builds the reminder of each choice in the largest whole unit', () => {
    expect(alarmFromPreset('none', { ...base, enabled: true }).enabled).toBe(false);
    expect(alarmFromPreset('at-time', base)).toMatchObject({ enabled: true, quantity: 0, unit: 'MINUTES' });
    expect(alarmFromPreset('30-minutes', base)).toMatchObject({ enabled: true, quantity: 30, unit: 'MINUTES' });
    expect(alarmFromPreset('2-hours', base)).toMatchObject({ quantity: 2, unit: 'HOURS' });
    expect(alarmFromPreset('2-days', base)).toMatchObject({ quantity: 2, unit: 'DAYS' });
    expect(alarmFromPreset('1-week', base)).toMatchObject({
      quantity: 1,
      unit: 'WEEKS',
      reference: 'BEFORE',
      relation: 'START',
    });
  });

  it('keeps the action when the choice changes', () => {
    expect(alarmFromPreset('1-hour', { ...base, action: 'email', organizer: 1 })).toMatchObject({
      action: 'email',
      organizer: 1,
    });
  });

  it('gives each choice back', () => {
    for (const { id } of ALARM_PRESETS) expect(presetOfAlarm(alarmFromPreset(id, base))).toBe(id);
  });

  it('recognises the same length in another unit', () => {
    expect(presetOfAlarm({ ...base, enabled: true, quantity: 60, unit: 'MINUTES' })).toBe('1-hour');
    expect(presetOfAlarm({ ...base, enabled: true, quantity: 24, unit: 'HOURS' })).toBe('1-day');
  });

  it('returns custom for any other reminder', () => {
    expect(presetOfAlarm({ ...base, enabled: true, quantity: 45 })).toBe('custom');
    expect(presetOfAlarm({ ...base, enabled: true, quantity: 15, reference: 'AFTER' })).toBe('custom');
    expect(presetOfAlarm({ ...base, enabled: true, quantity: 15, relation: 'END' })).toBe('custom');
    expect(presetOfAlarm({ ...base, enabled: true, quantity: 15, action: 'email' })).toBe('custom');
  });
});
