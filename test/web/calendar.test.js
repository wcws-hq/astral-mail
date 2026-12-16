import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { civil, dayKey, isoDay, parseDay, beginOfWeek, monthGrid, visibleWeekdays, weekNumber, wallMinutes, parseViewDate, addMonths } from '../../web/js/views/calendar/dates.js';

describe('dates', () => {
  it('parses and formats civil dates', () => {
    assert.equal(dayKey(parseDay('2026-11-13T10:00+00:00')), '20261113');
    assert.equal(isoDay(parseDay('20261113')), '2026-11-13');
    assert.equal(parseDay('2026-02-30'), null);
    assert.equal(parseDay('nope'), null);
  });
  it('keeps a year below 1000 as written, as a date field reports it while the year is typed', () => {
    assert.equal(isoDay(civil(2, 11, 18)), '0002-11-18');
    assert.equal(isoDay(parseDay('0020-11-18')), '0020-11-18');
    assert.equal(dayKey(parseDay('0202-11-18')), '02021118');
    assert.equal(isoDay(civil(2026, 14, 1)), '2027-02-01');
  });
  it('clamps month arithmetic', () => {
    assert.equal(isoDay(addMonths(civil(2026, 1, 31), 1)), '2026-02-28');
  });
  it('wall minutes follow the zone', () => {
    const epoch = Date.UTC(2026, 10, 13, 15, 0) / 1000;
    assert.equal(wallMinutes(epoch, 'UTC'), Date.UTC(2026, 10, 13, 15, 0) / 60000);
    assert.equal(wallMinutes(epoch, 'Asia/Tokyo'), Date.UTC(2026, 10, 14, 0, 0) / 60000);
  });
  it('parses view dates in the user zone', () => {
    const parsed = parseViewDate('2026-11-13T10:30+00:00');
    assert.equal(isoDay(parsed.date), '2026-11-13');
    assert.equal(parsed.time, '10:30');
  });
});

describe('week and month grids', () => {
  it('starts weeks on the chosen day', () => {
    assert.equal(isoDay(beginOfWeek(civil(2026, 11, 13), 0)), '2026-11-08');
    assert.equal(isoDay(beginOfWeek(civil(2026, 11, 13), 1)), '2026-11-09');
    assert.equal(isoDay(beginOfWeek(civil(2026, 11, 15), 1)), '2026-11-09');
  });
  it('builds month grids with whole weeks', () => {
    const sunday = monthGrid(civil(2026, 11, 13), 0);
    assert.equal(sunday.length, 5);
    assert.equal(isoDay(sunday[0][0]), '2026-11-01');
    assert.equal(isoDay(sunday[4][6]), '2026-12-05');
    const monday = monthGrid(civil(2026, 11, 13), 1);
    assert.equal(isoDay(monday[0][0]), '2026-10-26');
    assert.equal(monday.length, 6);
    assert.equal(isoDay(monday[5][0]), '2026-11-30');
    for (const week of monday) assert.equal(week.length, 7);
    assert.equal(monthGrid(civil(2026, 2, 1), 1).length, 5);
    assert.equal(monthGrid(civil(2026, 2, 1), 0).length, 4);
  });
  it('honours the visible weekdays preference', () => {
    assert.deepEqual(visibleWeekdays(['MO', 'TU', 'WE', 'TH', 'FR'], 1), [1, 2, 3, 4, 5]);
    assert.deepEqual(visibleWeekdays(['MO', 'FR', 'SU'], 0), [0, 1, 5]);
    assert.deepEqual(visibleWeekdays([], 1), [1, 2, 3, 4, 5, 6, 0]);
  });
  it('numbers weeks by SOGo first-week-of-year rules', () => {
    const rules = (firstWeekOfYear, firstDayOfWeek = 1) => ({ firstDayOfWeek, firstWeekOfYear });
    const monday = civil(2026, 11, 9);
    assert.equal(weekNumber(monday, rules('First4DayWeek')), 46);
    assert.equal(weekNumber(civil(2026, 1, 5), rules('First4DayWeek')), 2);
    assert.equal(weekNumber(civil(2025, 12, 29), rules('First4DayWeek')), 1);
    assert.equal(weekNumber(civil(2025, 12, 29), rules('January1')), 1);
    assert.equal(weekNumber(civil(2026, 1, 5), rules('January1')), 2);
    assert.equal(weekNumber(civil(2026, 1, 5), rules('FirstFullWeek')), 1);
    assert.equal(weekNumber(civil(2025, 12, 29), rules('FirstFullWeek')), 52);
  });
});

import { defaultRepeat, describeRepeat, repeatFromView, repeatToPayload, validateRepeat } from '../../web/js/views/calendar/recurrence.js';

