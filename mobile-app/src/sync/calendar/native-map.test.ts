import type { CanonEvent, CanonRepeat } from './canon';
import {
  alarmMinutesOfStore,
  canonFromStoreEvent,
  recurrenceFromRepeat,
  repeatFromRecurrence,
  storeAlarmsFor,
  storeDataFromCanon,
  storePatch,
  type MapContext,
} from './native-map';
import type { StoreAlarm, StoreEvent, StoreRecurrence } from './store';

const BERLIN = 'Europe/Berlin';
const ios: MapContext = { zone: BERLIN, platform: 'ios', deviceZone: 'America/New_York' };
const android: MapContext = { zone: BERLIN, platform: 'android', deviceZone: 'America/New_York' };

const timed: CanonEvent = {
  title: 'Lunch',
  location: 'Cafe',
  notes: 'Bring notes',
  allDay: false,
  start: '2030-06-12T12:00',
  end: '2030-06-12T13:00',
  alarmMinutes: 15,
};

/** The event a phone reports after it was given `data`. */
function stored(item: CanonEvent, ctx: MapContext, alarms: StoreAlarm[] = []): StoreEvent {
  const data = storeDataFromCanon(item, alarms, ctx);
  const { timeZone: _zone, ...rest } = data;
  return { id: 'e1', calendarId: 'c1', ...rest };
}

const rule = (over: Partial<StoreRecurrence> = {}): StoreRecurrence => ({
  frequency: 'daily',
  interval: 1,
  until: null,
  count: null,
  daysOfWeek: [],
  daysOfMonth: [],
  monthsOfYear: [],
  other: false,
  ...over,
});

const repeat = (over: Partial<CanonRepeat> = {}): CanonRepeat => ({
  frequency: 'daily',
  interval: 1,
  days: [],
  monthDays: [],
  count: null,
  until: null,
  ...over,
});

describe('events', () => {
  it('round trip on both platforms, timed and all-day', () => {
    const allDay: CanonEvent = {
      ...timed,
      allDay: true,
      start: '2030-06-12',
      end: '2030-06-14',
      alarmMinutes: null,
    };
    for (const ctx of [ios, android]) {
      for (const item of [timed, allDay, { ...timed, alarmMinutes: 0, location: '', notes: '' }]) {
        expect(canonFromStoreEvent(stored(item, ctx), ctx, false)).toEqual(item);
      }
    }
  });

  it('write the SOGo zone for timed events and the platform convention for all-day events', () => {
    expect(storeDataFromCanon(timed, [], ios)).toMatchObject({
      timeZone: BERLIN,
      start: new Date('2030-06-12T10:00:00.000Z'),
    });
    const allDay = { ...timed, allDay: true, start: '2030-06-12', end: '2030-06-12' };
    expect(storeDataFromCanon(allDay, [], ios).timeZone).toBeNull();
    expect(storeDataFromCanon(allDay, [], android).timeZone).toBe('UTC');
  });
});

describe('alarms', () => {
  const offset = (minutes: number, raw?: unknown): StoreAlarm => ({ offset: -minutes, raw });
  const place: StoreAlarm = { offset: null, raw: { structuredLocation: {} } };

  it('read the first plain alarm before the start', () => {
    expect(alarmMinutesOfStore([])).toBeNull();
    expect(alarmMinutesOfStore([offset(15)])).toBe(15);
    expect(alarmMinutesOfStore([offset(0)])).toBe(0);
    expect(alarmMinutesOfStore([place, offset(30), offset(5)])).toBe(30);
    expect(alarmMinutesOfStore([{ offset: 10 }, place])).toBeNull();
  });

  it('keep the other alarms when the first one changes', () => {
    const extra = offset(60, { relativeOffset: -60, method: 'email' });
    expect(storeAlarmsFor([offset(15), extra, place], 30)).toEqual([{ offset: -30 }, extra, place]);
    expect(storeAlarmsFor([place, offset(15), extra], 30)).toEqual([place, { offset: -30 }, extra]);
  });

  it('keep an alarm that already has the right offset with its own form', () => {
    const own = offset(15, { relativeOffset: -15, method: 'alarm' });
    expect(storeAlarmsFor([own], 15)).toEqual([own]);
  });

  it('remove only the first plain alarm for none, and add one in front when there was none', () => {
    const extra = offset(60);
    expect(storeAlarmsFor([offset(15), extra, place], null)).toEqual([extra, place]);
    expect(storeAlarmsFor([place], null)).toEqual([place]);
    expect(storeAlarmsFor([place], 10)).toEqual([{ offset: -10 }, place]);
  });

  it('never leave negative zero in a canonical alarm', () => {
    expect(Object.is(alarmMinutesOfStore([{ offset: -0 }]), 0)).toBe(true);
  });
});

