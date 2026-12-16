/**
 * Recurrence rules: converting between SOGo's `repeat` JSON and the editor model, validating, and
 * describing a rule in words. Derived from UI/Scheduler/UIxRecurrenceEditor.m and
 * SoObjects/Appointments/iCalRepeatableEntityObject+SOGo.m (view: attributesInContext, save: setAttributes)
 * and js/Scheduler/Component.service.js ($save, init). Port of web/js/views/calendar/recurrence.js.
 */
import { WEEKDAY_CODES, isoDay, parseDay, parseTime, parseViewDate } from './dates';

export type Frequency = 'never' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'custom';

export const OCCURRENCES = [
  { value: '1', label: 'First' },
  { value: '2', label: 'Second' },
  { value: '3', label: 'Third' },
  { value: '4', label: 'Fourth' },
  { value: '5', label: 'Fifth' },
  { value: '-1', label: 'Last' },
] as const;
export const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
/** Value SOGo uses for "day of the month" in the monthly "the Nth <day>" choice (valueForMonthlyDay). */
export const RELATIVE_DAY = 'relative';

export interface RepeatDate {
  /** "YYYY-MM-DD" */
  date: string;
  /** "HH:MM" */
  time: string;
}

export interface RepeatModel {
  frequency: Frequency;
  interval: number;
  days: string[];
  monthMode: 'same' | 'bymonthday' | 'byday';
  monthdays: number[];
  monthOccurrence: string;
  monthDay: string;
  months: number[];
  yearByDay: boolean;
  end: 'never' | 'count' | 'until';
  count: number;
  until: string;
  dates: RepeatDate[];
}

export interface RepeatPayload {
  frequency: Exclude<Frequency, 'never'>;
  interval?: number;
  days?: { day: string; occurrence?: string }[];
  monthdays?: number[];
  months?: number[];
  count?: number;
  until?: string;
  dates?: RepeatDate[];
}

/** A repeat model for an event that does not repeat. */
export function defaultRepeat(): RepeatModel {
  return {
    frequency: 'never',
    interval: 1,
    days: [],
    monthMode: 'same',
    monthdays: [],
    monthOccurrence: '1',
    monthDay: 'MO',
    months: [],
    yearByDay: false,
    end: 'never',
    count: 10,
    until: '',
    dates: [],
  };
}

function numberList(value: unknown): number[] {
  return Array.isArray(value) ? value.map(Number).filter(Number.isFinite) : [];
}

interface RawRepeat {
  frequency?: unknown;
  interval?: unknown;
  days?: { day?: unknown; occurrence?: unknown }[];
  monthdays?: unknown;
  months?: unknown;
  count?: unknown;
  until?: unknown;
  dates?: unknown[];
}

/** Builds the editor model from the `repeat` object of an event view. */
export function repeatFromView(repeat: RawRepeat | null | undefined): RepeatModel {
  const model = defaultRepeat();
  if (!repeat || typeof repeat !== 'object') return model;
  if (Array.isArray(repeat.dates)) {
    model.frequency = 'custom';
    model.dates = repeat.dates.flatMap((text) => {
      const parsed = parseViewDate(text);
      return parsed ? [{ date: isoDay(parsed.date), time: parsed.time }] : [];
    });
    return model;
  }
  const frequency = repeat.frequency;
  if (frequency !== 'daily' && frequency !== 'weekly' && frequency !== 'monthly' && frequency !== 'yearly') {
    return model;
  }
  model.frequency = frequency;
  model.interval = Math.max(Number(repeat.interval) || 1, 1);
  const days = Array.isArray(repeat.days) ? repeat.days : [];
  const withOccurrence = days.find((entry) => entry.occurrence !== undefined && entry.occurrence !== null);
  if (withOccurrence) {
    model.monthOccurrence = String(withOccurrence.occurrence);
    model.monthDay = String(withOccurrence.day);
    model.monthMode = 'byday';
    if (frequency === 'yearly') model.yearByDay = true;
  } else {
    model.days = days.map((entry) => String(entry.day)).filter((day) => WEEKDAY_CODES.includes(day));
  }
  model.monthdays = numberList(repeat.monthdays);
  if (model.monthdays.length > 0 && frequency === 'monthly') model.monthMode = 'bymonthday';
  model.months = numberList(repeat.months);
  if (Number(repeat.count) > 0) {
    model.end = 'count';
    model.count = Number(repeat.count);
  } else if (repeat.until) {
    const until = parseDay(repeat.until);
    if (until) {
      model.end = 'until';
      model.until = isoDay(until);
    }
  }
  return model;
}