describe('recurrence', () => {
  it('builds no payload when the event does not repeat', () => {
    assert.equal(repeatToPayload(defaultRepeat()), undefined);
  });
  it('builds a weekly rule with days and an end', () => {
    const repeat = { ...defaultRepeat(), frequency: 'weekly', interval: 2, days: ['FR', 'MO'], end: 'count', count: 6 };
    assert.deepEqual(repeatToPayload(repeat), { frequency: 'weekly', interval: 2, days: [{ day: 'MO' }, { day: 'FR' }], count: 6 });
  });
  it('builds monthly rules by day of month and by weekday position', () => {
    const base = { ...defaultRepeat(), frequency: 'monthly' };
    assert.deepEqual(repeatToPayload({ ...base, monthMode: 'same' }), { frequency: 'monthly', interval: 1 });
    assert.deepEqual(repeatToPayload({ ...base, monthMode: 'bymonthday', monthdays: [15, 1] }), { frequency: 'monthly', interval: 1, monthdays: [1, 15] });
    assert.deepEqual(repeatToPayload({ ...base, monthMode: 'byday', monthOccurrence: '-1', monthDay: 'FR' }), { frequency: 'monthly', interval: 1, days: [{ day: 'FR', occurrence: '-1' }] });
    assert.deepEqual(repeatToPayload({ ...base, monthMode: 'byday', monthOccurrence: '-1', monthDay: 'relative' }), { frequency: 'monthly', interval: 1, monthdays: [-1] });
  });
  it('builds yearly rules and an until date', () => {
    const repeat = { ...defaultRepeat(), frequency: 'yearly', months: [12, 3], yearByDay: true, monthOccurrence: '2', monthDay: 'TU', end: 'until', until: '2030-01-31' };
    assert.deepEqual(repeatToPayload(repeat), {
      frequency: 'yearly',
      interval: 1,
      months: [3, 12],
      days: [{ day: 'TU', occurrence: '2' }],
      until: '2030-01-31',
    });
  });
  it('sends only dates for custom repeats', () => {
    const repeat = { ...defaultRepeat(), frequency: 'custom', dates: [{ date: '2026-12-01', time: '09:00' }] };
    assert.deepEqual(repeatToPayload(repeat), { frequency: 'custom', dates: [{ date: '2026-12-01', time: '09:00' }] });
  });
  it('reads SOGo view data back into the editor model', () => {
    const weekly = repeatFromView({ frequency: 'weekly', interval: 2, days: [{ day: 'MO' }, { day: 'WE' }], count: 4 });
    assert.equal(weekly.frequency, 'weekly');
    assert.deepEqual(weekly.days, ['MO', 'WE']);
    assert.equal(weekly.end, 'count');
    const monthly = repeatFromView({ frequency: 'monthly', interval: 1, days: [{ day: 'FR', occurrence: -1 }], until: '2027-05-04T23:59+00:00' });
    assert.equal(monthly.monthMode, 'byday');
    assert.equal(monthly.monthOccurrence, '-1');
    assert.equal(monthly.until, '2027-05-04');
    assert.equal(monthly.end, 'until');
    const custom = repeatFromView({ dates: ['2026-12-01T09:30+00:00'] });
    assert.deepEqual(custom.dates, [{ date: '2026-12-01', time: '09:30' }]);
    assert.equal(repeatFromView(undefined).frequency, 'never');
  });
  it('round-trips through view and payload', () => {
    const payload = { frequency: 'monthly', interval: 3, monthdays: [5, 20], count: 8 };
    assert.deepEqual(repeatToPayload(repeatFromView(payload)), payload);
  });
  it('validates repeats', () => {
    const base = { ...defaultRepeat(), frequency: 'monthly', monthMode: 'bymonthday' };
    assert.equal(validateRepeat(base, '2026-11-13').length, 1);
    assert.equal(validateRepeat({ ...defaultRepeat(), frequency: 'daily', end: 'until', until: '2026-11-01' }, '2026-11-13').length, 1);
    assert.equal(validateRepeat({ ...defaultRepeat(), frequency: 'daily', end: 'until', until: '2026-11-20' }, '2026-11-13').length, 0);
    assert.equal(validateRepeat({ ...defaultRepeat(), frequency: 'custom' }, '').length, 1);
    assert.equal(validateRepeat({ ...defaultRepeat(), frequency: 'daily', end: 'count', count: 0 }, '').length, 1);
  });
  it('describes rules in words', () => {
    assert.equal(describeRepeat(defaultRepeat()), 'Does not repeat');
    assert.equal(describeRepeat({ ...defaultRepeat(), frequency: 'weekly', interval: 2, days: ['MO', 'FR'], end: 'count', count: 10 }), 'Every 2 weeks on Monday and Friday, 10 times');
    assert.equal(describeRepeat({ ...defaultRepeat(), frequency: 'monthly', monthMode: 'byday', monthOccurrence: '-1', monthDay: 'FR' }), 'Every month on the last Friday');
    assert.equal(describeRepeat({ ...defaultRepeat(), frequency: 'yearly', months: [3, 9], end: 'until', until: '2030-01-01' }), 'Every year in March and September, until 2030-01-01');
  });
});

import {
  buildRsvpPayload,
  buildSavePayload,
  describeAlarm,
  durationMinutes,
  eventRange,
  isValidEmail,
  markCompleted,
  modelFromView,
  moveStart,
  newAttendee,
  newEvent,
  newTask,
  parseDefaultReminder,
  setAllDay,
  suggestStart,
  validateModel,
} from '../../web/js/views/calendar/event-model.js';

const DEFAULTS = { SOGoCalendarEventsDefaultClassification: 'PUBLIC', SOGoCalendarTasksDefaultClassification: 'CONFIDENTIAL', SOGoCalendarDefaultReminder: '-PT15M', SOGoDayStartTime: '08:00', SOGoDayEndTime: '18:00' };

