import type { RemoteCollection } from '../core/types';
import type { CanonEvent } from './canon';
import { FakeStore, NOW, SERVER_ZONE, memoryMapping } from './fakes';
import { CALENDAR_SUFFIX, createNativeAdapter, removeManagedCalendars } from './native';
import type { StoreAlarm } from './store';
import { syncWindow, timedToNative } from './time';

const personal: RemoteCollection = { id: 'personal', name: 'Personal', color: '#8653ED', writable: true };
const work: RemoteCollection = { id: 'work', name: 'Work', color: '#2EAE82', writable: true };

function setup(known: string[] = [], store = new FakeStore('ios'), mapping = memoryMapping()) {
  const window = syncWindow(new Date(NOW), SERVER_ZONE);
  const native = createNativeAdapter({ store, zone: SERVER_ZONE, window, mapping, known: () => new Set(known) });
  return { store, mapping, native, window };
}

const timed: CanonEvent = {
  title: 'Lunch',
  location: 'Cafe',
  notes: 'Bring notes',
  allDay: false,
  start: '2030-06-12T12:00',
  end: '2030-06-12T13:00',
  alarmMinutes: 15,
};

const at = (start: string, end: string) => {
  const span = timedToNative(start, end, SERVER_ZONE);
  return { start: span.start, end: span.end };
};

describe('prepare', () => {
  it('needs full calendar access', async () => {
    const { store, native } = setup();
    store.access = 'denied';
    await expect(native.prepare([personal])).rejects.toMatchObject({ code: 'permission' });
    store.access = 'undetermined';
    await expect(native.prepare([personal])).rejects.toMatchObject({ code: 'permission' });
    expect(store.log).toEqual([]);
  });

  it('creates one local calendar per server calendar, titled and colored, and remembers which is which', async () => {
    const { store, native, mapping } = setup();
    await native.prepare([personal, work]);
    const ours = [...store.calendars.values()].filter((calendar) => calendar.local);
    expect(ours.map((calendar) => [calendar.title, calendar.color])).toEqual([
      [`Personal${CALENDAR_SUFFIX}`, '#8653ED'],
      [`Work${CALENDAR_SUFFIX}`, '#2EAE82'],
    ]);
    expect(Object.keys(mapping.current)).toEqual(['personal', 'work']);
    expect(store.calendars.get('icloud')).toEqual({ id: 'icloud', title: 'Home', color: '#112233', local: false });
  });

  it('writes nothing when everything is in place', async () => {
    const { store, native } = setup();
    await native.prepare([personal]);
    const before = store.log.length;
    await native.prepare([personal]);
    expect(store.log).toHaveLength(before);
  });

  it('renames and recolors a calendar the server changed', async () => {
    const { store, native, mapping } = setup();
    await native.prepare([personal]);
    await native.prepare([{ ...personal, name: 'Private', color: '#E4577D' }]);
    expect(store.calendars.get(mapping.current.personal ?? '')).toMatchObject({
      title: `Private${CALENDAR_SUFFIX}`,
      color: '#E4577D',
    });
  });

  it('does not recolor for a difference the phone introduces itself', async () => {
    const { store, native, mapping } = setup();
    await native.prepare([personal]);
    const id = mapping.current.personal ?? '';
    store.calendars.set(id, { ...(store.calendars.get(id) ?? { id, title: '', local: true }), color: '#8653EE' });
    const before = store.log.length;
    await native.prepare([personal]);
    expect(store.log).toHaveLength(before);
  });

  it('puts a calendar the person renamed on the phone back', async () => {
    const { store, native, mapping } = setup();
    await native.prepare([personal]);
    const id = mapping.current.personal ?? '';
    store.calendars.set(id, { id, title: 'My stuff', color: '#8653ED', local: true });
    await native.prepare([personal]);
    expect(store.calendars.get(id)?.title).toBe(`Personal${CALENDAR_SUFFIX}`);
  });

  it('creates a calendar again when the person deleted it', async () => {
    const { store, native, mapping } = setup();
    await native.prepare([personal]);
    const first = mapping.current.personal ?? '';
    store.calendars.delete(first);
    await native.prepare([personal]);
    expect(mapping.current.personal).not.toBe(first);
    expect(store.calendars.get(mapping.current.personal ?? '')?.title).toBe(`Personal${CALENDAR_SUFFIX}`);
  });

  it('adopts its calendars by title when the mapping is lost, without creating duplicates', async () => {
    const { store, native, mapping } = setup();
    await native.prepare([personal, work]);
    const ids = { ...mapping.current };
    mapping.clear();
    const again = setup([], store, mapping);
    await again.native.prepare([personal, work]);
    expect(mapping.current).toEqual(ids);
    expect([...store.calendars.values()].filter((calendar) => calendar.local)).toHaveLength(2);
  });

  it('never adopts a calendar that is not in a local source, even with our title', async () => {
    const { store, native, mapping } = setup();
    store.calendars.set('icloud2', {
      id: 'icloud2',
      title: `Personal${CALENDAR_SUFFIX}`,
      color: '#8653ED',
      local: false,
    });
    await native.prepare([personal]);
    expect(mapping.current.personal).not.toBe('icloud2');
    expect(store.calendars.get('icloud2')?.local).toBe(false);
  });

  it('never touches a calendar that is not ours, even when the mapping names it', async () => {
    const { store, native } = setup([], new FakeStore('ios'), memoryMapping({ gone: 'icloud', personal: 'icloud' }));
    await native.prepare([personal]);
    expect(store.calendars.get('icloud')).toEqual({ id: 'icloud', title: 'Home', color: '#112233', local: false });
    expect(store.log.some((entry) => entry.includes('icloud'))).toBe(false);
  });

  it('removes the calendar of a server calendar that is no longer listed', async () => {
    const { store, native, mapping } = setup();
    await native.prepare([personal, work]);
    const workId = mapping.current.work ?? '';
    await native.prepare([personal]);
    expect(store.calendars.has(workId)).toBe(false);
    expect(Object.keys(mapping.current)).toEqual(['personal']);
  });

  it('cannot start on a phone without a local source and creates nothing', async () => {
    const { store, native, mapping } = setup();
    store.hasLocalSource = false;
    await expect(native.prepare([personal])).rejects.toMatchObject({ code: 'no-local-source' });
    expect(mapping.current).toEqual({});
    expect([...store.calendars.values()].some((calendar) => calendar.local)).toBe(false);
  });
});

