/**
 * The whole calendar feature against a fake SOGo server and a fake phone: the real remote adapter, native adapter, id map
 * and sync engine. Only the two stores are fakes.
 */
import { kv } from '@/core/kv';
import { ApiError, SessionEndedError } from '@/core/errors';
import { fingerprint } from '../core/canon';
import { clearMap, loadMap, saveMap } from '../core/id-map';
import { FATAL_SESSION, type FeatureReport } from '../feature';
import type { CanonEvent } from './canon';
import { FakeServer, FakeStore, NOW, fakeEvent, memoryMapping, type FakeEvent, type MemoryMapping } from './fakes';
import { CALENDAR_SUFFIX } from './native';
import { createCalendarFeature } from './feature';
import type { SyncFeature } from '../feature';
import type { StoreRecurrence } from './store';
import { timedToNative } from './time';

const PERSONAL = `Personal${CALENDAR_SUFFIX}`;
const WORK = `Work${CALENDAR_SUFFIX}`;
const BOARD = `Board${CALENDAR_SUFFIX}`;
const attendee = { name: 'Ann', email: 'ann@example.com', role: 'req-participant', partstat: 'accepted' };

const lunch = (over: Partial<FakeEvent> = {}): FakeEvent =>
  fakeEvent({
    id: 'lunch.ics',
    title: 'Lunch',
    location: 'Cafe',
    comment: 'Bring notes',
    start: '2030-06-12T12:00',
    end: '2030-06-12T13:00',
    alarm: { action: 'display', quantity: 15, unit: 'MINUTES', reference: 'BEFORE', relation: 'START' },
    attendees: [attendee],
    categories: ['Work'],
    classification: 'PRIVATE',
    ...over,
  });

const holiday = (over: Partial<FakeEvent> = {}): FakeEvent =>
  fakeEvent({ id: 'holiday.ics', title: 'Holiday', allDay: true, start: '2030-06-20', end: '2030-06-22', ...over });

const weekly = (over: Partial<FakeEvent> = {}): FakeEvent =>
  lunch({
    id: 'weekly.ics',
    title: 'Standup',
    attendees: [],
    occurrences: ['2030-06-12T09:00', '2030-06-19T09:00', '2030-06-26T09:00'],
    start: '2030-06-12T09:00',
    end: '2030-06-12T09:30',
    ...over,
  });

interface Harness {
  server: FakeServer;
  store: FakeStore;
  mapping: MemoryMapping;
  feature: SyncFeature;
  run: () => Promise<FeatureReport>;
}

function setup(platform: 'ios' | 'android' = 'ios', zone = 'America/New_York'): Harness {
  kv.clearAll();
  const server = new FakeServer();
  const store = new FakeStore(platform, zone);
  const mapping = memoryMapping();
  const feature = createCalendarFeature({
    store,
    api: server.api,
    loadPreferences: () => Promise.resolve(server.preferences()),
    login: () => 'me',
    isEnabled: () => true,
    mapping,
    now: () => NOW,
  });
  const run = (): Promise<FeatureReport> => feature.run({ reason: 'manual' });
  return { server, store, mapping, feature, run };
}

/** Everything that changed on either side during one run, to tell a quiet run from a busy one. */
function snapshot(s: Harness): { phone: number; saves: number; deletes: number } {
  return { phone: s.store.log.length, saves: s.server.saves.length, deletes: s.server.deletes.length };
}

const quiet = (report: FeatureReport): void => {
  expect(report.errors).toEqual([]);
  expect(report.fatal).toBeUndefined();
  expect(report.ok).toBe(true);
  expect(report.counts).toEqual({
    createdNative: 0,
    updatedNative: 0,
    deletedNative: 0,
    createdRemote: 0,
    updatedRemote: 0,
    deletedRemote: 0,
    linked: 0,
    reverted: 0,
  });
};

const phoneTitles = (store: FakeStore, calendar = PERSONAL): string[] => store.titles(calendar);

beforeEach(() => {
  kv.clearAll();
});