describe('event model', () => {
  it('reads default reminders', () => {
    assert.deepEqual(parseDefaultReminder('-PT15M'), { quantity: 15, unit: 'MINUTES' });
    assert.deepEqual(parseDefaultReminder('-P1D'), { quantity: 1, unit: 'DAYS' });
    assert.deepEqual(parseDefaultReminder('-PT2H'), { quantity: 2, unit: 'HOURS' });
    assert.equal(parseDefaultReminder('NONE'), null);
  });
  it('starts new items from preferences', () => {
    const event = newEvent({ pid: 'personal', day: civil(2026, 11, 13), time: '09:00', defaults: DEFAULTS });
    assert.equal(event.startDate, '2026-11-13');
    assert.equal(event.endTime, '10:00');
    assert.equal(event.alarm.enabled, true);
    assert.equal(event.alarm.quantity, 15);
    assert.equal(newTask({ pid: 'personal', defaults: DEFAULTS }).classification, 'confidential');
    const late = newEvent({ pid: 'personal', day: civil(2026, 11, 13), time: '23:30', defaults: DEFAULTS });
    assert.equal(late.endDate, '2026-11-14');
    assert.equal(late.endTime, '00:30');
  });
  it('suggests a start time', () => {
    assert.equal(suggestStart({ isToday: true, nowMinutes: 9 * 60 + 10, dayStart: 480 }), '09:30');
    assert.equal(suggestStart({ isToday: true, nowMinutes: 9 * 60 + 30, dayStart: 480 }), '10:00');
    assert.equal(suggestStart({ isToday: true, nowMinutes: 23 * 60 + 50, dayStart: 480 }), '23:00');
    assert.equal(suggestStart({ isToday: false, nowMinutes: 600, dayStart: 480 }), '08:00');
  });
  it('keeps the duration when the start moves', () => {
    const model = newEvent({ pid: 'p', day: civil(2026, 11, 13), time: '09:00', minutes: 90, defaults: DEFAULTS });
    const moved = moveStart(model, '2026-11-14', '23:00');
    assert.equal(moved.endDate, '2026-11-15');
    assert.equal(moved.endTime, '00:30');
  });
  it('keeps the end while the year of the start is typed digit by digit', () => {
    let model = newEvent({ pid: 'p', day: civil(2026, 11, 13), time: '09:00', minutes: 60, defaults: DEFAULTS });
    for (const typed of ['0002-11-13', '0020-11-13', '0202-11-13', '2027-11-13']) model = moveStart(model, typed, model.startTime);
    assert.equal(model.endDate, '2027-11-13');
    assert.equal(model.endTime, '10:00');
  });
  it('keeps the duration across a start time that is empty while it is typed', () => {
    const model = newEvent({ pid: 'p', day: civil(2026, 11, 13), time: '03:00', minutes: 60, defaults: DEFAULTS });
    const duration = durationMinutes(model);
    const halfTyped = moveStart(model, model.startDate, '', duration);
    assert.equal(durationMinutes(halfTyped), null);
    assert.equal(halfTyped.endTime, '04:00');
    const typed = moveStart(halfTyped, halfTyped.startDate, '14:30', duration);
    assert.deepEqual([typed.endDate, typed.endTime], ['2026-11-13', '15:30']);
  });
  it('handles all-day switching', () => {
    const model = newEvent({ pid: 'p', day: civil(2026, 11, 13), time: '09:00', defaults: DEFAULTS });
    const allDay = setAllDay(model, true, DEFAULTS);
    assert.equal(allDay.startTime, '');
    assert.deepEqual(eventRange(allDay), { start: Date.UTC(2026, 10, 13) / 60000, end: Date.UTC(2026, 10, 14) / 60000 });
    const timed = setAllDay(allDay, false, DEFAULTS);
    assert.equal(timed.startTime, '08:00');
    assert.equal(timed.endTime, '09:00');
    const moved = moveStart(allDay, '2026-11-20', '');
    assert.equal(moved.endDate, '2026-11-20');
  });
  it('builds an event payload with alarms, attendees and repeat', () => {
    const model = newEvent({ pid: 'personal', day: civil(2026, 11, 13), time: '09:00', defaults: DEFAULTS });
    model.summary = ' Planning ';
    model.categories = ['Meeting'];
    model.attendees = [newAttendee({ name: 'Ann', email: 'ann@example.org' })];
    model.alarm = { ...model.alarm, action: 'email', organizer: 0, attendees: 1 };
    model.repeat = { ...defaultRepeat(), frequency: 'daily', end: 'count', count: 3 };
    model.isTransparent = true;
    const payload = buildSavePayload(model, { ignoreConflicts: true });
    assert.equal(payload.summary, 'Planning');
    assert.equal(payload.startDate, '2026-11-13');
    assert.equal(payload.startTime, '09:00');
    assert.equal(payload.isAllDay, 0);
    assert.equal(payload.isTransparent, 1);
    assert.equal(payload.ignoreConflicts, 1);
    assert.equal(payload.destinationCalendar, 'personal');
    assert.deepEqual(payload.attendees, [{ name: 'Ann', email: 'ann@example.org', role: 'req-participant', partstat: 'needs-action' }]);
    assert.deepEqual(payload.alarm, { action: 'email', quantity: 15, unit: 'MINUTES', reference: 'BEFORE', relation: 'START', attendees: 1, organizer: 0 });
    assert.deepEqual(payload.repeat, { frequency: 'daily', interval: 1, count: 3 });
    assert.equal('status' in payload, false);
  });
  it('emails the organizer when an email alarm has no attendees', () => {
    const model = newEvent({ pid: 'p', day: civil(2026, 11, 13), defaults: DEFAULTS });
    model.alarm = { ...model.alarm, action: 'email', organizer: 0, attendees: 1 };
    assert.equal(buildSavePayload(model).alarm.organizer, 1);
    assert.equal(buildSavePayload(model).alarm.attendees, 0);
    model.alarm.enabled = false;
    assert.deepEqual(buildSavePayload(model).alarm, {});
  });
  it('leaves the repeat out when saving one occurrence', () => {
    const model = newEvent({ pid: 'p', day: civil(2026, 11, 13), defaults: DEFAULTS });
    model.occurrenceId = 'occurence123';
    model.repeat = { ...defaultRepeat(), frequency: 'daily' };
    assert.equal('repeat' in buildSavePayload(model), false);
  });
  it('builds a task payload with optional dates', () => {
    const task = newTask({ pid: 'personal', defaults: DEFAULTS });
    task.summary = 'Pay rent';
    task.dueDate = '2026-11-30';
    task.status = 'completed';
    task.completedDate = '2026-11-13';
    task.percentComplete = 100;
    const payload = buildSavePayload(task);
    assert.equal(payload.dueDate, '2026-11-30');
    assert.equal(payload.dueTime, '');
    assert.equal(payload.startDate, '');
    assert.equal(payload.completedDate, '2026-11-13');
    assert.equal(payload.status, 'completed');
    assert.equal(payload.percentComplete, 100);
    assert.deepEqual(markCompleted(task, '2026-12-01').completedDate, '2026-12-01');
  });
  it('parses an event view', () => {
    const model = modelFromView(
      {
        id: 'a.ics', pid: 'personal', calendar: 'Personal', component: 'vevent', summary: 'Lunch', isAllDay: 0, isEditable: 1, isErasable: 1,
        startDate: '2026-11-13T12:00+00:00', endDate: '2026-11-13T13:00+00:00', status: 'tentative', classification: 'private', categories: ['Meeting'],
        alarm: { action: 'display', quantity: '30', unit: 'MINUTES', reference: 'BEFORE', relation: 'START' },
        attendees: [{ name: 'Ann', email: 'ann@x.org', partstat: 'accepted', role: 'chair', uid: 'ann' }],
        organizer: { name: 'Me', email: 'me@x.org' }, userHasRSVP: 1, reply: 3, attachUrls: [{ value: 'https://x.org' }],
        repeat: { frequency: 'daily', interval: 1 },
      },
      DEFAULTS,
    );
    assert.equal(model.kind, 'event');
    assert.equal(model.startTime, '12:00');
    assert.equal(model.status, 'tentative');
    assert.equal(model.classification, 'private');
    assert.equal(model.alarm.quantity, 30);
    assert.equal(model.attendees[0].role, 'chair');
    assert.equal(model.reply, 'tentative');
    assert.equal(model.repeat.frequency, 'daily');
    assert.equal(describeAlarm(model.alarm), '30 minutes before the start');
  });
  it('parses a task view with date-only due dates', () => {
    const model = modelFromView({ id: 't.ics', pid: 'personal', component: 'vtodo', summary: 'T', dueDate: '2026-11-30T00:00+00:00', percentComplete: 40, status: 'in-process' }, DEFAULTS);
    assert.equal(model.kind, 'task');
    assert.equal(model.dueDate, '2026-11-30');
    assert.equal(model.dueTime, '');
    assert.equal(model.percentComplete, 40);
  });
  it('validates models', () => {
    const model = newEvent({ pid: 'p', day: civil(2026, 11, 13), defaults: DEFAULTS });
    assert.equal(validateModel(model).summary, 'Give it a title.');
    model.summary = 'x';
    assert.deepEqual(validateModel(model), {});
    model.endTime = '08:00';
    assert.ok(validateModel(model).dates);
    model.endTime = '10:00';
    model.attendees = [newAttendee({ email: 'bad address' })];
    assert.ok(validateModel(model).attendees);
    model.attendees = [];
    model.attachUrls = [{ value: 'javascript:alert(1)' }];
    assert.ok(validateModel(model).urls);
    model.attachUrls = [{ value: 'https://example.org/x' }];
    model.alarm.quantity = -1;
    assert.ok(validateModel(model).alarm);
    model.alarm.quantity = 5;
    model.repeat = { ...defaultRepeat(), frequency: 'daily', end: 'until', until: '2026-01-01' };
    assert.ok(validateModel(model).repeat);
  });
  it('validates tasks', () => {
    const task = newTask({ pid: 'p', defaults: { ...DEFAULTS, SOGoCalendarDefaultReminder: 'NONE' } });
    task.summary = 'x';
    task.startDate = '2026-11-10';
    task.dueDate = '2026-11-09';
    assert.ok(validateModel(task).dates);
    task.dueDate = '2026-11-12';
    task.alarm = { ...task.alarm, enabled: true, relation: 'END' };
    assert.deepEqual(validateModel(task), {});
    task.dueDate = '';
    assert.ok(validateModel(task).alarm);
    task.alarm.relation = 'START';
    task.percentComplete = 150;
    assert.ok(validateModel(task).percent);
  });
  it('builds replies', () => {
    const model = newEvent({ pid: 'p', day: civil(2026, 11, 13), defaults: { ...DEFAULTS, SOGoCalendarDefaultReminder: 'NONE' } });
    assert.deepEqual(buildRsvpPayload(model, 'accepted'), { reply: 1, classification: 'public', alarm: {} });
    assert.equal(buildRsvpPayload(model, 'delegated', ' x@y.org ').delegatedTo, 'x@y.org');
    assert.equal(buildRsvpPayload(model, 'declined').reply, 2);
    assert.equal(isValidEmail('a@b.co'), true);
    assert.equal(isValidEmail('a@b'), false);
  });
});