describe('list', () => {
  it('reports the events of our calendars under the server calendar id', async () => {
    const { store, native } = setup();
    await native.prepare([personal, work]);
    store.add(`Personal${CALENDAR_SUFFIX}`, { title: 'A', ...at('2030-06-12T10:00', '2030-06-12T11:00') });
    store.add(`Work${CALENDAR_SUFFIX}`, { title: 'B', ...at('2030-06-13T10:00', '2030-06-13T11:00') });
    store.add('Home', { title: 'Not ours', ...at('2030-06-12T10:00', '2030-06-12T11:00') });
    const listed = await native.list();
    expect(listed.map((entry) => [entry.collection, entry.item.title, entry.item.start])).toEqual([
      ['personal', 'A', '2030-06-12T10:00'],
      ['work', 'B', '2030-06-13T10:00'],
    ]);
  });

  it('is empty before any calendar exists', async () => {
    const { native } = setup();
    expect(await native.list()).toEqual([]);
  });

  it('reports a repeating event once, as the series it is, even though the phone returns every occurrence', async () => {
    const { store, native } = setup();
    await native.prepare([personal]);
    const id = store.add(`Personal${CALENDAR_SUFFIX}`, {
      title: 'Weekly',
      ...at('2030-06-12T09:00', '2030-06-12T10:00'),
      recurrence: {
        frequency: 'weekly',
        interval: 1,
        until: null,
        count: 4,
        daysOfWeek: [{ weekday: 3, weekNumber: 0 }],
        daysOfMonth: [],
        monthsOfYear: [],
        other: false,
      },
    });
    const listed = await native.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      nativeId: id,
      item: { title: 'Weekly', start: '2030-06-12T09:00', repeat: { frequency: 'weekly', days: ['WE'], count: 4 } },
    });
  });

  it('leaves out a repeating event whose rule cannot be carried unless the id map already knows it', async () => {
    const stranger = setup();
    await stranger.native.prepare([personal]);
    const rule = {
      frequency: 'monthly' as const,
      interval: 1,
      until: null,
      count: null,
      daysOfWeek: [{ weekday: 2, weekNumber: 2 }],
      daysOfMonth: [],
      monthsOfYear: [],
      other: false,
    };
    const id = stranger.store.add(`Personal${CALENDAR_SUFFIX}`, {
      title: 'Second Tuesday',
      ...at('2030-06-11T09:00', '2030-06-11T10:00'),
      recurrence: rule,
    });
    expect(await stranger.native.list()).toEqual([]);
    const synced = setup([id], stranger.store, stranger.mapping);
    await synced.native.prepare([personal]);
    const listed = await synced.native.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.item.repeat).toBeUndefined();
  });

  it('finds a known event outside the window, so it is never taken for a deleted one', async () => {
    const stranger = setup();
    await stranger.native.prepare([personal]);
    const far = stranger.store.add(`Personal${CALENDAR_SUFFIX}`, {
      title: 'Far',
      ...at('2033-06-12T10:00', '2033-06-12T11:00'),
    });
    const old = stranger.store.add(`Personal${CALENDAR_SUFFIX}`, {
      title: 'Old',
      ...at('2029-01-12T10:00', '2029-01-12T11:00'),
    });
    expect(await stranger.native.list()).toEqual([]);
    const synced = setup([far, old, 'deleted-on-the-phone'], stranger.store, stranger.mapping);
    await synced.native.prepare([personal]);
    expect((await synced.native.list()).map((entry) => entry.item.title).sort()).toEqual(['Far', 'Old']);
  });

  it('does not report a known event the person moved to a calendar that is not ours', async () => {
    const { store, native } = setup();
    await native.prepare([personal]);
    const id = store.add(`Personal${CALENDAR_SUFFIX}`, {
      title: 'Moved',
      ...at('2030-06-12T10:00', '2030-06-12T11:00'),
    });
    store.edit(id, { calendarId: 'icloud' });
    const synced = setup([id], store, setup().mapping);
    expect(await synced.native.list()).toEqual([]);
  });
});