describe('first run', () => {
  it('pulls every event of every calendar onto the phone, in calendars of their own', async () => {
    const s = setup();
    s.server.calendars.push({ id: 'work', name: 'Work', color: '#2EAE82', active: true, owner: 'me', canCreate: true });
    s.server.add(lunch());
    s.server.add(holiday());
    s.server.add(weekly());
    s.server.add(lunch({ pid: 'work', id: 'plan.ics', title: 'Plan' }));
    const report = await s.run();
    expect(report.ok).toBe(true);
    expect(report.counts).toMatchObject({ createdNative: 6, createdRemote: 0, deletedRemote: 0 });
    expect(phoneTitles(s.store)).toEqual(['Holiday', 'Lunch', 'Standup', 'Standup', 'Standup']);
    expect(phoneTitles(s.store, WORK)).toEqual(['Plan']);
    const event = s.store.events.get(s.store.idOf('Lunch'));
    expect(event).toMatchObject({ location: 'Cafe', notes: 'Bring notes', alarms: [{ offset: -15 }] });
    expect(event?.start.toISOString()).toBe('2030-06-12T10:00:00.000Z');
    expect(event?.end.toISOString()).toBe('2030-06-12T11:00:00.000Z');
    expect(s.server.saves).toEqual([]);
    expect(s.server.deletes).toEqual([]);
  });

  it('does nothing on the second run, and nothing at all once the reloaded items settled', async () => {
    const s = setup();
    s.server.add(lunch());
    s.server.add(holiday());
    s.server.add(weekly());
    await s.run();
    const before = { ...snapshot(s), fetches: s.server.fetches.length };
    quiet(await s.run());
    expect(snapshot(s)).toEqual({ phone: before.phone, saves: before.saves, deletes: before.deletes });
    expect(s.server.fetches).toHaveLength(before.fetches);
  });

  it('is a no-op on every platform and phone zone for timed and all-day events', async () => {
    for (const platform of ['ios', 'android'] as const) {
      for (const zone of ['UTC', 'Asia/Kolkata', 'America/New_York', 'Pacific/Auckland', 'Europe/Berlin']) {
        const s = setup(platform, zone);
        s.server.add(lunch());
        s.server.add(holiday());
        s.server.add(holiday({ id: 'one.ics', start: '2030-03-31', end: '2030-03-31' }));
        await s.run();
        const before = snapshot(s);
        quiet(await s.run());
        expect(snapshot(s)).toEqual(before);
        const holidayEvent = s.store.events.get(s.store.idOf('Holiday'));
        expect(holidayEvent?.allDay).toBe(true);
      }
    }
  });
});