import { dragDeltas, eventSegments, groupByDay, layoutColumns, minuteFromOffset } from '../../web/js/views/calendar/layout.js';

const wall = (y, m, d, h = 0, min = 0) => Date.UTC(y, m - 1, d, h, min) / 60000;

describe('layout', () => {
  it('splits multi-day events over days', () => {
    const segments = eventSegments({ startWall: wall(2026, 11, 13, 22), endWall: wall(2026, 11, 15, 1), allDay: false });
    assert.deepEqual(segments.map((s) => [s.dayKey, s.startMin, s.endMin, s.first, s.last]), [
      ['20261113', 1320, 1440, true, false],
      ['20261114', 0, 1440, false, false],
      ['20261115', 0, 60, false, true],
    ]);
  });
  it('does not spill an event ending at midnight into the next day', () => {
    const segments = eventSegments({ startWall: wall(2026, 11, 13, 22), endWall: wall(2026, 11, 14), allDay: false });
    assert.equal(segments.length, 1);
    const allDay = eventSegments({ startWall: wall(2026, 11, 13), endWall: wall(2026, 11, 15), allDay: true });
    assert.deepEqual(allDay.map((s) => s.dayKey), ['20261113', '20261114']);
  });
  it('gives zero-length events a day', () => {
    assert.equal(eventSegments({ startWall: wall(2026, 11, 13, 9), endWall: wall(2026, 11, 13, 9), allDay: false }).length, 1);
  });
  it('groups events by day with all-day first', () => {
    const events = [
      { key: 'b', title: 'B', startWall: wall(2026, 11, 13, 10), endWall: wall(2026, 11, 13, 11), allDay: false },
      { key: 'a', title: 'A', startWall: wall(2026, 11, 13), endWall: wall(2026, 11, 14), allDay: true },
      { key: 'c', title: 'C', startWall: wall(2026, 11, 13, 9), endWall: wall(2026, 11, 13, 9, 30), allDay: false },
      { key: 'x', title: 'X', startWall: wall(2026, 12, 25, 9), endWall: wall(2026, 12, 25, 10), allDay: false },
    ];
    const groups = groupByDay(events, civil(2026, 11, 9), civil(2026, 11, 15));
    assert.deepEqual(groups.get('20261113').map((entry) => entry.event.key), ['a', 'c', 'b']);
    assert.equal(groups.has('20261225'), false);
  });
  it('places overlapping events side by side', () => {
    const result = layoutColumns([
      { key: 'a', startMin: 540, endMin: 600 },
      { key: 'b', startMin: 560, endMin: 620 },
      { key: 'c', startMin: 600, endMin: 660 },
      { key: 'd', startMin: 900, endMin: 960 },
    ]);
    assert.deepEqual(result.get('a'), { column: 0, columns: 2 });
    assert.deepEqual(result.get('b'), { column: 1, columns: 2 });
    assert.deepEqual(result.get('c'), { column: 0, columns: 2 });
    assert.deepEqual(result.get('d'), { column: 0, columns: 1 });
  });
  it('treats very short events as 15 minutes when checking overlap', () => {
    const result = layoutColumns([
      { key: 'a', startMin: 600, endMin: 600 },
      { key: 'b', startMin: 605, endMin: 610 },
    ]);
    assert.equal(result.get('a').columns, 2);
  });
  it('turns pointer movement into snapped moves', () => {
    assert.deepEqual(dragDeltas({ dx: 130, dy: 25, columnWidth: 100, hourPx: 48, snapMinutes: 15 }), { days: 1, minutes: 30 });
    assert.deepEqual(dragDeltas({ dx: -260, dy: -12, columnWidth: 100, hourPx: 48, snapMinutes: 15 }), { days: -3, minutes: -15 });
    assert.equal(minuteFromOffset(120, 1152, 15), 150);
    assert.equal(minuteFromOffset(5000, 1152, 15), 1425);
    assert.equal(minuteFromOffset(-5, 1152, 15), 0);
  });
});

