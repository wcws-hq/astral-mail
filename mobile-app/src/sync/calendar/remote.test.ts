import { groupCalendars, allCalendars } from '@/calendar/calendars';
import { calendarSettingsFrom } from '@/calendar/settings';
import { ApiError } from '@/core/errors';
import type { RemoteAdapter } from '../core/types';
import { SyncError } from '../feature';
import type { CanonEvent } from './canon';
import { FakeServer, NOW, SERVER_ZONE, fakeEvent, type FakeEvent } from './fakes';
import { createRemoteAdapter, type RemoteApi } from './remote';
import { syncWindow } from './time';

const attendee = { name: 'Ann', email: 'ann@example.com', role: 'req-participant', partstat: 'accepted' };

async function setup(
  prepare: (server: FakeServer) => void = () => undefined,
  api?: (server: FakeServer) => Partial<RemoteApi>,
) {
  const server = new FakeServer();
  prepare(server);
  const settings = calendarSettingsFrom(server.preferences());
  const calendars = allCalendars(groupCalendars(await server.api.fetchCalendars(), 'me'));
  const remote: RemoteAdapter<CanonEvent> = createRemoteAdapter({
    api: { ...server.api, ...api?.(server) },
    calendars,
    timeZone: settings.timeZone,
    defaults: settings.defaults,
    window: syncWindow(new Date(NOW), SERVER_ZONE),
  });
  return { server, remote };
}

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

const timed: CanonEvent = {
  title: 'Lunch',
  location: 'Cafe',
  notes: 'Bring notes',
  allDay: false,
  start: '2030-06-12T12:00',
  end: '2030-06-12T13:00',
  alarmMinutes: 15,
};

