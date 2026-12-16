import {
  REPEAT_PRESETS,
  defaultRepeat,
  describeRepeat,
  presetOfRepeat,
  repeatFromPreset,
  repeatFromView,
  repeatToPayload,
  validateRepeat,
  type RepeatModel,
} from './recurrence';

const repeat = (changes: Partial<RepeatModel>): RepeatModel => ({ ...defaultRepeat(), ...changes });

describe('recurrence', () => {
  it('builds no payload when the event does not repeat', () => {
    expect(repeatToPayload(defaultRepeat())).toBeUndefined();
  });

  it('builds a weekly rule with days and an end', () => {
    const model = repeat({ frequency: 'weekly', interval: 2, days: ['FR', 'MO'], end: 'count', count: 6 });
    expect(repeatToPayload(model)).toEqual({
      frequency: 'weekly',
      interval: 2,
      days: [{ day: 'MO' }, { day: 'FR' }],
      count: 6,
    });
  });

  it('builds monthly rules by day of month and by weekday position', () => {
    const base = repeat({ frequency: 'monthly' });
    expect(repeatToPayload({ ...base, monthMode: 'same' })).toEqual({ frequency: 'monthly', interval: 1 });
    expect(repeatToPayload({ ...base, monthMode: 'bymonthday', monthdays: [15, 1] })).toEqual({
      frequency: 'monthly',
      interval: 1,
      monthdays: [1, 15],
    });
    expect(repeatToPayload({ ...base, monthMode: 'byday', monthOccurrence: '-1', monthDay: 'FR' })).toEqual({
      frequency: 'monthly',
      interval: 1,
      days: [{ day: 'FR', occurrence: '-1' }],
    });
    expect(repeatToPayload({ ...base, monthMode: 'byday', monthOccurrence: '-1', monthDay: 'relative' })).toEqual({
      frequency: 'monthly',
      interval: 1,
      monthdays: [-1],
    });
  });

  it('builds yearly rules and an until date', () => {
    const model = repeat({
      frequency: 'yearly',
      months: [12, 3],
      yearByDay: true,
      monthOccurrence: '2',
      monthDay: 'TU',
      end: 'until',
      until: '2030-01-31',
    });
    expect(repeatToPayload(model)).toEqual({
      frequency: 'yearly',
      interval: 1,
      months: [3, 12],
      days: [{ day: 'TU', occurrence: '2' }],
      until: '2030-01-31',
    });
  });

  it('sends only dates for custom repeats', () => {
    const model = repeat({ frequency: 'custom', dates: [{ date: '2026-12-01', time: '09:00' }] });
    expect(repeatToPayload(model)).toEqual({ frequency: 'custom', dates: [{ date: '2026-12-01', time: '09:00' }] });
  });

  it('reads SOGo view data back into the editor model', () => {
    const weekly = repeatFromView({ frequency: 'weekly', interval: 2, days: [{ day: 'MO' }, { day: 'WE' }], count: 4 });
    expect(weekly.frequency).toBe('weekly');
    expect(weekly.days).toEqual(['MO', 'WE']);
    expect(weekly.end).toBe('count');
    const monthly = repeatFromView({
      frequency: 'monthly',
      interval: 1,
      days: [{ day: 'FR', occurrence: -1 }],
      until: '2027-05-04T23:59+00:00',
    });
    expect(monthly.monthMode).toBe('byday');
    expect(monthly.monthOccurrence).toBe('-1');
    expect(monthly.until).toBe('2027-05-04');
    expect(monthly.end).toBe('until');
    expect(repeatFromView({ dates: ['2026-12-01T09:30+00:00'] }).dates).toEqual([
      { date: '2026-12-01', time: '09:30' },
    ]);
    expect(repeatFromView(undefined).frequency).toBe('never');
  });

  it('round-trips through view and payload', () => {
    const payload = { frequency: 'monthly', interval: 3, monthdays: [5, 20], count: 8 };
    expect(repeatToPayload(repeatFromView(payload))).toEqual(payload);
  });

  it('validates repeats', () => {
    const base = repeat({ frequency: 'monthly', monthMode: 'bymonthday' });
    expect(validateRepeat(base, '2026-11-13')).toHaveLength(1);
    expect(
      validateRepeat(repeat({ frequency: 'daily', end: 'until', until: '2026-11-01' }), '2026-11-13'),
    ).toHaveLength(1);
    expect(
      validateRepeat(repeat({ frequency: 'daily', end: 'until', until: '2026-11-20' }), '2026-11-13'),
    ).toHaveLength(0);
    expect(validateRepeat(repeat({ frequency: 'custom' }), '')).toHaveLength(1);
    expect(validateRepeat(repeat({ frequency: 'daily', end: 'count', count: 0 }), '')).toHaveLength(1);
  });

  it('describes rules in words', () => {
    expect(describeRepeat(defaultRepeat())).toBe('Does not repeat');
    expect(
      describeRepeat(repeat({ frequency: 'weekly', interval: 2, days: ['MO', 'FR'], end: 'count', count: 10 })),
    ).toBe('Every 2 weeks on Monday and Friday, 10 times');
    expect(
      describeRepeat(repeat({ frequency: 'monthly', monthMode: 'byday', monthOccurrence: '-1', monthDay: 'FR' })),
    ).toBe('Every month on the last Friday');
    expect(describeRepeat(repeat({ frequency: 'yearly', months: [3, 9], end: 'until', until: '2030-01-01' }))).toBe(
      'Every year in March and September, until 2030-01-01',
    );
  });
});

