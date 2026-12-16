/**
 * Pure logic for scheduled sending: quick times in the user's SOGo time zone, custom date and time handling, validation and
 * the request the backend queues (the composed message, its attachment names and where the saved draft is).
 */
import { zonedParts } from './format';
import type { Formatter } from './format';
import { messageSegments } from './paths';
import { savePayload } from './compose-model';
import type { ComposeModel } from './compose-model';

export interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

export interface QuickPick {
  id: string;
  label: string;
  at: number;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const MONDAY = 1;
const HALF_MINUTE_MS = 30_000;
const MORNING_HOUR = 8;
/** The first of these that is at least an hour away is offered as "Later today". */
const LATER_TODAY_HOURS = [17, 20];
/** Earliest accepted send time, matching the backend. */
const MIN_LEAD_MINUTES = 1;
const DATE_INPUT = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_INPUT = /^(\d{2}):(\d{2})$/;

/** Time zone used for scheduling: the SOGo preference, else the browser's. */
export function effectiveTimeZone(preference: string | null | undefined): string {
  return preference || Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Epoch ms of a wall-clock time in a zone, or null when that time does not exist there (clocks skipping forward). */
export function zonedTimeToEpoch({ year, month, day, hour, minute }: WallClock, timeZone: string): number | null {
  const wanted = Date.UTC(year, month - 1, day, hour, minute);
  const offsetAt = (epoch: number): number => {
    const parts = zonedParts(new Date(epoch), timeZone);
    return (
      Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) -
      Math.floor(epoch / MINUTE_MS) * MINUTE_MS
    );
  };
  // Two passes settle the offset around a daylight saving change; the earlier instant wins an ambiguous time.
  let epoch = wanted - offsetAt(wanted);
  epoch = wanted - offsetAt(epoch);
  const back = zonedParts(new Date(epoch), timeZone);
  const matches =
    back.year === year && back.month === month && back.day === day && back.hour === hour && back.minute === minute;
  return matches ? epoch : null;
}

/** Calendar date `days` after a date, as {year, month, day}. */
export function addDays(
  { year, month, day }: { year: number; month: number; day: number },
  days: number,
): { year: number; month: number; day: number } {
  const moved = new Date(Date.UTC(year, month - 1, day) + days * DAY_MS);
  return { year: moved.getUTCFullYear(), month: moved.getUTCMonth() + 1, day: moved.getUTCDate() };
}

/**
 * Quick choices: "Later today" (17:00, else 20:00, when at least an hour away), "Tomorrow morning" (08:00) and
 * "Monday morning" (08:00 on the next Monday that is not tomorrow). All in `timeZone`.
 * `now` is epoch ms, `timeZone` an IANA zone.
 */
export function quickPicks(now: number, timeZone: string): QuickPick[] {
  const today = zonedParts(new Date(now), timeZone);
  const picks: QuickPick[] = [];
  for (const hour of LATER_TODAY_HOURS) {
    const at = zonedTimeToEpoch({ ...today, hour, minute: 0 }, timeZone);
    if (at !== null && at - now >= HOUR_MS) {
      picks.push({ id: 'later', label: 'Later today', at });
      break;
    }
  }
  const morning = (days: number): number | null =>
    zonedTimeToEpoch({ ...addDays(today, days), hour: MORNING_HOUR, minute: 0 }, timeZone);
  const tomorrow = morning(1);
  if (tomorrow !== null) picks.push({ id: 'tomorrow', label: 'Tomorrow morning', at: tomorrow });
  const untilMonday = (MONDAY - today.weekday + 7) % 7 || 7;
  const monday = untilMonday === 1 ? null : morning(untilMonday);
  if (monday !== null) picks.push({ id: 'monday', label: 'Monday morning', at: monday });
  return picks;
}

/**
 * Reads the date and time inputs (YYYY-MM-DD and HH:MM) in a zone.
 */
export function parseCustomTime(
  dateText: unknown,
  timeText: unknown,
  timeZone: string,
): { at: number } | { error: string } {
  const date = DATE_INPUT.exec(String(dateText));
  const time = TIME_INPUT.exec(String(timeText));
  if (!date || !time) return { error: 'Choose a date and a time.' };
  const fields: WallClock = {
    year: Number(date[1]),
    month: Number(date[2]),
    day: Number(date[3]),
    hour: Number(time[1]),
    minute: Number(time[2]),
  };
  const valid = new Date(Date.UTC(fields.year, fields.month - 1, fields.day));
  if (
    valid.getUTCMonth() + 1 !== fields.month ||
    valid.getUTCDate() !== fields.day ||
    fields.hour > 23 ||
    fields.minute > 59
  ) {
    return { error: 'That date or time is not valid.' };
  }
  const at = zonedTimeToEpoch(fields, timeZone);
  if (at === null)
    return { error: 'That time does not exist in your time zone because the clocks change then. Choose another time.' };
  return { at };
}

/** An error message when `at` is not a usable send time, otherwise null. */
export function validateSendTime(at: number, now: number, maxHours: number): string | null {
  if (!Number.isFinite(at)) return 'Choose a date and a time.';
  if (at < now + MIN_LEAD_MINUTES * MINUTE_MS) return 'Choose a time at least a minute from now.';
  if (at > now + maxHours * HOUR_MS) return `Choose a time within the next ${describeHorizon(maxHours)}.`;
  return null;
}

function describeHorizon(hours: number): string {
  if (hours % 24 === 0) return hours === 24 ? 'day' : `${hours / 24} days`;
  return `${hours} hours`;
}

/** "YYYY-MM-DD" of an instant as seen in a zone, for the date input's value, min and max. */
export function dateInputValue(epoch: number, timeZone: string): string {
  const parts = zonedParts(new Date(epoch), timeZone);
  return `${String(parts.year).padStart(4, '0')}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

/** "HH:MM" of an instant as seen in a zone, for the time input's value. */
export function timeInputValue(epoch: number, timeZone: string): string {
  const parts = zonedParts(new Date(epoch), timeZone);
  return `${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`;
}

/** Short zone name such as "CET" or "GMT+1" at a given instant. */
export function zoneAbbreviation(epoch: number, timeZone: string, language = 'en'): string {
  const part = new Intl.DateTimeFormat(language, { timeZone, timeZoneName: 'short' })
    .formatToParts(new Date(epoch))
    .find((entry) => entry.type === 'timeZoneName');
  return part?.value ?? timeZone;
}

/**
 * The exact time the person is agreeing to: "Friday, January 3, 2030 at 8:00 AM CET (Europe/Paris)".
 * `formatter` comes from makeFormatter (format).
 */
export function describeSendTime(epoch: number, formatter: Formatter, timeZone: string): string {
  const date = new Date(epoch);
  const zone = zoneAbbreviation(epoch, timeZone, formatter.language);
  return `${formatter.longDate(date)} at ${formatter.time(date)} ${zone === timeZone ? zone : `${zone} (${timeZone})`}`;
}

/** "Fri Jan 3, 2030 8:00 AM CET": compact form for lists and toasts. */
export function shortSendTime(epoch: number, formatter: Formatter, timeZone: string): string {
  const date = new Date(epoch);
  const weekday = new Intl.DateTimeFormat(formatter.language, { timeZone, weekday: 'short' }).format(date);
  return `${weekday} ${formatter.dateTime(date)} ${zoneAbbreviation(epoch, timeZone, formatter.language)}`;
}

/** "in 5 minutes", "in 2 hours", "in 3 days" for the time left until a send; "any moment now" under half a minute. */
export function describeCountdown(msLeft: number): string {
  if (msLeft < HALF_MINUTE_MS) return 'any moment now';
  const minutes = Math.max(1, Math.round(msLeft / MINUTE_MS));
  const plural = (count: number, unit: string): string => `in ${count} ${unit}${count === 1 ? '' : 's'}`;
  if (minutes < 60) return plural(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (hours < 48) return plural(hours, 'hour');
  return plural(Math.round(hours / 24), 'day');
}

/**
 * Body of POST /api/scheduled: the composed message (the fields the composer sends to SOGo, without the S/MIME flags), the
 * file names of its attachments, and where the saved draft is, so the server can fetch the files with the live session.
 * `sendAt` is epoch ms; `saved` is the Drafts folder path and the saved draft's uid.
 */
export function scheduleRequest(
  draft: { accountId: string; mailboxPath: string; draftId: string },
  model: Omit<ComposeModel, 'attachments'> & { attachments: { filename: string; status?: string }[] },
  sendAt: number,
  saved: { folder: string; uid: number | null },
) {
  const { from, replyTo, to, cc, bcc, subject, priority, receipt, isHTML, text } = savePayload(model);
  const attachments = model.attachments.filter((file) => file.status !== 'error').map((file) => file.filename);
  if (attachments.length > 0 && saved.uid === null)
    throw new Error('Save the draft and try again, so its attachments can be read.');
  return {
    sendAt: new Date(sendAt).toISOString(),
    message: { from, ...(replyTo ? { replyTo } : {}), to, cc, bcc, subject, priority, receipt, isHTML, text },
    attachments,
    ...(saved.uid === null
      ? {}
      : {
          draft: {
            accountId: String(draft.accountId),
            folder: saved.folder,
            uid: saved.uid,
            draftId: draft.draftId,
            segments: ['Mail', ...messageSegments(draft.accountId, saved.folder, saved.uid)],
          },
        }),
  };
}
