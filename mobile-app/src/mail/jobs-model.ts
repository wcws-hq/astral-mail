/**
 * Pure rules for the two-pane Scheduled and Reminders screens: which items a toolbar action acts on, what the select
 * menu and the filter menu pick, the text of the counter and the compact time shown on a row. DOM-free and unit tested.
 * An item is a job as the stores keep it; `id` is its key.
 */
import { zonedParts } from './format';
import type { Formatter } from './format';

export interface JobFilter<T> {
  id: string;
  label?: string;
  test: (job: T) => boolean;
}

const DAY_MS = 86_400_000;
const WEEK_DAYS = 7;

/** The choices of the select menu that every list has; a list adds one choice per filter. */
const SELECT_BASE = [
  { id: 'all', label: 'All' },
  { id: 'none', label: 'None' },
];

/**
 * The choices of the small menu next to the select-all checkbox: All, None, then what each filter (other than All) matches.
 * @param {Array<{id: string, label: string}>} filters
 */
export const selectChoicesFor = (filters: { id: string; label: string }[]): { id: string; label: string }[] => [
  ...SELECT_BASE,
  ...filters.filter((filter) => filter.id !== 'all').map(({ id, label }) => ({ id, label })),
];

/**
 * The keys a select menu choice picks among the rows on screen. An unknown choice picks nothing.
 * `jobs` are the rows on screen.
 */
export function pickKeys<T extends { id: string }>(choice: string, jobs: T[], filters: JobFilter<T>[]): string[] {
  if (choice === 'all') return jobs.map((job) => job.id);
  const filter = filters.find((entry) => entry.id === choice && entry.id !== 'all');
  return filter ? jobs.filter(filter.test).map((job) => job.id) : [];
}

/** The jobs a filter lets through; an unknown filter lets everything through. */
export function filterJobs<T>(jobs: T[], filters: JobFilter<T>[], id: string): T[] {
  const filter = filters.find((entry) => entry.id === id);
  return filter ? jobs.filter(filter.test) : jobs;
}

/** What the toolbar acts on: the checked rows, or the open one when none is checked. */
export const targetKeys = (selected: ReadonlySet<string>, active: string | null | undefined): string[] =>
  selected.size > 0 ? [...selected] : active ? [active] : [];

/** The keys that are still in `jobs`, as a set. */
export function keepLive(keys: Iterable<string>, jobs: { id: string }[]): Set<string> {
  const live = new Set(jobs.map((job) => job.id));
  return new Set([...keys].filter((key) => live.has(key)));
}

/**
 * The counter at the right of the toolbar: how many are selected, else how many rows there are (and how many of them a filter lets through).
 */
export function jobsCounter({
  shown,
  total,
  selected,
  noun,
}: {
  shown: number;
  total: number;
  selected: number;
  noun: { one: string; many: string };
}): string {
  if (selected > 0) return `${selected} selected`;
  if (total <= 0) return '';
  if (shown < total) return `${shown} of ${total}`;
  return `${total} ${total === 1 ? noun.one : noun.many}`;
}

/**
 * The short time on a row, in step with the mail list: the time today, "Tomorrow 9:00 AM", "Yesterday", the weekday this
 * week and otherwise the short date. Days are counted in `timeZone`.
 */
export function listTime(
  epoch: number,
  now: number,
  formatter: Pick<Formatter, 'language' | 'time' | 'shortDate'>,
  timeZone: string | undefined,
): string {
  const date = new Date(epoch);
  const dayOf = (value: number): number => {
    const parts = zonedParts(new Date(value), timeZone);
    return Date.UTC(parts.year, parts.month - 1, parts.day);
  };
  const days = Math.round((dayOf(epoch) - dayOf(now)) / DAY_MS);
  const weekday = () => new Intl.DateTimeFormat(formatter.language, { timeZone, weekday: 'short' }).format(date);
  if (days === 0) return formatter.time(date);
  if (days === 1) return `Tomorrow ${formatter.time(date)}`;
  if (days === -1) return 'Yesterday';
  if (days > 1 && days < WEEK_DAYS) return `${weekday()} ${formatter.time(date)}`;
  if (days < -1 && days > -WEEK_DAYS) return weekday();
  return formatter.shortDate(date);
}