import { parseAlarms, parseEventsBlocks, parseEventsList, parseTasksList } from '../../web/js/views/calendar/listing.js';
import { TASK_FILTERS, applyTaskFilter, priorityLabel, taskFilterFromStored, taskQuery, taskStatusText } from '../../web/js/views/calendar/tasks.js';
import { activationPayload, calendarLinks, contrastingText, defaultCalendarId, exportRequest, groupCalendars, normalizeColor, propertiesPayload, refreshSeconds, writableCalendars } from '../../web/js/views/calendar/calendars.js';
import { QUARTERS_PER_DAY, dayKeysBetween, findSlot, mergeBusy, parseFreeBusy } from '../../web/js/views/calendar/freebusy.js';
import { SNOOZE_MINUTES, splitDue, waitMs } from '../../web/js/views/calendar/alarm-schedule.js';
import { parseEditorCapabilities } from '../../web/js/views/calendar/capabilities.js';
import { getPath, setPath } from '../../web/js/views/calendar/editor-bind.js';
import { parseCalendarRoute, stepDate, switchDate } from '../../web/js/views/calendar/route.js';
import { buildSaveBody, confirmationMessage, hasNoRight, normalizeAclUsers, normalizeRights, rightsAreDirty, toggleAllRights, visibleFlags } from '../../web/js/views/dav/acl-model.js';