/**
 * The `repeat` value for a save payload, or undefined when the event does not repeat (SOGo removes
 * the recurrence when `repeat` is missing). SOGo only reads count, until, days, months and monthdays for
 * the four standard frequencies, so "custom" sends just its dates (setAttributes in iCalRepeatableEntityObject+SOGo.m).
 */
export function repeatToPayload(model: RepeatModel): RepeatPayload | undefined {
  if (model.frequency === 'never') return undefined;
  if (model.frequency === 'custom') {
    return { frequency: 'custom', dates: model.dates.map(({ date, time }) => ({ date, time })) };
  }
  const payload: RepeatPayload = {
    frequency: model.frequency,
    interval: Math.max(Number(model.interval) || 1, 1),
  };
  if (model.frequency === 'weekly' && model.days.length > 0) {
    payload.days = WEEKDAY_CODES.filter((code) => model.days.includes(code)).map((day) => ({ day }));
  }
  if (model.frequency === 'monthly') {
    if (model.monthMode === 'bymonthday') payload.monthdays = [...model.monthdays].sort((a, b) => a - b);
    if (model.monthMode === 'byday') {
      if (model.monthDay === RELATIVE_DAY) payload.monthdays = [Number(model.monthOccurrence)];
      else payload.days = [{ day: model.monthDay, occurrence: model.monthOccurrence }];
    }
  }
  if (model.frequency === 'yearly') {
    if (model.months.length > 0) payload.months = [...model.months].sort((a, b) => a - b);
    if (model.yearByDay) payload.days = [{ day: model.monthDay, occurrence: model.monthOccurrence }];
  }
  if (model.end === 'count') payload.count = Number(model.count);
  if (model.end === 'until' && model.until) payload.until = model.until;
  return payload;
}

/** Checks a repeat model against the event's end day ("YYYY-MM-DD"). Returns messages, empty when valid. */
export function validateRepeat(model: RepeatModel, endDay: string): string[] {
  const problems: string[] = [];
  if (model.frequency === 'never') return problems;
  if (model.frequency === 'custom') {
    if (model.dates.length === 0) problems.push('Add at least one date for the repeat.');
    for (const { date, time } of model.dates) {
      if (!parseDay(date) || (time && !parseTime(time))) problems.push('One of the repeat dates is not valid.');
    }
    return problems;
  }
  if (!(Number(model.interval) >= 1)) problems.push('The repeat interval must be at least 1.');
  if (model.frequency === 'monthly' && model.monthMode === 'bymonthday' && model.monthdays.length === 0) {
    problems.push('Pick at least one day of the month.');
  }
  if (model.end === 'count' && !(Number(model.count) >= 1)) problems.push('The number of repeats must be at least 1.');
  if (model.end === 'until') {
    if (!parseDay(model.until)) problems.push('Pick the date the repeat ends on.');
    else if (endDay && model.until < endDay) problems.push('The repeat cannot end before the event ends.');
  }
  return problems;
}