describe('repeat rules from the phone', () => {
  const day = '2030-06-12';

  it('read daily, weekly, monthly and yearly rules in their plain form', () => {
    expect(repeatFromRecurrence(rule(), day, BERLIN)).toEqual(repeat());
    expect(repeatFromRecurrence(rule({ frequency: 'daily', interval: 3 }), day, BERLIN)).toEqual(
      repeat({ interval: 3 }),
    );
    expect(repeatFromRecurrence(rule({ frequency: 'weekly' }), day, BERLIN)).toEqual(
      repeat({ frequency: 'weekly', days: ['WE'] }),
    );
    expect(repeatFromRecurrence(rule({ frequency: 'monthly' }), day, BERLIN)).toEqual(repeat({ frequency: 'monthly' }));
    expect(repeatFromRecurrence(rule({ frequency: 'yearly' }), day, BERLIN)).toEqual(repeat({ frequency: 'yearly' }));
  });

  it('read weekdays in week order', () => {
    const days = [5, 1, 3].map((weekday) => ({ weekday, weekNumber: 0 }));
    expect(repeatFromRecurrence(rule({ frequency: 'weekly', daysOfWeek: days, interval: 2 }), day, BERLIN)).toEqual(
      repeat({ frequency: 'weekly', interval: 2, days: ['MO', 'WE', 'FR'] }),
    );
  });

  it('read days of the month, leaving out the day of the first event', () => {
    expect(repeatFromRecurrence(rule({ frequency: 'monthly', daysOfMonth: [15, 1] }), day, BERLIN)).toEqual(
      repeat({ frequency: 'monthly', monthDays: [1, 15] }),
    );
    expect(repeatFromRecurrence(rule({ frequency: 'monthly', daysOfMonth: [12] }), day, BERLIN)).toEqual(
      repeat({ frequency: 'monthly' }),
    );
  });

  it('read an end by count or by day in the SOGo zone', () => {
    expect(repeatFromRecurrence(rule({ count: 10 }), day, BERLIN)).toEqual(repeat({ count: 10 }));
    const until = new Date('2030-12-31T23:30:00.000Z');
    expect(repeatFromRecurrence(rule({ until }), day, BERLIN)).toEqual(repeat({ until: '2031-01-01' }));
    expect(repeatFromRecurrence(rule({ until, count: 4 }), day, BERLIN)).toEqual(repeat({ until: '2031-01-01' }));
  });

  it('give up on rules it cannot carry', () => {
    const nth = [{ weekday: 2, weekNumber: 2 }];
    const plainDay = [{ weekday: 2, weekNumber: 0 }];
    expect(repeatFromRecurrence(rule({ frequency: 'monthly', daysOfWeek: nth }), day, BERLIN)).toBeNull();
    expect(repeatFromRecurrence(rule({ frequency: 'weekly', daysOfWeek: nth }), day, BERLIN)).toBeNull();
    expect(repeatFromRecurrence(rule({ frequency: 'monthly', daysOfWeek: plainDay }), day, BERLIN)).toBeNull();
    expect(repeatFromRecurrence(rule({ frequency: 'monthly', daysOfMonth: [-1] }), day, BERLIN)).toBeNull();
    expect(repeatFromRecurrence(rule({ frequency: 'yearly', monthsOfYear: [1, 6] }), day, BERLIN)).toBeNull();
    expect(repeatFromRecurrence(rule({ frequency: 'yearly', monthsOfYear: [7] }), day, BERLIN)).toBeNull();
    expect(repeatFromRecurrence(rule({ frequency: 'daily', daysOfWeek: plainDay }), day, BERLIN)).toBeNull();
    expect(repeatFromRecurrence(rule({ frequency: 'weekly', daysOfMonth: [3] }), day, BERLIN)).toBeNull();
    expect(repeatFromRecurrence(rule({ other: true }), day, BERLIN)).toBeNull();
  });

  it('accept a yearly rule that names the month and day of the first event', () => {
    expect(
      repeatFromRecurrence(rule({ frequency: 'yearly', monthsOfYear: [6], daysOfMonth: [12] }), day, BERLIN),
    ).toEqual(repeat({ frequency: 'yearly' }));
  });
});