const EVENT_FIELDS = ['c_name', 'c_folder', 'calendarName', 'c_status', 'c_isopaque', 'c_title', 'c_startdate', 'startHour', 'c_enddate', 'c_location', 'c_isallday', 'c_classification', 'c_category', 'c_priority', 'c_partmails', 'c_partstates', 'c_owner', 'c_iscycle', 'c_nextalarm', 'c_recurrence_id', 'isException', 'viewable', 'editable', 'erasable', 'ownerIsOrganizer', 'c_description'];
const epoch = (y, m, d, h = 0, min = 0) => Date.UTC(y, m - 1, d, h, min) / 1000;

describe('listing parsers', () => {
  it('normalises event rows and reads times in the user zone', () => {
    const row = ['a.ics', 'personal', 'Personal', 1, 1, 'Lunch', epoch(2026, 11, 13, 15), '3:00 PM', epoch(2026, 11, 13, 16), 'Cafe', 0, 2, ['Meeting'], 0, ['x@y.org'], ['accepted'], 'me', 1, 0, 'occurence1', 0, 1, 1, 1, 0, 'Notes'];
    const [event] = parseEventsBlocks([{ eventsFields: EVENT_FIELDS, events: [row] }], 'Asia/Tokyo');
    assert.equal(event.title, 'Lunch');
    assert.equal(event.startWall, Date.UTC(2026, 10, 14, 0, 0) / 60000);
    assert.equal(event.classification, 'confidential');
    assert.equal(event.occurrenceId, 'occurence1');
    assert.equal(event.recurring, true);
    assert.deepEqual(event.categories, ['Meeting']);
    assert.equal(event.status, 'confirmed');
  });
  it('reads all-day events in GMT with SOGo\'s inclusive end', () => {
    const row = ['b.ics', 'personal', 'P', 1, 1, 'Holiday', epoch(2026, 11, 13), '', epoch(2026, 11, 15) - 1, '', 1, 0, '', 0, '', '', 'me', 0, 0, null, 0, 1, 1, 1, 0, ''];
    const [event] = parseEventsBlocks([{ eventsFields: EVENT_FIELDS, events: [row] }], 'America/New_York');
    assert.equal(event.allDay, true);
    assert.equal(event.startWall, Date.UTC(2026, 10, 13) / 60000);
    assert.equal(event.endWall, Date.UTC(2026, 10, 15) / 60000);
  });
  it('flattens an eventslist', () => {
    const row = ['a.ics', 'personal', 'P', 1, 1, 'A', epoch(2026, 11, 14, 9), '', epoch(2026, 11, 14, 10), '', 0, 0, '', 0, '', '', 'me', 0, 0, null, 0, 1, 1, 1, 0, '', '9:00', '10:00', 'accepted'];
    const events = parseEventsList({ fields: [...EVENT_FIELDS, 'formatted_startdate', 'formatted_enddate', 'userState'], events: { 202611: { days: { 20261114: { events: [row] } } } } }, 'UTC');
    assert.equal(events.length, 1);
    assert.equal(events[0].userState, 'accepted');
  });
  it('reads tasks with the status quirk of taskslist', () => {
    const fields = ['c_name', 'c_folder', 'calendarName', 'c_status', 'c_title', 'c_startdate', 'c_enddate', 'c_classification', 'c_location', 'c_category', 'viewable', 'editable', 'erasable', 'c_priority', 'c_owner', 'c_iscycle', 'c_nextalarm', 'c_recurrence_id', 'isException', 'c_description', 'status', 'formatted_enddate'];
    const row = ['t.ics', 'personal', 'P', 'in-process', 'Report', 0, epoch(2026, 11, 20), 0, '', 'Customer', 1, 1, 1, 1, 'me', 0, 0, null, 0, '', 'overdue', 'Friday'];
    const [task] = parseTasksList({ fields, tasks: [row] }, 'UTC');
    assert.equal(task.status, 'in-process');
    assert.equal(task.flag, 'overdue');
    assert.equal(task.startWall, null);
    assert.equal(task.dueLabel, 'Friday');
    assert.equal(taskStatusText(task), 'Overdue');
    assert.equal(priorityLabel(1), 'High');
    assert.equal(priorityLabel(5), 'Normal');
    assert.equal(priorityLabel(9), 'Low');
    assert.equal(priorityLabel(0), '');
  });
  it('sorts alarms', () => {
    const alarms = parseAlarms({ fields: ['c_folder', 'c_name', 'c_nextalarm'], alarms: [['p', 'b', '200'], ['p', 'a', '100']] });
    assert.deepEqual(alarms.map((alarm) => alarm.name), ['a', 'b']);
  });
});

