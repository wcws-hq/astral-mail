import { civil } from '../dates';
import { newEvent, validateModel, type EventModel } from '../event-model';
import { repeatFromPreset } from '../recurrence';
import {
  calendarChoices,
  conflictCopy,
  editorReducer,
  firstProblem,
  isDirty,
  organizerNote,
  otherProblem,
  parseGuests,
  reminderLabel,
  rowDate,
  rowTime,
  seedEvent,
  startState,
  type EditorAction,
  type EditorState,
  type SeedOptions,
} from './editor-model';
import { DEFAULTS, eventModel, fmt, groups, plain } from './fixtures';

const today = civil(2026, 11, 15);
const seed = (patch: Partial<SeedOptions> = {}): EventModel =>
  seedEvent({
    pid: 'personal',
    day: undefined,
    time: undefined,
    allDay: undefined,
    today,
    nowMinute: 10 * 60 + 5,
    dayStart: 480,
    defaults: DEFAULTS,
    ...patch,
  });
const run = (state: EditorState, ...actions: EditorAction[]): EditorState => actions.reduce(editorReducer, state);

describe('seeding a new event', () => {
  it('starts on the day and time of the route, an hour long', () => {
    const model = seed({ day: '20261120', time: '14:30' });
    expect(model).toMatchObject({
      isNew: true,
      startDate: '2026-11-20',
      startTime: '14:30',
      endDate: '2026-11-20',
      endTime: '15:30',
      calendar: 'personal',
    });
  });

  it('starts at the next half hour today and at the start of the working day on other days', () => {
    expect(seed().startTime).toBe('10:30');
    expect(seed({ day: '20261120' }).startTime).toBe('08:00');
    expect(seed({ time: 'nonsense' }).startTime).toBe('10:30');
  });

  it('makes an all-day event on request', () => {
    expect(seed({ day: '20261120', allDay: '1' })).toMatchObject({
      isAllDay: true,
      startDate: '2026-11-20',
      endDate: '2026-11-20',
      startTime: '',
    });
  });

  it('falls back to today for a bad day', () => {
    expect(seed({ day: 'soon' }).startDate).toBe('2026-11-15');
  });
});

describe('editor reducer', () => {
  const fresh = (): EditorState =>
    startState(newEvent({ pid: 'personal', day: today, time: '09:00', defaults: DEFAULTS }));

  it('edits text, calendar, busy and privacy', () => {
    const { model } = run(
      fresh(),
      { type: 'text', field: 'summary', value: 'Lunch' },
      { type: 'text', field: 'location', value: 'Cafe' },
      { type: 'text', field: 'comment', value: 'Booked' },
      { type: 'calendar', id: 'work' },
      { type: 'busy', transparent: true },
      { type: 'privacy', value: 'private' },
    );
    expect(model).toMatchObject({
      summary: 'Lunch',
      location: 'Cafe',
      comment: 'Booked',
      calendar: 'work',
      isTransparent: true,
      classification: 'private',
    });
  });

  it('moves the end with the start and keeps the length', () => {
    const { model } = run(fresh(), { type: 'end', time: '11:00' }, { type: 'start', time: '13:00' });
    expect([model.startTime, model.endTime, model.endDate]).toEqual(['13:00', '15:00', '2026-11-15']);
    const later = run(fresh(), { type: 'start', date: '2026-11-20' }).model;
    expect([later.startDate, later.endDate, later.endTime]).toEqual(['2026-11-20', '2026-11-20', '10:00']);
  });

  it('does not keep an end that was before the start', () => {
    const state = run(fresh(), { type: 'end', time: '08:00' });
    expect(validateModel(state.model).dates).toBe('The end cannot be before the start.');
    const moved = run(state, { type: 'start', time: '10:00' }).model;
    expect([moved.startTime, moved.endTime]).toEqual(['10:00', '10:00']);
  });

  it('switches all-day on and off', () => {
    const allDay = run(fresh(), { type: 'all-day', value: true, defaults: DEFAULTS });
    expect(allDay.model).toMatchObject({ isAllDay: true, startTime: '', endTime: '' });
    const back = run(allDay, { type: 'all-day', value: false, defaults: DEFAULTS });
    expect(back.model).toMatchObject({ isAllDay: false, startTime: '08:00', endTime: '09:00' });
  });

  it('sets repeat and reminder', () => {
    const { model } = run(
      fresh(),
      { type: 'repeat', repeat: repeatFromPreset('weekly') },
      { type: 'reminder', preset: '15-minutes' },
    );
    expect(model.repeat).toMatchObject({ frequency: 'weekly', interval: 1 });
    expect(model.alarm).toMatchObject({ enabled: true, quantity: 15, unit: 'MINUTES' });
    expect(run(startState(model), { type: 'reminder', preset: 'none' }).model.alarm.enabled).toBe(false);
  });

  it('adds guests once and removes them', () => {
    const sam = parseGuests('sam@example.org').guests;
    const state = run(
      fresh(),
      { type: 'add-guests', guests: sam },
      { type: 'add-guests', guests: parseGuests('SAM@example.org, lee@example.org').guests },
    );
    expect(state.model.attendees.map((guest) => guest.email)).toEqual(['sam@example.org', 'lee@example.org']);
    expect(
      run(state, { type: 'remove-guest', email: 'sam@example.org' }).model.attendees.map((guest) => guest.email),
    ).toEqual(['lee@example.org']);
  });
});