describe('list', () => {
  it('reports the active calendars with their rights and the events in them under keys and signatures', async () => {
    const { remote } = await setup((server) => {
      server.calendars.push(
        { id: 'work', name: 'Work', color: '#2EAE82', active: true, owner: 'me', canCreate: true },
        { id: 'team', name: 'Team', color: '#5C9FEA', active: true, owner: 'bob', canCreate: true },
        { id: 'board', name: 'Board', color: '#E4577D', active: true, owner: 'bob', canCreate: false },
        { id: 'holidays', name: 'Holidays', color: '#D8B24A', active: true, owner: 'me', canCreate: true, web: true },
        { id: 'hidden', name: 'Hidden', color: '#8A8396', active: false, owner: 'me', canCreate: true },
      );
      server.add(lunch());
      server.add(lunch({ pid: 'work', id: 'w.ics' }));
      server.add(lunch({ pid: 'hidden', id: 'h.ics' }));
    });
    const listing = await remote.list();
    expect(listing.collections.map((c) => [c.id, c.writable])).toEqual([
      ['personal', true],
      ['work', true],
      ['team', true],
      ['board', false],
      ['holidays', false],
    ]);
    expect(listing.collections[0]).toMatchObject({ name: 'Personal', color: '#8653ED' });
    expect(listing.items.map((row) => [row.key, row.collection])).toEqual([
      ['personal/lunch.ics', 'personal'],
      ['work/w.ics', 'work'],
    ]);
  });

  it('expands a repeating event into one item per occurrence', async () => {
    const { remote } = await setup((server) => {
      server.add(lunch({ id: 'r.ics', occurrences: ['2030-06-12T12:00', '2030-06-19T12:00', '2030-06-26T12:00'] }));
    });
    const keys = (await remote.list()).items.map((row) => row.key);
    expect(keys).toHaveLength(3);
    expect(keys[0]).toMatch(/^personal\/r\.ics#occurence\d+$/);
    expect(new Set(keys).size).toBe(3);
  });

  it('leaves out events outside the window, cancelled events and events the person may not see', async () => {
    const { remote } = await setup((server) => {
      server.add(lunch({ id: 'in.ics' }));
      server.add(lunch({ id: 'old.ics', start: '2030-01-01T12:00', end: '2030-01-01T13:00' }));
      server.add(lunch({ id: 'far.ics', start: '2032-01-01T12:00', end: '2032-01-01T13:00' }));
      server.add(lunch({ id: 'cancelled.ics', status: 0 }));
      server.add(lunch({ id: 'secret.ics', viewable: false }));
    });
    expect((await remote.list()).items.map((row) => row.key)).toEqual(['personal/in.ics']);
  });

  it('gives an unchanged event the same signature and a changed one another, field by field', async () => {
    const changes: Partial<FakeEvent>[] = [
      { title: 'Lunch 2' },
      { start: '2030-06-12T12:30' },
      { end: '2030-06-12T13:30' },
      { allDay: true, start: '2030-06-12', end: '2030-06-12' },
      { location: 'Pub' },
      { status: 2 },
      { comment: 'Other notes' },
      { categories: ['Home'] },
      { nextAlarm: 1_900_000_000 },
      { attendees: [{ ...attendee, partstat: 'declined' }] },
      { userState: 'declined' },
      { classification: 'CONFIDENTIAL' },
    ];
    const { server, remote } = await setup((s) => s.add(lunch()));
    const sigOf = async (): Promise<string> => (await remote.list()).items[0]?.sig ?? '';
    const before = await sigOf();
    expect(await sigOf()).toBe(before);
    const seen = new Set([before]);
    for (const change of changes) {
      const original = { ...(server.find('personal', 'lunch.ics') as FakeEvent) };
      server.edit('personal', 'lunch.ics', change);
      const sig = await sigOf();
      expect(sig).not.toBe(before);
      expect(seen.has(sig)).toBe(false);
      seen.add(sig);
      server.edit('personal', 'lunch.ics', original);
      expect(await sigOf()).toBe(before);
    }
  });

  it('does not ask the server for events when no calendar is active', async () => {
    const { server, remote } = await setup((s) => {
      s.calendars = s.calendars.map((c) => ({ ...c, active: false }));
    });
    const fetchEventsBlocks = jest.spyOn(server.api, 'fetchEventsBlocks');
    expect(await remote.list()).toEqual({ items: [], collections: [] });
    expect(fetchEventsBlocks).not.toHaveBeenCalled();
  });
});

describe('load', () => {
  it('reads the canonical event', async () => {
    const { remote } = await setup((s) => s.add(lunch()));
    expect(await remote.load('personal/lunch.ics')).toEqual(timed);
  });

  it('reads one occurrence through the occurrence address', async () => {
    const { server, remote } = await setup((s) =>
      s.add(lunch({ id: 'r.ics', occurrences: ['2030-06-12T12:00', '2030-06-19T12:00'] })),
    );
    const key = (await remote.list()).items[1]?.key ?? '';
    expect(await remote.load(key)).toMatchObject({ start: '2030-06-19T12:00', end: '2030-06-19T13:00' });
    expect(server.fetches.at(-1)).toBe(key);
  });

  it('answers null when the server says the event is gone and passes other failures on', async () => {
    const { remote } = await setup();
    expect(await remote.load('personal/missing.ics')).toBeNull();
    const failing = await setup(undefined, () => ({
      fetchItem: () => Promise.reject(new ApiError(500, 'oops', 'Server error')),
    }));
    await expect(failing.remote.load('personal/x.ics')).rejects.toThrow('Server error');
  });
});

describe('exists', () => {
  it('asks the server about an event that does not repeat', async () => {
    const { remote } = await setup((s) => s.add(lunch()));
    expect(await remote.exists('personal/lunch.ics')).toBe(true);
    expect(await remote.exists('personal/gone.ics')).toBe(false);
  });

  it('calls an occurrence inside the window that the listing lacks deleted, without asking', async () => {
    const { server, remote } = await setup((s) => s.add(lunch({ id: 'r.ics', occurrences: ['2030-06-12T12:00'] })));
    const epoch = Date.UTC(2030, 5, 20, 10) / 1000;
    expect(await remote.exists(`personal/r.ics#occurence${epoch}`)).toBe(false);
    expect(server.fetches).toEqual([]);
  });

  it('asks for the series when an occurrence is outside the window or near its edge', async () => {
    const { server, remote } = await setup((s) => s.add(lunch({ id: 'r.ics', occurrences: ['2030-06-12T12:00'] })));
    const far = Date.UTC(2032, 0, 5, 10) / 1000;
    const old = Date.UTC(2029, 0, 5, 10) / 1000;
    const edge = syncWindow(new Date(NOW), SERVER_ZONE).from.getTime() / 1000 + 3600;
    for (const epoch of [far, old, edge]) expect(await remote.exists(`personal/r.ics#occurence${epoch}`)).toBe(true);
    expect(server.fetches).toEqual(['personal/r.ics', 'personal/r.ics', 'personal/r.ics']);
    expect(await remote.exists(`personal/gone.ics#occurence${far}`)).toBe(false);
  });

  it('never guesses when the server fails', async () => {
    const { remote } = await setup(undefined, () => ({
      fetchItem: () => Promise.reject(new ApiError(502, 'bad_gateway', 'Bad gateway')),
    }));
    await expect(remote.exists('personal/x.ics')).rejects.toThrow('Bad gateway');
  });
});

describe('create', () => {
  it('saves a new event under a new id and reports its key and the item as it will read back', async () => {
    const { server, remote } = await setup();
    const created = await remote.create('personal', { ...timed, title: ' Lunch ', location: ' Cafe ' });
    expect(created).toEqual({ key: 'personal/new1.ics', sig: '', item: timed });
    const saved = server.saves[0];
    expect(saved).toMatchObject({ pid: 'personal', id: 'new1.ics', isNew: true });
    expect(saved?.payload).toMatchObject({
      summary: 'Lunch',
      location: 'Cafe',
      startDate: '2030-06-12',
      startTime: '12:00',
      alarm: { action: 'display', quantity: 15, unit: 'MINUTES' },
      destinationCalendar: 'personal',
      sendAppointmentNotifications: 0,
    });
    expect(await remote.load(created.key)).toEqual(timed);
  });

  it("keeps no reminder when the phone event has none, whatever the person's default reminder is", async () => {
    const { server, remote } = await setup();
    await remote.create('personal', { ...timed, alarmMinutes: null });
    expect(server.saves[0]?.payload.alarm).toEqual({});
  });

  it('creates a series from a phone event with a repeat and returns the repeat unchanged', async () => {
    const { server, remote } = await setup();
    const repeat = { frequency: 'weekly' as const, interval: 1, days: ['WE'], monthDays: [], count: 3, until: null };
    const created = await remote.create('personal', { ...timed, repeat });
    expect(created.item.repeat).toEqual(repeat);
    expect(server.saves[0]?.payload.repeat).toEqual({
      frequency: 'weekly',
      interval: 1,
      days: [{ day: 'WE' }],
      count: 3,
    });
    expect((await remote.list()).items).toHaveLength(3);
  });

  it('is forbidden when the server would put the event in another calendar', async () => {
    const { remote } = await setup((s) => {
      s.calendars.push({ id: 'board', name: 'Board', color: '#E4577D', active: true, owner: 'bob', canCreate: false });
    });
    await expect(remote.create('board', timed)).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('is forbidden when the server refuses the save', async () => {
    const { remote } = await setup(undefined, () => ({
      saveItem: () => Promise.reject(new ApiError(403, 'forbidden', 'No rights')),
    }));
    const error: unknown = await remote.create('personal', timed).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SyncError);
    expect(error).toMatchObject({ code: 'forbidden' });
  });
});

describe('update', () => {
  it('patches the canonical fields onto the full record and keeps attendees, categories and classification', async () => {
    const { server, remote } = await setup((s) => s.add(lunch({ status: 2 })));
    const result = await remote.update('personal/lunch.ics', {
      ...timed,
      title: 'Dinner',
      start: '2030-06-12T18:00',
      end: '2030-06-12T19:00',
    });
    expect(result).toEqual({
      sig: '',
      item: { ...timed, title: 'Dinner', start: '2030-06-12T18:00', end: '2030-06-12T19:00' },
    });
    const event = server.find('personal', 'lunch.ics');
    expect(event).toMatchObject({
      title: 'Dinner',
      start: '2030-06-12T18:00',
      end: '2030-06-12T19:00',
      comment: 'Bring notes',
    });
    const payload = server.saves[0]?.payload;
    expect(payload?.attendees).toEqual([
      { name: 'Ann', email: 'ann@example.com', role: 'req-participant', partstat: 'accepted' },
    ]);
    expect(payload).toMatchObject({
      categories: ['Work'],
      classification: 'private',
      sendAppointmentNotifications: 0,
      destinationCalendar: 'personal',
    });
    expect(server.saves[0]?.isNew).toBe(false);
  });

  it('keeps an alarm the phone cannot show, changes it when the phone does', async () => {
    const email = { action: 'email', quantity: 1, unit: 'DAYS', reference: 'BEFORE', relation: 'START' };
    const { server, remote } = await setup((s) => s.add(lunch({ alarm: email })));
    await remote.update('personal/lunch.ics', { ...timed, alarmMinutes: null, title: 'A' });
    expect(server.saves[0]?.payload.alarm).toMatchObject({ action: 'email', quantity: 1, unit: 'DAYS' });
    await remote.update('personal/lunch.ics', { ...timed, alarmMinutes: 10 });
    expect(server.saves[1]?.payload.alarm).toMatchObject({ action: 'display', quantity: 10, unit: 'MINUTES' });
  });

  it('saves one occurrence through its own address and leaves the others', async () => {
    const { server, remote } = await setup((s) =>
      s.add(lunch({ id: 'r.ics', occurrences: ['2030-06-12T12:00', '2030-06-19T12:00'] })),
    );
    const items = (await remote.list()).items;
    const second = items[1]?.key ?? '';
    await remote.update(second, { ...timed, title: 'Moved', start: '2030-06-19T15:00', end: '2030-06-19T16:00' });
    expect(server.saves[0]).toMatchObject({ pid: 'personal', id: 'r.ics', occurrenceId: second.split('#')[1] });
    expect(server.saves[0]?.payload.repeat).toBeUndefined();
    const after = await remote.list();
    expect(after.items[0]?.sig).toBe(items[0]?.sig);
    expect(after.items[1]?.sig).not.toBe(items[1]?.sig);
    expect(await remote.load(items[0]?.key ?? '')).toMatchObject({ title: 'Lunch' });
    expect(await remote.load(second)).toMatchObject({ title: 'Moved', start: '2030-06-19T15:00' });
  });

  it('is forbidden for an event the person cannot edit (an invitation they only attend)', async () => {
    const { server, remote } = await setup((s) => s.add(lunch({ editable: false })));
    await expect(remote.update('personal/lunch.ics', { ...timed, title: 'X' })).rejects.toMatchObject({
      code: 'forbidden',
    });
    expect(server.saves).toEqual([]);
  });

  it('is forbidden when the server answers 403 and unavailable when the event is gone', async () => {
    const refusing = await setup(
      (s) => s.add(lunch()),
      () => ({ saveItem: () => Promise.reject(new ApiError(403, 'forbidden', 'No rights')) }),
    );
    await expect(refusing.remote.update('personal/lunch.ics', timed)).rejects.toMatchObject({ code: 'forbidden' });
    const { remote } = await setup();
    await expect(remote.update('personal/gone.ics', timed)).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('saves again once with the conflict check off when the server answers 409', async () => {
    const { server, remote } = await setup((s) => {
      s.add(lunch());
      s.conflictOnce = true;
    });
    await remote.update('personal/lunch.ics', { ...timed, title: 'Dinner' });
    expect(server.saves).toHaveLength(2);
    expect(server.saves[0]?.payload.ignoreConflicts).toBeUndefined();
    expect(server.saves[1]?.payload.ignoreConflicts).toBe(1);
    expect(server.find('personal', 'lunch.ics')?.title).toBe('Dinner');
  });

  it('gives up after the second 409', async () => {
    const { remote } = await setup(
      (s) => s.add(lunch()),
      () => ({
        saveItem: () => Promise.reject(new ApiError(409, 'conflict', 'Busy')),
      }),
    );
    await expect(remote.update('personal/lunch.ics', timed)).rejects.toThrow('Busy');
  });
});

describe('remove', () => {
  it('deletes an event, or one occurrence through its address', async () => {
    const { server, remote } = await setup((s) => {
      s.add(lunch());
      s.add(lunch({ id: 'r.ics', occurrences: ['2030-06-12T12:00', '2030-06-19T12:00'] }));
    });
    await remote.remove('personal/lunch.ics');
    expect(server.find('personal', 'lunch.ics')).toBeUndefined();
    const second = (await remote.list()).items[1]?.key ?? '';
    await remote.remove(second);
    expect(server.deletes).toEqual(['personal/lunch.ics', second]);
    expect((await remote.list()).items).toHaveLength(1);
  });

  it('counts an event that is already gone as deleted', async () => {
    const { remote } = await setup();
    await expect(remote.remove('personal/gone.ics')).resolves.toBeUndefined();
  });

  it('is forbidden when the server refuses', async () => {
    const { remote } = await setup((s) => s.add(lunch({ editable: false })));
    await expect(remote.remove('personal/lunch.ics')).rejects.toMatchObject({ code: 'forbidden' });
  });
});