describe('tasks and calendars', () => {
  it('maps filters to server queries and filters completed tasks', () => {
    assert.deepEqual(taskQuery('overdue', 'title', false), { filterpopup: 'view_overdue', show_completed: 0, sort: 'title', asc: 0 });
    assert.deepEqual(taskQuery('completed'), { filterpopup: 'view_all', show_completed: 1, sort: 'end', asc: 1 });
    const tasks = [{ status: 'completed' }, { status: 'needs-action' }];
    assert.equal(applyTaskFilter(tasks, 'completed').length, 1);
    assert.equal(applyTaskFilter(tasks, 'all').length, 2);
    assert.equal(taskFilterFromStored('view_all'), 'all');
    assert.equal(taskFilterFromStored('view_overdue'), 'overdue');
    assert.equal(taskFilterFromStored('nonsense'), 'open');
    assert.equal(TASK_FILTERS.length, 5);
  });
  const response = {
    calendars: [
      { id: 'personal', name: 'Personal', color: '#8653ed', active: 1, owner: 'me@x.org', isWebCalendar: 0, acls: { objectCreator: 1, objectEraser: 1 }, includeInFreeBusy: 1, showCalendarAlarms: 1, showCalendarTasks: 1, synchronize: 1, notifications: { notifyOnPersonalModifications: 0, notifyOnExternalModifications: 1, notifyUserOnPersonalModifications: 0 }, urls: { calDavURL: 'https://h/SOGo/dav/me/Calendar/personal/', webDavICSURL: 'https://h/SOGo/dav/me/Calendar/personal.ics' } },
      { id: 'ann_shared', name: 'Shared', color: '#abc', active: 0, owner: 'ann@x.org', isWebCalendar: 0, acls: { objectCreator: 1, objectEraser: 0 }, urls: { webDavICSURL: 'https://h/SOGo/dav/ann@x.org/Calendar/shared.ics' } },
      { id: 'web1', name: 'Holidays', active: 1, owner: 'me@x.org', isWebCalendar: 1, acls: { objectCreator: 0, objectEraser: 0 }, urls: { webCalendarURL: 'https://h/h.ics' }, reloadOnLogin: 1 },
    ],
  };
  it('groups calendars and finds writable ones', () => {
    const groups = groupCalendars(response, 'me@x.org');
    assert.deepEqual([groups.own.length, groups.subscriptions.length, groups.web.length], [1, 1, 1]);
    assert.deepEqual(writableCalendars(groups).map((calendar) => calendar.id), ['personal', 'ann_shared']);
    assert.equal(groups.subscriptions[0].color, '#AABBCC');
    assert.equal(defaultCalendarId(groups, 'first'), 'personal');
    assert.equal(defaultCalendarId({ own: [], subscriptions: [], web: [] }, 'personal'), 'personal');
    assert.deepEqual(activationPayload([groups.own[0], groups.subscriptions[0]]), { personal: 1, ann_shared: 0 });
  });
  it('builds property payloads and export requests', () => {
    const groups = groupCalendars(response, 'me@x.org');
    const form = { name: ' Mine ', color: '#123456', includeInFreeBusy: true, showAlarms: false, showTasks: true, synchronize: true, reloadOnLogin: false, notifyPersonal: true, notifyExternal: false, notifyUser: true, notifiedUser: ' a@b.co ' };
    assert.deepEqual(propertiesPayload(form, groups.own[0]), {
      name: 'Mine', color: '#123456', includeInFreeBusy: 1, showCalendarAlarms: 0, showCalendarTasks: 1, synchronize: 1,
      notifications: { notifyOnPersonalModifications: 1, notifyOnExternalModifications: 0, notifyUserOnPersonalModifications: 1 },
      notifiedUserOnPersonalModifications: 'a@b.co',
    });
    assert.equal(propertiesPayload(form, groups.web[0]).reloadOnLogin, 0);
    assert.deepEqual(exportRequest(groups.own[0]).path, ['Calendar', 'personal.ics', 'export']);
    const shared = exportRequest(groups.subscriptions[0]);
    assert.deepEqual(shared.path, ['Calendar', 'shared.ics', 'export']);
    assert.equal(shared.owner, 'ann@x.org');
    assert.equal(calendarLinks(groups.web[0]).length, 1);
    assert.equal(calendarLinks(groups.own[0]).filter((link) => link.url).length, 2);
  });
  it('normalises colours and picks readable text', () => {
    assert.equal(normalizeColor('#fff'), '#FFFFFF');
    assert.equal(normalizeColor('red'), '#AAAAAA');
    assert.equal(contrastingText('#000000'), '#ffffff');
    assert.equal(contrastingText('#ffffff'), '#1b1526');
  });
  it('maps the refresh preference', () => {
    assert.equal(refreshSeconds('every_5_minutes'), 300);
    assert.equal(refreshSeconds('manually'), 0);
  });
});

