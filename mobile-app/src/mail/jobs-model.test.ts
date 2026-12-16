import { makeFormatter } from './format';
import { filterJobs, jobsCounter, keepLive, listTime, pickKeys, selectChoicesFor, targetKeys } from './jobs-model';

const FILTERS = [
  { id: 'all', label: 'All', test: () => true },
  { id: 'waiting', label: 'Waiting', test: (job: { state: string }) => job.state === 'waiting' },
  { id: 'done', label: 'Done', test: (job: { state: string }) => job.state === 'done' },
];
const JOBS = [
  { id: 'a', state: 'waiting' },
  { id: 'b', state: 'done' },
  { id: 'c', state: 'waiting' },
];

describe('what the toolbar acts on', () => {
  it('is the checked rows, else the open one, else nothing', () => {
    expect(targetKeys(new Set(['a', 'c']), 'b')).toStrictEqual(['a', 'c']);
    expect(targetKeys(new Set(), 'b')).toStrictEqual(['b']);
    expect(targetKeys(new Set(), null)).toStrictEqual([]);
  });

  it('forgets rows that are gone', () => {
    expect([...keepLive(new Set(['a', 'x', 'c']), JOBS)]).toStrictEqual(['a', 'c']);
    expect(keepLive(new Set(), JOBS).size).toBe(0);
  });
});

describe('select menu and filters', () => {
  it('offers All, None and one choice per filter other than All', () => {
    expect(selectChoicesFor(FILTERS)).toStrictEqual([
      { id: 'all', label: 'All' },
      { id: 'none', label: 'None' },
      { id: 'waiting', label: 'Waiting' },
      { id: 'done', label: 'Done' },
    ]);
  });

  it('picks the rows a choice names, and nothing for a choice it does not know', () => {
    expect(pickKeys('all', JOBS, FILTERS)).toStrictEqual(['a', 'b', 'c']);
    expect(pickKeys('none', JOBS, FILTERS)).toStrictEqual([]);
    expect(pickKeys('waiting', JOBS, FILTERS)).toStrictEqual(['a', 'c']);
    expect(pickKeys('done', JOBS, FILTERS)).toStrictEqual(['b']);
    expect(pickKeys('starred', JOBS, FILTERS)).toStrictEqual([]);
  });

  it('lets through what a filter matches, and everything for an unknown filter', () => {
    expect(filterJobs(JOBS, FILTERS, 'done').map((job) => job.id)).toStrictEqual(['b']);
    expect(filterJobs(JOBS, FILTERS, 'all').map((job) => job.id)).toStrictEqual(['a', 'b', 'c']);
    expect(filterJobs(JOBS, FILTERS, 'nope').length).toBe(3);
  });
});

describe('counter', () => {
  const noun = { one: 'reminder', many: 'reminders' };
  it('counts the selection first, then the rows', () => {
    expect(jobsCounter({ shown: 5, total: 5, selected: 2, noun })).toBe('2 selected');
    expect(jobsCounter({ shown: 1, total: 1, selected: 0, noun })).toBe('1 reminder');
    expect(jobsCounter({ shown: 30, total: 30, selected: 0, noun })).toBe('30 reminders');
    expect(jobsCounter({ shown: 4, total: 30, selected: 0, noun })).toBe('4 of 30');
    expect(jobsCounter({ shown: 0, total: 0, selected: 0, noun })).toBe('');
  });
});

describe('listTime', () => {
  const zone = 'America/New_York';
  const formatter = makeFormatter({ SOGoLanguage: 'English', SOGoTimeZone: zone });
  // Wednesday 2030-01-09 10:30 in New York
  const now = Date.UTC(2030, 0, 9, 15, 30);
  const at = (day: number, hour: number, minute = 0) => Date.UTC(2030, 0, day, hour + 5, minute);

  it('shows the time for today, and Tomorrow with the time for the next day', () => {
    expect(listTime(at(9, 17, 5), now, formatter, zone)).toBe('5:05 PM');
    expect(listTime(at(10, 9), now, formatter, zone)).toBe('Tomorrow 9:00 AM');
  });

  it("uses the day in the person's zone, not in UTC", () => {
    // 22:00 in New York is already the next day in UTC
    expect(listTime(at(9, 22), now, formatter, zone)).toBe('10:00 PM');
  });

  it('shows the weekday within a week and the date beyond it', () => {
    expect(listTime(at(12, 8), now, formatter, zone)).toBe('Sat 8:00 AM');
    expect(listTime(at(8, 8), now, formatter, zone)).toBe('Yesterday');
    expect(listTime(at(5, 8), now, formatter, zone)).toBe('Sat');
    expect(listTime(at(25, 8), now, formatter, zone)).toMatch(/2030/);
    expect(listTime(at(1, 8), now, formatter, zone)).toMatch(/2030/);
  });
});
