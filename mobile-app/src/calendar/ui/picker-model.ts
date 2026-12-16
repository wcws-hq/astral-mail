/**
 * The editor holds civil dates and wall times in the person's SOGo time zone. The native pickers work with a Date and
 * the device's zone, so the picker is told its zone is UTC and is given a Date whose UTC fields hold the wall values.
 */
import { isoDay, parseDay, parseTime } from '../dates';

const MS_PER_MINUTE = 60_000;
const HOUR = 60;

/** The Date to hand a picker for "YYYY-MM-DD" and "HH:MM" (a blank or bad time is midnight). */
export function pickerValue(day: string, time: string): Date {
  const date = parseDay(day) ?? new Date(0);
  const [hour = 0, minute = 0] = parseTime(time) ?? [];
  return new Date(date.getTime() + (hour * HOUR + minute) * MS_PER_MINUTE);
}

/** "YYYY-MM-DD" from what a picker reports. */
export function pickedDay(value: Date): string {
  return isoDay(value);
}

/** "HH:MM" from what a picker reports. */
export function pickedTime(value: Date): string {
  return `${String(value.getUTCHours()).padStart(2, '0')}:${String(value.getUTCMinutes()).padStart(2, '0')}`;
}