describe('repeat presets', () => {
  it('lists never, daily, weekly, every 2 weeks, monthly and yearly', () => {
    expect(REPEAT_PRESETS.map((preset) => preset.id)).toEqual([
      'never',
      'daily',
      'weekly',
      'biweekly',
      'monthly',
      'yearly',
    ]);
  });

  it('builds the plain rule of each choice', () => {
    expect(repeatToPayload(repeatFromPreset('never'))).toBeUndefined();
    expect(repeatToPayload(repeatFromPreset('daily'))).toEqual({ frequency: 'daily', interval: 1 });
    expect(repeatToPayload(repeatFromPreset('weekly'))).toEqual({ frequency: 'weekly', interval: 1 });
    expect(repeatToPayload(repeatFromPreset('biweekly'))).toEqual({ frequency: 'weekly', interval: 2 });
    expect(repeatToPayload(repeatFromPreset('monthly'))).toEqual({ frequency: 'monthly', interval: 1 });
    expect(repeatToPayload(repeatFromPreset('yearly'))).toEqual({ frequency: 'yearly', interval: 1 });
  });

  it('gives each choice back', () => {
    for (const { id } of REPEAT_PRESETS) expect(presetOfRepeat(repeatFromPreset(id))).toBe(id);
  });

  it('returns custom for any other rule', () => {
    expect(presetOfRepeat(repeat({ frequency: 'custom' }))).toBe('custom');
    expect(presetOfRepeat(repeat({ frequency: 'daily', interval: 3 }))).toBe('custom');
    expect(presetOfRepeat(repeat({ frequency: 'weekly', days: ['MO', 'FR'] }))).toBe('custom');
    expect(presetOfRepeat(repeat({ frequency: 'daily', end: 'count', count: 5 }))).toBe('custom');
    expect(presetOfRepeat(repeat({ frequency: 'monthly', monthMode: 'byday' }))).toBe('custom');
    expect(presetOfRepeat(repeat({ frequency: 'yearly', months: [3] }))).toBe('custom');
    expect(presetOfRepeat(repeat({ frequency: 'monthly', interval: 2 }))).toBe('custom');
  });

  it('reads a weekly rule from SOGo as the weekly choice', () => {
    expect(presetOfRepeat(repeatFromView({ frequency: 'weekly', interval: 1 }))).toBe('weekly');
  });
});