function joinList(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

function ordinalDay(model: RepeatModel): string {
  const occurrence = OCCURRENCES.find((item) => item.value === model.monthOccurrence)?.label.toLowerCase() ?? 'first';
  if (model.monthDay === RELATIVE_DAY) return `on the ${occurrence} day`;
  const names = WEEKDAY_NAMES[WEEKDAY_CODES.indexOf(model.monthDay)] ?? 'day';
  return `on the ${occurrence} ${names}`;
}

function every(interval: number, unit: string): string {
  return interval > 1 ? `Every ${interval} ${unit}s` : `Every ${unit}`;
}

/** A sentence such as "Every 2 weeks on Monday and Friday, 10 times". */
export function describeRepeat(model: RepeatModel): string {
  if (model.frequency === 'never') return 'Does not repeat';
  if (model.frequency === 'custom') {
    return model.dates.length === 1 ? 'On 1 chosen date' : `On ${model.dates.length} chosen dates`;
  }
  const interval = Math.max(Number(model.interval) || 1, 1);
  const unit = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }[model.frequency];
  let text = every(interval, unit);
  if (model.frequency === 'weekly' && model.days.length > 0) {
    const names = WEEKDAY_CODES.filter((code) => model.days.includes(code)).map(
      (code) => WEEKDAY_NAMES[WEEKDAY_CODES.indexOf(code)] ?? '',
    );
    text += ` on ${joinList(names)}`;
  }
  if (model.frequency === 'monthly') {
    if (model.monthMode === 'bymonthday' && model.monthdays.length > 0) {
      text += ` on day ${joinList([...model.monthdays].sort((a, b) => a - b).map(String))}`;
    }
    if (model.monthMode === 'byday') text += ` ${ordinalDay(model)}`;
  }
  if (model.frequency === 'yearly') {
    if (model.months.length > 0) {
      text += ` in ${joinList([...model.months].sort((a, b) => a - b).map((month) => MONTH_NAMES[month - 1] ?? ''))}`;
    }
    if (model.yearByDay) text += ` ${ordinalDay(model)}`;
  }
  if (model.end === 'count') text += `, ${model.count} ${Number(model.count) === 1 ? 'time' : 'times'}`;
  if (model.end === 'until' && model.until) text += `, until ${model.until}`;
  return text;
}

export type RepeatPreset = 'never' | 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'yearly';

/** The choices of the simple repeat picker, in display order. Anything else is "custom" and keeps the full editor. */
export const REPEAT_PRESETS: readonly { id: RepeatPreset; label: string }[] = [
  { id: 'never', label: 'Never' },
  { id: 'daily', label: 'Every day' },
  { id: 'weekly', label: 'Every week' },
  { id: 'biweekly', label: 'Every 2 weeks' },
  { id: 'monthly', label: 'Every month' },
  { id: 'yearly', label: 'Every year' },
];

const PRESET_RULES: Record<
  Exclude<RepeatPreset, 'never'>,
  { frequency: 'daily' | 'weekly' | 'monthly' | 'yearly'; interval: number }
> = {
  daily: { frequency: 'daily', interval: 1 },
  weekly: { frequency: 'weekly', interval: 1 },
  biweekly: { frequency: 'weekly', interval: 2 },
  monthly: { frequency: 'monthly', interval: 1 },
  yearly: { frequency: 'yearly', interval: 1 },
};

/** A repeat model for a picker choice: the plain rule that repeats forever, on the event's own weekday or day. */
export function repeatFromPreset(preset: RepeatPreset): RepeatModel {
  const model = defaultRepeat();
  if (preset === 'never') return model;
  return { ...model, ...PRESET_RULES[preset] };
}

/** The picker choice a repeat model equals, or 'custom' when it is any other rule (days, an end, custom dates ...). */
export function presetOfRepeat(model: RepeatModel): RepeatPreset | 'custom' {
  if (model.frequency === 'never') return 'never';
  if (model.frequency === 'custom') return 'custom';
  const plain =
    model.days.length === 0 &&
    model.monthMode === 'same' &&
    model.monthdays.length === 0 &&
    model.months.length === 0 &&
    !model.yearByDay &&
    model.end === 'never';
  if (!plain) return 'custom';
  const match = (Object.keys(PRESET_RULES) as Exclude<RepeatPreset, 'never'>[]).find(
    (preset) => PRESET_RULES[preset].frequency === model.frequency && PRESET_RULES[preset].interval === model.interval,
  );
  return match ?? 'custom';
}
