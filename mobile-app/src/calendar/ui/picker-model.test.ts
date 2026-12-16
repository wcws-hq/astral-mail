import { pickedDay, pickedTime, pickerValue } from './picker-model';

describe('picker values', () => {
  it('holds the wall clock in the UTC fields of a Date', () => {
    const value = pickerValue('2026-11-15', '09:30');
    expect(value.toISOString()).toBe('2026-11-15T09:30:00.000Z');
    expect(pickedDay(value)).toBe('2026-11-15');
    expect(pickedTime(value)).toBe('09:30');
  });

  it('reads back what a picker reports', () => {
    const picked = new Date(Date.UTC(2027, 0, 5, 17, 5));
    expect(pickedDay(picked)).toBe('2027-01-05');
    expect(pickedTime(picked)).toBe('17:05');
  });

  it('treats a blank time as midnight and keeps small years', () => {
    expect(pickerValue('2026-11-15', '').toISOString()).toBe('2026-11-15T00:00:00.000Z');
    expect(pickedDay(pickerValue('0020-01-02', ''))).toBe('0020-01-02');
  });
});
