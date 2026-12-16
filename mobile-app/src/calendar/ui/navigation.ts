/** Where the calendar screens go to. One place for the route names and their params. */
import { router } from 'expo-router';
import { dayKey } from '../dates';

/** The first value of a route param, which expo-router gives as a string or a list. */
export function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export function openEvent(ref: { pid: string; id: string; occurrenceId: string }): void {
  router.push({
    pathname: '/calendar-event',
    params: { pid: ref.pid, id: ref.id, ...(ref.occurrenceId ? { occ: ref.occurrenceId } : {}) },
  });
}

/** The editor for a new event on a day, at a time ("HH:MM") or all day. */
export function newEventOn(day: Date, options: { time?: string; allDay?: boolean } = {}): void {
  router.push({
    pathname: '/calendar-edit',
    params: {
      day: dayKey(day),
      ...(options.time ? { time: options.time } : {}),
      ...(options.allDay ? { allDay: '1' } : {}),
    },
  });
}

export function editEvent(ref: { pid: string; id: string; occurrenceId: string }): void {
  router.push({
    pathname: '/calendar-edit',
    params: { pid: ref.pid, id: ref.id, ...(ref.occurrenceId ? { occ: ref.occurrenceId } : {}) },
  });
}

/** Back to where the screen was opened from; to the calendar when it was opened directly. */
export function leave(): void {
  if (router.canGoBack()) router.back();
  else router.replace('/calendar');
}