describe('phone edits', () => {
  it('are pushed to the server, which keeps attendees, categories and classification and sends nothing to anyone', async () => {
    const s = setup();
    s.server.add(lunch());
    await s.run();
    s.store.edit(s.store.idOf('Lunch'), { title: 'Lunch with Ann' });
    const report = await s.run();
    expect(report.counts).toMatchObject({ updatedRemote: 1, updatedNative: 0 });
    const event = s.server.find('personal', 'lunch.ics');
    expect(event).toMatchObject({
      title: 'Lunch with Ann',
      attendees: [attendee],
      categories: ['Work'],
      classification: 'PRIVATE',
    });
    expect(s.server.saves[0]?.payload).toMatchObject({
      sendAppointmentNotifications: 0,
      attendees: [{ email: 'ann@example.com' }],
      destinationCalendar: 'personal',
    });
    // The pushed item has an unknown signature: the next run reads it once and finds nothing to do.
    quiet(await s.run());
    quiet(await s.run());
    expect(s.server.saves).toHaveLength(1);
  });

  it('move an event in time and across the all-day line', async () => {
    const s = setup();
    s.server.add(lunch());
    await s.run();
    const id = s.store.idOf('Lunch');
    const span = timedToNative('2030-06-14T08:00', '2030-06-14T09:00', 'Europe/Berlin');
    s.store.edit(id, { start: span.start, end: span.end });
    await s.run();
    expect(s.server.find('personal', 'lunch.ics')).toMatchObject({
      start: '2030-06-14T08:00',
      end: '2030-06-14T09:00',
    });
    s.store.edit(id, { alarms: [] });
    await s.run();
    expect(s.server.find('personal', 'lunch.ics')).toMatchObject({ alarm: null });
    quiet(await s.run());
  });

  it('do not sync free or busy: a free event stays free on the server and the phone never loops on it', async () => {
    const s = setup();
    s.server.add(lunch({ transparent: true }));
    await s.run();
    quiet(await s.run());
    s.store.edit(s.store.idOf('Lunch'), { title: 'Dinner' });
    await s.run();
    expect(s.server.find('personal', 'lunch.ics')).toMatchObject({ title: 'Dinner', transparent: true });
    expect(s.server.saves[0]?.payload.isTransparent).toBe(1);
    quiet(await s.run());
  });

  it('add an event on the phone to the server', async () => {
    const s = setup();
    s.server.add(lunch());
    await s.run();
    const span = timedToNative('2030-06-15T10:00', '2030-06-15T11:00', 'Europe/Berlin');
    s.store.add(PERSONAL, { title: 'Dentist', location: 'Main street', alarms: [{ offset: -60 }], ...span });
    const report = await s.run();
    expect(report.counts.createdRemote).toBe(1);
    expect(s.server.find('personal', 'new1.ics')).toMatchObject({
      title: 'Dentist',
      location: 'Main street',
      start: '2030-06-15T10:00',
      alarm: { quantity: 1, unit: 'HOURS' },
    });
    quiet(await s.run());
    quiet(await s.run());
  });

  it('delete an event on the server', async () => {
    const s = setup();
    s.server.add(lunch());
    s.server.add(holiday());
    await s.run();
    s.store.remove(s.store.idOf('Lunch'));
    const report = await s.run();
    expect(report.counts.deletedRemote).toBe(1);
    expect(s.server.deletes).toEqual(['personal/lunch.ics']);
    expect(s.server.find('personal', 'lunch.ics')).toBeUndefined();
    expect(phoneTitles(s.store)).toEqual(['Holiday']);
    quiet(await s.run());
  });

  it('change one occurrence or delete one on the server and leave the rest of the series alone', async () => {
    const s = setup();
    s.server.add(weekly());
    await s.run();
    const ids = [...s.store.events.values()]
      .sort((a, b) => a.start.getTime() - b.start.getTime())
      .map((event) => event.id);
    s.store.edit(ids[1] ?? '', { title: 'Standup (moved)' });
    s.store.remove(ids[2] ?? '');
    const report = await s.run();
    expect(report.counts).toMatchObject({ updatedRemote: 1, deletedRemote: 1 });
    expect(s.server.saves).toHaveLength(1);
    expect(s.server.saves[0]?.occurrenceId).toMatch(/^occurence\d+$/);
    expect(s.server.deletes[0]).toMatch(/^personal\/weekly\.ics#occurence\d+$/);
    expect(s.server.find('personal', 'weekly.ics')?.occurrences).toHaveLength(2);
    expect(phoneTitles(s.store)).toEqual(['Standup', 'Standup (moved)']);
    quiet(await s.run());
    quiet(await s.run());
  });
});

describe('server edits', () => {
  it('are pulled onto the phone', async () => {
    const s = setup();
    s.server.add(lunch());
    await s.run();
    s.server.edit('personal', 'lunch.ics', { location: 'Pub', start: '2030-06-12T13:00', end: '2030-06-12T14:00' });
    const report = await s.run();
    expect(report.counts.updatedNative).toBe(1);
    expect(s.store.events.get(s.store.idOf('Lunch'))).toMatchObject({ location: 'Pub' });
    expect(s.store.events.get(s.store.idOf('Lunch'))?.start.toISOString()).toBe('2030-06-12T11:00:00.000Z');
    quiet(await s.run());
  });

  it('are pulled for one occurrence', async () => {
    const s = setup();
    s.server.add(weekly());
    await s.run();
    const occurrenceId = `occurence${Date.parse('2030-06-19T07:00:00Z') / 1000}`;
    s.server.edit('personal', 'weekly.ics', { overrides: { [occurrenceId]: { title: 'Standup (server)' } } });
    const report = await s.run();
    expect(report.counts.updatedNative).toBe(1);
    expect(phoneTitles(s.store)).toEqual(['Standup', 'Standup', 'Standup (server)']);
    quiet(await s.run());
  });

  it('new events, new occurrences and deleted occurrences arrive and leave', async () => {
    const s = setup();
    s.server.add(weekly());
    await s.run();
    s.server.edit('personal', 'weekly.ics', {
      occurrences: ['2030-06-12T09:00', '2030-06-26T09:00', '2030-07-03T09:00'],
    });
    s.server.add(holiday());
    const report = await s.run();
    expect(report.counts).toMatchObject({ createdNative: 2, deletedNative: 1 });
    expect(s.server.deletes).toEqual([]);
    expect(phoneTitles(s.store)).toEqual(['Holiday', 'Standup', 'Standup', 'Standup']);
    quiet(await s.run());
  });

  it('delete the event on the phone when it was deleted on the server', async () => {
    const s = setup();
    s.server.add(lunch());
    await s.run();
    s.server.delete('personal', 'lunch.ics');
    const report = await s.run();
    expect(report.counts.deletedNative).toBe(1);
    expect(phoneTitles(s.store)).toEqual([]);
    expect(s.server.saves).toEqual([]);
    expect(s.server.deletes).toEqual([]);
  });

  it('restore an event the person deleted on the phone when the server changed it meanwhile', async () => {
    const s = setup();
    s.server.add(lunch());
    await s.run();
    s.store.remove(s.store.idOf('Lunch'));
    s.server.edit('personal', 'lunch.ics', { title: 'Lunch (moved)' });
    await s.run();
    expect(phoneTitles(s.store)).toEqual(['Lunch (moved)']);
    expect(s.server.deletes).toEqual([]);
  });
});

describe('both sides edit', () => {
  it('keeps the change of each side when they changed different fields', async () => {
    const s = setup();
    s.server.add(lunch());
    await s.run();
    s.server.edit('personal', 'lunch.ics', { location: 'Pub' });
    s.store.edit(s.store.idOf('Lunch'), { title: 'Dinner' });
    const report = await s.run();
    expect(report.conflicts).toBe(0);
    expect(report.counts).toMatchObject({ updatedRemote: 1, updatedNative: 1 });
    expect(s.server.find('personal', 'lunch.ics')).toMatchObject({
      title: 'Dinner',
      location: 'Pub',
      attendees: [attendee],
    });
    expect(s.store.events.get(s.store.idOf('Dinner'))).toMatchObject({ location: 'Pub' });
    quiet(await s.run());
    quiet(await s.run());
  });

  it('lets the server win a field both sides changed and says so', async () => {
    const s = setup();
    s.server.add(lunch());
    await s.run();
    s.server.edit('personal', 'lunch.ics', { title: 'Server title' });
    s.store.edit(s.store.idOf('Lunch'), { title: 'Phone title' });
    const report = await s.run();
    expect(report.conflicts).toBe(1);
    expect(s.server.find('personal', 'lunch.ics')?.title).toBe('Server title');
    expect(phoneTitles(s.store)).toEqual(['Server title']);
    expect(s.server.saves).toEqual([]);
    quiet(await s.run());
  });
});

describe('the synced window', () => {
  it('lets an event leave the phone when it leaves the window, and never deletes it on the server', async () => {
    const s = setup();
    s.server.add(lunch());
    s.server.add(holiday());
    await s.run();
    s.server.edit('personal', 'lunch.ics', { start: '2032-06-12T12:00', end: '2032-06-12T13:00' });
    const report = await s.run();
    expect(report.counts.deletedNative).toBe(1);
    expect(report.counts.deletedRemote).toBe(0);
    expect(phoneTitles(s.store)).toEqual(['Holiday']);
    expect(s.server.deletes).toEqual([]);
    expect(s.server.find('personal', 'lunch.ics')).toBeDefined();
    quiet(await s.run());
  });

  it('brings an event back when it enters the window again', async () => {
    const s = setup();
    s.server.add(lunch({ start: '2032-06-12T12:00', end: '2032-06-12T13:00' }));
    await s.run();
    expect(phoneTitles(s.store)).toEqual([]);
    s.server.edit('personal', 'lunch.ics', { start: '2030-06-12T12:00', end: '2030-06-12T13:00' });
    await s.run();
    expect(phoneTitles(s.store)).toEqual(['Lunch']);
  });

  it('does not delete an event on the server that the person moved out of the window on the phone', async () => {
    const s = setup();
    s.server.add(lunch());
    await s.run();
    const span = timedToNative('2033-06-12T12:00', '2033-06-12T13:00', 'Europe/Berlin');
    s.store.edit(s.store.idOf('Lunch'), span);
    await s.run();
    expect(s.server.deletes).toEqual([]);
    expect(s.server.find('personal', 'lunch.ics')).toMatchObject({ start: '2033-06-12T12:00' });
  });
});

describe('read-only calendars and refused writes', () => {
  function withBoard(): Harness {
    const s = setup();
    s.server.calendars.push({
      id: 'board',
      name: 'Board',
      color: '#E4577D',
      active: true,
      owner: 'bob',
      canCreate: false,
    });
    s.server.add(lunch({ pid: 'board', id: 'board.ics', title: 'Board meeting' }));
    return s;
  }

  it('undoes an edit made on the phone', async () => {
    const s = withBoard();
    await s.run();
    s.store.edit(s.store.idOf('Board meeting'), { title: 'Hacked' });
    const report = await s.run();
    expect(report.counts.reverted).toBe(1);
    expect(phoneTitles(s.store, BOARD)).toEqual(['Board meeting']);
    expect(s.server.saves).toEqual([]);
    quiet(await s.run());
  });

  it('puts back an event deleted on the phone and removes one added on the phone', async () => {
    const s = withBoard();
    await s.run();
    s.store.remove(s.store.idOf('Board meeting'));
    const span = timedToNative('2030-06-15T10:00', '2030-06-15T11:00', 'Europe/Berlin');
    s.store.add(BOARD, { title: 'Sneaky', ...span });
    const report = await s.run();
    expect(report.counts.reverted).toBe(2);
    expect(phoneTitles(s.store, BOARD)).toEqual(['Board meeting']);
    expect(s.server.saves).toEqual([]);
    expect(s.server.deletes).toEqual([]);
    quiet(await s.run());
  });

  it('does not undo for ever a read-only item whose saved base has a field the event no longer has', async () => {
    const s = withBoard();
    await s.run();
    const record = loadMap<CanonEvent>('calendar')
      .records()
      .find((entry) => entry.collection === 'board');
    expect(record).toBeDefined();
    const map = loadMap<CanonEvent>('calendar');
    if (record) {
      // What an earlier version of the app saved: the same item plus a field that was dropped since.
      const base = { ...record.base, busy: true } as CanonEvent;
      map.upsert({ ...record, base, baseHash: fingerprint(base), remoteSig: 'older' });
      saveMap('calendar', map);
    }
    const first = await s.run();
    expect(first.errors).toEqual([]);
    expect(first.counts.reverted).toBe(0);
    quiet(await s.run());
    quiet(await s.run());
  });

  it('undoes an edit of an invitation the person only attends', async () => {
    const s = setup();
    s.server.add(lunch({ editable: false }));
    await s.run();
    s.store.edit(s.store.idOf('Lunch'), { title: 'Mine now' });
    const report = await s.run();
    expect(report.counts.reverted).toBe(1);
    expect(phoneTitles(s.store)).toEqual(['Lunch']);
    expect(s.server.saves).toEqual([]);
  });

  it('saves again past a time conflict', async () => {
    const s = setup();
    s.server.add(lunch());
    await s.run();
    s.server.conflictOnce = true;
    s.store.edit(s.store.idOf('Lunch'), { title: 'Dinner' });
    const report = await s.run();
    expect(report.ok).toBe(true);
    expect(s.server.saves.map((call) => call.payload.ignoreConflicts)).toEqual([undefined, 1]);
    expect(s.server.find('personal', 'lunch.ics')?.title).toBe('Dinner');
  });
});

describe('repeating events made on the phone', () => {
  const weeklyRule: StoreRecurrence = {
    frequency: 'weekly',
    interval: 1,
    until: null,
    count: 3,
    daysOfWeek: [{ weekday: 3, weekNumber: 0 }],
    daysOfMonth: [],
    monthsOfYear: [],
    other: false,
  };

  it("are created as a series, then replaced by the server's occurrences", async () => {
    const s = setup();
    s.server.add(holiday());
    await s.run();
    const span = timedToNative('2030-06-12T18:00', '2030-06-12T19:00', 'Europe/Berlin');
    s.store.add(PERSONAL, { title: 'Gym', recurrence: weeklyRule, ...span });

    const first = await s.run();
    expect(first.counts.createdRemote).toBe(1);
    expect(s.server.saves[0]?.payload.repeat).toEqual({
      frequency: 'weekly',
      interval: 1,
      days: [{ day: 'WE' }],
      count: 3,
    });
    expect(s.server.find('personal', 'new1.ics')?.occurrences).toEqual([
      '2030-06-12T18:00',
      '2030-06-19T18:00',
      '2030-06-26T18:00',
    ]);
    expect(phoneTitles(s.store).filter((title) => title === 'Gym')).toHaveLength(1);

    const second = await s.run();
    expect(second.counts).toMatchObject({ createdNative: 3, deletedNative: 1, createdRemote: 0, deletedRemote: 0 });
    const gym = [...s.store.events.values()]
      .filter((event) => event.title === 'Gym')
      .sort((a, b) => a.start.getTime() - b.start.getTime());
    expect(gym.map((event) => event.start.toISOString())).toEqual([
      '2030-06-12T16:00:00.000Z',
      '2030-06-19T16:00:00.000Z',
      '2030-06-26T16:00:00.000Z',
    ]);
    expect(gym.every((event) => event.recurrence === null)).toBe(true);
    expect(s.server.deletes).toEqual([]);

    quiet(await s.run());
    quiet(await s.run());
    expect(s.server.saves).toHaveLength(1);
  });

  it('are left on the phone, untouched and unsynced, when their rule cannot be carried', async () => {
    const s = setup();
    s.server.add(holiday());
    await s.run();
    const span = timedToNative('2030-06-11T18:00', '2030-06-11T19:00', 'Europe/Berlin');
    const id = s.store.add(PERSONAL, {
      title: 'Second Tuesday',
      recurrence: { ...weeklyRule, frequency: 'monthly', daysOfWeek: [{ weekday: 2, weekNumber: 2 }] },
      ...span,
    });
    const report = await s.run();
    quiet(report);
    expect(s.store.events.has(id)).toBe(true);
    expect(s.server.saves).toEqual([]);
  });
});

describe('deleting a calendar', () => {
  it('does not wipe it on the server when the person deletes its calendar on the phone', async () => {
    const s = setup();
    s.server.calendars.push({ id: 'work', name: 'Work', color: '#2EAE82', active: true, owner: 'me', canCreate: true });
    for (let index = 1; index <= 6; index += 1)
      s.server.add(lunch({ pid: 'work', id: `w${index}.ics`, title: `Item ${index}` }));
    await s.run();
    const calendarId = [...s.store.calendars.values()].find((calendar) => calendar.title === WORK)?.id ?? '';
    await s.store.deleteCalendar(calendarId);
    const report = await s.run();
    expect(report.guarded).toBe(6);
    expect(s.server.deletes).toEqual([]);
    expect(phoneTitles(s.store, WORK)).toHaveLength(6);
  });

  it('removes the phone calendar of a server calendar the person hides, and keeps its events on the server', async () => {
    const s = setup();
    s.server.calendars.push({ id: 'work', name: 'Work', color: '#2EAE82', active: true, owner: 'me', canCreate: true });
    s.server.add(lunch({ pid: 'work', id: 'plan.ics', title: 'Plan' }));
    s.server.add(lunch());
    await s.run();
    const calendar = s.server.calendars.find((entry) => entry.id === 'work');
    if (calendar) calendar.active = false;
    const report = await s.run();
    expect(report.ok).toBe(true);
    expect([...s.store.calendars.values()].some((entry) => entry.title === WORK)).toBe(false);
    expect(
      loadMap<CanonEvent>('calendar')
        .records()
        .filter((record) => record.collection === 'work'),
    ).toEqual([]);
    expect(s.server.find('work', 'plan.ics')).toBeDefined();
    expect(s.server.deletes).toEqual([]);
    expect(phoneTitles(s.store)).toEqual(['Lunch']);
  });

  it('follows the name and color of a server calendar', async () => {
    const s = setup();
    s.server.add(lunch());
    await s.run();
    s.server.calendars = s.server.calendars.map((calendar) => ({ ...calendar, name: 'Private', color: '#E4577D' }));
    await s.run();
    const renamed = [...s.store.calendars.values()].find((calendar) => calendar.title === `Private${CALENDAR_SUFFIX}`);
    expect(renamed).toMatchObject({ color: '#E4577D', local: true });
    expect(phoneTitles(s.store, `Private${CALENDAR_SUFFIX}`)).toEqual(['Lunch']);
  });
});

describe('lost state', () => {
  it('links what is identical after the mapping and the id map were lost, without duplicates', async () => {
    const s = setup();
    s.server.add(lunch());
    s.server.add(holiday());
    s.server.add(weekly());
    await s.run();
    s.mapping.clear();
    clearMap('calendar');
    const report = await s.run();
    expect(report.ok).toBe(true);
    expect(report.counts).toMatchObject({
      linked: 5,
      createdNative: 0,
      createdRemote: 0,
      deletedNative: 0,
      deletedRemote: 0,
    });
    expect([...s.store.calendars.values()].filter((calendar) => calendar.local)).toHaveLength(1);
    expect(phoneTitles(s.store)).toHaveLength(5);
    expect(s.server.saves).toEqual([]);
    quiet(await s.run());
  });
});

describe('failures', () => {
  it('reports missing calendar access without touching anything', async () => {
    const s = setup();
    s.server.add(lunch());
    s.store.access = 'denied';
    const report = await s.run();
    expect(report.ok).toBe(false);
    expect(report.fatal).toMatch(/access to the calendar/i);
    expect(s.store.log).toEqual([]);
    expect(s.server.fetches).toEqual([]);
    expect(await s.feature.permission()).toBe('denied');
    s.store.access = 'undetermined';
    expect(await s.feature.requestPermission()).toBe(true);
    expect(await s.feature.permission()).toBe('granted');
  });

  it('reports a phone without a local calendar source in plain words', async () => {
    const s = setup();
    s.server.add(lunch());
    s.store.hasLocalSource = false;
    const report = await s.run();
    expect(report.ok).toBe(false);
    expect(report.fatal).toBe('No local source.');
    expect(report.fatalCode).toBe('no-local-source');
    expect(s.store.events.size).toBe(0);
  });

  it('stops quietly when the session is over', async () => {
    const s = setup();
    s.server.failCalendars = new SessionEndedError();
    const report = await s.run();
    expect(report.fatal).toBe(FATAL_SESSION);
    s.server.failCalendars = new ApiError(401, 'unauthorized', 'No');
    expect((await s.run()).fatal).toBe(FATAL_SESSION);
  });

  it('keeps going past one event that fails and tries it again next run', async () => {
    const s = setup();
    s.server.add(lunch());
    s.server.add(holiday());
    await s.run();
    s.store.edit(s.store.idOf('Lunch'), { title: 'Dinner' });
    s.store.edit(s.store.idOf('Holiday'), { title: 'Trip' });
    s.server.failSave = (title) =>
      title === 'Dinner' ? new ApiError(500, 'oops', 'The server could not save it.') : null;
    const report = await s.run();
    expect(report.ok).toBe(false);
    expect(report.errors).toHaveLength(1);
    expect(report.errors[0]?.message).toContain('The server could not save it.');
    expect(report.counts.updatedRemote).toBe(1);
    s.server.failSave = null;
    const again = await s.run();
    expect(again.ok).toBe(true);
    expect(s.server.find('personal', 'lunch.ics')?.title).toBe('Dinner');
  });
});

describe('clear', () => {
  it('removes the calendars made here, the mapping and the id map, and leaves everything else', async () => {
    const s = setup();
    s.server.add(lunch());
    await s.run();
    expect(loadMap<CanonEvent>('calendar').size).toBe(1);
    await s.feature.clear();
    expect([...s.store.calendars.keys()]).toEqual(['icloud']);
    expect(s.store.events.size).toBe(0);
    expect(s.mapping.current).toEqual({});
    expect(loadMap<CanonEvent>('calendar').size).toBe(0);
    expect(s.server.find('personal', 'lunch.ics')).toBeDefined();
  });

  it('still forgets what it knows when the phone no longer allows access', async () => {
    const s = setup();
    s.server.add(lunch());
    await s.run();
    s.store.access = 'denied';
    await s.feature.clear();
    expect(s.mapping.current).toEqual({});
    expect(loadMap<CanonEvent>('calendar').size).toBe(0);
    expect([...s.store.calendars.values()].some((calendar) => calendar.local)).toBe(true);
  });
});

describe('time zones', () => {
  it('settles an event inside the hour the clocks skip after one correction', async () => {
    const s = setup();
    s.server.add(lunch({ start: '2030-03-31T02:30', end: '2030-03-31T03:45' }));
    await s.run();
    const report = await s.run();
    expect(report.errors).toEqual([]);
    quiet(await s.run());
    quiet(await s.run());
  });

  it('keeps an event on an ambiguous hour stable', async () => {
    const s = setup();
    s.server.add(lunch({ start: '2030-10-27T02:30', end: '2030-10-27T03:30' }));
    await s.run();
    quiet(await s.run());
    expect(s.server.find('personal', 'lunch.ics')).toMatchObject({ start: '2030-10-27T02:30' });
  });
});