describe('create, update and remove', () => {
  it('creates an event in the calendar of the collection', async () => {
    const { store, native } = setup();
    await native.prepare([personal, work]);
    const id = await native.create('work', timed);
    const event = store.events.get(id);
    expect(store.calendars.get(event?.calendarId ?? '')?.title).toBe(`Work${CALENDAR_SUFFIX}`);
    expect(event).toMatchObject({
      title: 'Lunch',
      location: 'Cafe',
      notes: 'Bring notes',
      alarms: [{ offset: -15 }],
    });
    expect((await native.list())[0]?.item).toEqual(timed);
  });

  it('cannot create in a calendar that was not prepared', async () => {
    const { native } = setup();
    await expect(native.create('personal', timed)).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('writes only the fields that changed', async () => {
    const { store, native } = setup();
    await native.prepare([personal]);
    const id = await native.create('personal', timed);
    store.log.length = 0;
    await native.update(id, timed);
    expect(store.log).toEqual([]);
    await native.update(id, { ...timed, title: 'Dinner' });
    await native.update(id, { ...timed, title: 'Dinner', end: '2030-06-12T14:00' });
    expect(store.log).toEqual([`updateEvent ${id} title`, `updateEvent ${id} allDay,start,end,timeZone`]);
    expect((await native.list())[0]?.item).toMatchObject({ title: 'Dinner', end: '2030-06-12T14:00' });
  });

  it('keeps the other alarms of the event', async () => {
    const { store, native } = setup();
    await native.prepare([personal]);
    const id = await native.create('personal', timed);
    const extra: StoreAlarm = { offset: -60, raw: { relativeOffset: -60, method: 'email' } };
    const event = store.events.get(id);
    if (event) store.events.set(id, { ...event, alarms: [...event.alarms, extra] });
    await native.update(id, { ...timed, alarmMinutes: 30 });
    expect(store.events.get(id)?.alarms).toEqual([{ offset: -30 }, extra]);
  });

  it("turns a timed event into an all-day event with the phone's convention", async () => {
    const { store, native } = setup();
    await native.prepare([personal]);
    const id = await native.create('personal', timed);
    await native.update(id, { ...timed, allDay: true, start: '2030-06-12', end: '2030-06-13', alarmMinutes: null });
    expect(store.events.get(id)).toMatchObject({ allDay: true });
    expect((await native.list())[0]?.item).toMatchObject({ allDay: true, start: '2030-06-12', end: '2030-06-13' });
  });

  it('fails clearly when the event is gone from the phone', async () => {
    const { native } = setup();
    await native.prepare([personal]);
    await expect(native.update('nothing', timed)).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('removes an event, and a calendar with everything in it', async () => {
    const { store, native, mapping } = setup();
    await native.prepare([personal, work]);
    const id = await native.create('personal', timed);
    await native.create('work', timed);
    await native.remove(id);
    expect(store.events.has(id)).toBe(false);
    await native.removeCollection('work');
    expect(store.titles(`Work${CALENDAR_SUFFIX}`)).toEqual([]);
    expect([...store.calendars.values()].some((calendar) => calendar.title === `Work${CALENDAR_SUFFIX}`)).toBe(false);
    expect(Object.keys(mapping.current)).toEqual(['personal']);
    await expect(native.removeCollection('work')).resolves.toBeUndefined();
  });
});

describe('removeManagedCalendars', () => {
  it('removes our calendars, mapped or found by title, and nothing else', async () => {
    const { store, native, mapping } = setup();
    await native.prepare([personal, work]);
    store.calendars.set('stray', { id: 'stray', title: `Old${CALENDAR_SUFFIX}`, color: '#000000', local: true });
    store.calendars.set('mine', { id: 'mine', title: 'Mine', color: '#000000', local: true });
    await removeManagedCalendars(store, mapping);
    expect([...store.calendars.keys()].sort()).toEqual(['icloud', 'mine']);
    expect(mapping.current).toEqual({});
  });
});