describe('free/busy, alarms, capabilities, routes', () => {
  it('parses free/busy and finds free slots', () => {
    const days = ['20261113', '20261114'];
    const data = { 20261113: { 9: { 0: 1, 15: 1, 30: 0, 45: 0 }, 10: { 0: 1, 15: 0, 30: 0, 45: 0 } } };
    const parsed = parseFreeBusy(data, days);
    assert.equal(parsed.get('20261113').length, QUARTERS_PER_DAY);
    assert.deepEqual(parsed.get('20261113').slice(36, 42), [1, 1, 0, 0, 1, 0]);
    const merged = mergeBusy([parsed, parseFreeBusy({ 20261113: { 9: { 30: 1 } } }, days)], days);
    assert.equal(merged.get('20261113')[38], 1);
    const slot = findSlot({ busy: merged, day: civil(2026, 11, 13), startQuarter: 36, durationQuarters: 2, direction: 1, windowStart: 32, windowEnd: 72 });
    assert.deepEqual([isoDay(slot.day), slot.quarter], ['2026-11-13', 41]);
    const earlier = findSlot({ busy: merged, day: civil(2026, 11, 13), startQuarter: 36, durationQuarters: 2, direction: -1, windowStart: 32, windowEnd: 72 });
    assert.equal(earlier.quarter, 34);
    assert.equal(dayKeysBetween(civil(2026, 11, 13), civil(2026, 11, 15)).length, 3);
  });
  it('schedules alarms', () => {
    const { due, next } = splitDue([{ at: 90 }, { at: 100 }, { at: 500 }], 100);
    assert.equal(due.length, 2);
    assert.equal(next.at, 500);
    assert.equal(waitMs({ at: 130 }, 100), 30000);
    assert.equal(waitMs({ at: 50 }, 100), 0);
    assert.equal(waitMs({ at: 1e12 }, 100), 2_147_483_647);
    assert.ok(SNOOZE_MINUTES.includes(5));
  });
  it('reads the editor capabilities from the template', () => {
    assert.deepEqual(parseEditorCapabilities('<md-radio-button value="email"> ng-click="editor.addJitsiUrl($event)"'), { emailAlarms: true, jitsi: true });
    assert.deepEqual(parseEditorCapabilities('<md-radio-button value="display">'), { emailAlarms: false, jitsi: false });
  });
  it('reads and writes model paths safely', () => {
    const model = { a: { b: 1 } };
    assert.equal(getPath(model, 'a.b'), 1);
    assert.equal(getPath(model, 'a.x.y'), undefined);
    setPath(model, 'a.b', 2);
    assert.equal(model.a.b, 2);
    assert.throws(() => setPath(model, '__proto__.x', 1));
  });
  it('parses and steps routes', () => {
    const today = civil(2026, 11, 13);
    assert.deepEqual(parseCalendarRoute([], today), { view: 'month', date: today });
    assert.equal(parseCalendarRoute(['week', '20261201'], today).view, 'week');
    assert.equal(isoDay(parseCalendarRoute(['day', '20261201'], today).date), '2026-12-01');
    assert.equal(parseCalendarRoute(['bogus', 'x'], today).view, 'month');
    assert.equal(isoDay(stepDate('month', civil(2026, 11, 1), 1, 0)), '2026-12-01');
    assert.equal(isoDay(stepDate('week', civil(2026, 11, 11), 1, 1)), '2026-11-16');
    assert.equal(isoDay(stepDate('day', civil(2026, 11, 11), -1, 1)), '2026-11-10');
  });
  it('switching views from the month hands over the selected day, not the first of the month', () => {
    const first = civil(2026, 11, 1);
    const selected = civil(2026, 11, 15);
    assert.equal(switchDate('month', first, selected), selected);
    assert.equal(switchDate('agenda', first, selected), selected);
    assert.equal(switchDate('tasks', first, selected), selected);
    assert.equal(switchDate('week', first, selected), first);
    assert.equal(switchDate('day', first, selected), first);
  });
});

describe('sharing model', () => {
  it('accepts acls as an object or a list and sorts them', () => {
    const asObject = { users: { b: { uid: 'b', cn: 'Bea', userClass: 'normal-user', isSubscribed: 1 }, a: { uid: 'a', cn: 'Al', userClass: 'normal-group' } } };
    assert.deepEqual(normalizeAclUsers(asObject).map((user) => user.uid), ['a', 'b']);
    assert.equal(normalizeAclUsers({ users: [{ uid: 'c' }] })[0].cn, 'c');
    assert.deepEqual(normalizeAclUsers({}), []);
  });
  it('normalises, toggles and compares rights', () => {
    const rights = normalizeRights('calendar', { Public: 'Viewer', canCreateObjects: true });
    assert.deepEqual(rights, { canCreateObjects: 1, canEraseObjects: 0, Public: 'Viewer', Confidential: 'None', Private: 'None' });
    const all = toggleAllRights('calendar', rights, 'bob');
    assert.deepEqual(all, { canCreateObjects: 1, canEraseObjects: 1, Public: 'Modifier', Confidential: 'Modifier', Private: 'Modifier' });
    assert.equal(hasNoRight(toggleAllRights('calendar', all, 'bob')), true);
    assert.equal(rightsAreDirty(all, rights), true);
    assert.equal(rightsAreDirty(rights, { ...rights }), false);
    assert.equal(toggleAllRights('calendar', rights, 'anonymous').Public, 'Viewer');
    assert.deepEqual(visibleFlags('contact', 'anonymous').map((flag) => flag.key), ['canViewObjects']);
    assert.deepEqual(buildSaveBody([{ uid: 'b', rights, extra: 1 }]), [{ uid: 'b', rights }]);
  });
  it('warns before giving rights to everybody', () => {
    const open = { uid: 'anonymous', rights: { canViewObjects: 1 } };
    assert.match(confirmationMessage('contact', 'Friends', open), /anyone on the Internet/);
    assert.match(confirmationMessage('calendar', 'Mine', { uid: '<default>', rights: { Public: 'Viewer' } }), /Any user with an account/);
    assert.equal(confirmationMessage('calendar', 'Mine', { uid: 'bob', rights: { Public: 'Viewer' } }), '');
    assert.equal(confirmationMessage('calendar', 'Mine', { uid: 'anonymous', rights: { Public: 'None' } }), '');
  });
});