describe('dirty check', () => {
  it('is clean until something changes and clean again when it changes back', () => {
    const state = startState(eventModel());
    expect(isDirty(state)).toBe(false);
    const edited = editorReducer(state, { type: 'text', field: 'summary', value: 'Other' });
    expect(isDirty(edited)).toBe(true);
    expect(isDirty(editorReducer(edited, { type: 'text', field: 'summary', value: 'Planning' }))).toBe(false);
  });
});

describe('problems', () => {
  it('reports the first problem in reading order', () => {
    const model = newEvent({ pid: 'personal', day: today, time: '09:00', defaults: DEFAULTS });
    expect(firstProblem(validateModel(model))).toBe('Give it a title.');
    expect(firstProblem(validateModel({ ...model, summary: 'x', endTime: '08:00' }))).toBe(
      'The end cannot be before the start.',
    );
    expect(firstProblem(validateModel({ ...model, summary: 'x' }))).toBeNull();
  });

  it('finds problems that have no field of their own', () => {
    expect(otherProblem(validateModel({ ...eventModel(), priority: 12 }))).toBe('Priority is a number from 0 to 9.');
    expect(otherProblem({})).toBeNull();
  });
});

describe('guests typed in', () => {
  it('splits at commas, semicolons and line breaks', () => {
    const { guests, invalid } = parseGuests('a@example.org, b@example.org;c@example.org\nnope');
    expect(guests.map((guest) => guest.email)).toEqual(['a@example.org', 'b@example.org', 'c@example.org']);
    expect(invalid).toEqual(['nope']);
  });

  it('keeps the name of a "Name <address>" entry', () => {
    const [guest] = parseGuests('"Dana Reyes" <dana@example.org>, Sam Lee <sam@example.org>').guests;
    expect(guest).toMatchObject({
      name: 'Dana Reyes',
      email: 'dana@example.org',
      role: 'req-participant',
      partstat: 'needs-action',
    });
    expect(parseGuests('Sam Lee <sam@example.org>').guests[0]?.name).toBe('Sam Lee');
  });

  it('is empty for blank text', () => {
    expect(parseGuests('  ,  ')).toEqual({ guests: [], invalid: [] });
  });
});

describe('words of the form', () => {
  it('labels the reminder', () => {
    const model = eventModel();
    expect(reminderLabel(model.alarm)).toBe('None');
    expect(reminderLabel(editorReducer(startState(model), { type: 'reminder', preset: '1-hour' }).model.alarm)).toBe(
      '1 hour before',
    );
    expect(reminderLabel({ ...model.alarm, enabled: true, quantity: 50, unit: 'MINUTES' })).toBe(
      '50 minutes before the start',
    );
  });

  it('words the start and end rows in the time format of the person', () => {
    expect(rowDate('2026-11-15', today, fmt)).toBe('Sun, Nov 15');
    expect(rowDate('2027-01-02', today, fmt)).toBe('Sat, Jan 2, 2027');
    expect(plain(rowTime('2026-11-15', '09:30', fmt))).toBe('9:30 AM');
    expect(rowTime('2026-11-15', '', fmt)).toBe('');
  });

  it('names the organizer', () => {
    expect(organizerNote(eventModel())).toBe('');
    const guest = parseGuests('sam@example.org').guests;
    const created = { ...newEvent({ pid: 'personal', day: today, defaults: DEFAULTS }), attendees: guest };
    expect(organizerNote(created)).toBe('You are the organizer. Guests get an email invitation.');
    const existing = eventModel({
      organizer: { name: 'Dana', email: 'dana@example.org' },
      attendees: [{ email: 'sam@example.org' }],
    });
    expect(organizerNote(existing)).toBe('Organized by Dana. Guests get an email when you save.');
  });
});

describe('calendar choices', () => {
  it('offers writable calendars and always the one the event is in', () => {
    expect(calendarChoices(groups, 'work').map((calendar) => calendar.id)).toEqual(['personal', 'work']);
    expect(calendarChoices(groups, 'ann_shared').map((calendar) => calendar.id)).toEqual([
      'ann_shared',
      'personal',
      'work',
    ]);
    expect(calendarChoices(undefined, 'work')).toEqual([]);
  });
});

describe('conflict words', () => {
  it('names busy guests', () => {
    expect(conflictCopy({ unavailableAttendees: ['Sam'] })).toEqual({
      title: 'Someone is not free',
      message: 'Sam is busy at that time. You can save the event anyway.',
    });
    expect(conflictCopy({ unavailableAttendees: ['Sam', 'Lee'] }).message).toContain('are busy');
  });

  it('names a guest with a clash, a refusal, and an unknown cause', () => {
    expect(conflictCopy({ conflicts: [{ startDate: 'a', endDate: 'b' }], attendee_name: 'Lee' })).toMatchObject({
      title: 'Time conflict',
      message: expect.stringContaining('Lee already has') as string,
    });
    expect(conflictCopy({ conflicts: [{ startDate: 'a', endDate: 'b' }] }).message).toContain('A guest already has');
    expect(conflictCopy({ reject: 'Room is taken.' })).toMatchObject({
      title: 'The invitation was refused',
      message: 'Room is taken. You can save the event anyway.',
    });
    expect(conflictCopy({}).title).toBe('There is a conflict');
  });
});