describe('repeat rules to the phone', () => {
  it('write every kind of rule and read it back the same', () => {
    const rules: CanonRepeat[] = [
      repeat(),
      repeat({ interval: 2, count: 4 }),
      repeat({ frequency: 'weekly', days: ['MO', 'TH'], until: '2030-12-24' }),
      repeat({ frequency: 'weekly', days: ['WE'], interval: 2 }),
      repeat({ frequency: 'monthly', monthDays: [1, 15] }),
      repeat({ frequency: 'monthly', count: 12 }),
      repeat({ frequency: 'yearly', until: '2035-06-12' }),
    ];
    for (const original of rules) {
      const written = recurrenceFromRepeat(original, BERLIN);
      expect(repeatFromRecurrence(written, '2030-06-12', BERLIN)).toEqual(original);
    }
  });

  it('end a rule at the end of its last day in the SOGo zone', () => {
    expect(recurrenceFromRepeat(repeat({ until: '2030-12-24' }), BERLIN).until?.toISOString()).toBe(
      '2030-12-24T22:59:00.000Z',
    );
  });

  it('carry a repeating event through the phone event and back', () => {
    const series: CanonEvent = { ...timed, repeat: repeat({ frequency: 'weekly', days: ['WE'], count: 5 }) };
    const event = stored(series, ios);
    expect(event.recurrence).toMatchObject({
      frequency: 'weekly',
      count: 5,
      daysOfWeek: [{ weekday: 3, weekNumber: 0 }],
    });
    expect(canonFromStoreEvent(event, ios, false)).toEqual(series);
  });

  it('leave a rule it cannot carry out of the listing unless the event is already synced', () => {
    const event: StoreEvent = { ...stored(timed, ios), recurrence: rule({ other: true }) };
    expect(canonFromStoreEvent(event, ios, false)).toBeNull();
    expect(canonFromStoreEvent(event, ios, true)).toEqual(timed);
  });
});

describe('storePatch', () => {
  it('is empty when nothing differs', () => {
    expect(storePatch(stored(timed, ios), timed, ios)).toEqual({});
  });

  it('names only what changed', () => {
    const existing = stored(timed, ios);
    expect(Object.keys(storePatch(existing, { ...timed, title: 'Dinner' }, ios))).toEqual(['title']);
    expect(Object.keys(storePatch(existing, { ...timed, location: 'Pub', notes: '' }, ios)).sort()).toEqual([
      'location',
      'notes',
    ]);
  });

  it('writes the dates together', () => {
    const patch = storePatch(stored(timed, ios), { ...timed, end: '2030-06-12T14:00' }, ios);
    expect(Object.keys(patch).sort()).toEqual(['allDay', 'end', 'start', 'timeZone']);
    expect(patch.end?.toISOString()).toBe('2030-06-12T12:00:00.000Z');
  });

  it('keeps the extra alarms of the event when it changes the first one', () => {
    const extra: StoreAlarm = { offset: -60, raw: { relativeOffset: -60, method: 'email' } };
    const existing = { ...stored(timed, ios), alarms: [{ offset: -15 }, extra] };
    expect(storePatch(existing, { ...timed, alarmMinutes: 5 }, ios).alarms).toEqual([{ offset: -5 }, extra]);
    expect(storePatch(existing, { ...timed, alarmMinutes: null }, ios).alarms).toEqual([extra]);
  });

  it('does not write an all-day event again when the phone stores its end a little differently', () => {
    const allDay: CanonEvent = { ...timed, allDay: true, start: '2030-06-12', end: '2030-06-13', alarmMinutes: null };
    const existing = stored(allDay, ios);
    const exclusive = { ...existing, end: new Date(existing.end.getTime() + 1000) };
    expect(storePatch(exclusive, allDay, ios)).toEqual({});
  });

  it('clears a repeat the phone has but the synced event does not', () => {
    const existing: StoreEvent = { ...stored(timed, ios), recurrence: rule({ frequency: 'weekly' }) };
    expect(storePatch(existing, timed, ios).recurrence).toBeNull();
  });

  it('leaves a repeat rule it cannot read alone', () => {
    const existing: StoreEvent = { ...stored(timed, ios), recurrence: rule({ other: true }) };
    expect(storePatch(existing, timed, ios)).toEqual({});
  });
});
