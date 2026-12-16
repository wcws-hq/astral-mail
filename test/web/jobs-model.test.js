import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { makeFormatter } from '../../web/js/core/format.js';
import { filterJobs, jobsCounter, keepLive, listTime, pickKeys, selectChoicesFor, targetKeys } from '../../web/js/views/mail/jobs-model.js';

const FILTERS = [
  { id: 'all', label: 'All', test: () => true },
  { id: 'waiting', label: 'Waiting', test: (job) => job.state === 'waiting' },
  { id: 'done', label: 'Done', test: (job) => job.state === 'done' },
];
const JOBS = [
  { id: 'a', state: 'waiting' },
  { id: 'b', state: 'done' },
  { id: 'c', state: 'waiting' },
];

describe('what the toolbar acts on', () => {
  it('is the checked rows, else the open one, else nothing', () => {
    assert.deepEqual(targetKeys(new Set(['a', 'c']), 'b'), ['a', 'c']);
    assert.deepEqual(targetKeys(new Set(), 'b'), ['b']);
    assert.deepEqual(targetKeys(new Set(), null), []);
  });

  it('forgets rows that are gone', () => {
    assert.deepEqual([...keepLive(new Set(['a', 'x', 'c']), JOBS)], ['a', 'c']);
    assert.equal(keepLive(new Set(), JOBS).size, 0);
  });
});

describe('select menu and filters', () => {
  it('offers All, None and one choice per filter other than All', () => {
    assert.deepEqual(selectChoicesFor(FILTERS), [
      { id: 'all', label: 'All' },
      { id: 'none', label: 'None' },
      { id: 'waiting', label: 'Waiting' },
      { id: 'done', label: 'Done' },
    ]);
  });

  it('picks the rows a choice names, and nothing for a choice it does not know', () => {
    assert.deepEqual(pickKeys('all', JOBS, FILTERS), ['a', 'b', 'c']);
    assert.deepEqual(pickKeys('none', JOBS, FILTERS), []);
    assert.deepEqual(pickKeys('waiting', JOBS, FILTERS), ['a', 'c']);
    assert.deepEqual(pickKeys('done', JOBS, FILTERS), ['b']);
    assert.deepEqual(pickKeys('starred', JOBS, FILTERS), []);
  });

  it('lets through what a filter matches, and everything for an unknown filter', () => {
    assert.deepEqual(filterJobs(JOBS, FILTERS, 'done').map((job) => job.id), ['b']);
    assert.deepEqual(filterJobs(JOBS, FILTERS, 'all').map((job) => job.id), ['a', 'b', 'c']);
    assert.equal(filterJobs(JOBS, FILTERS, 'nope').length, 3);
  });
});

describe('counter', () => {
  const noun = { one: 'reminder', many: 'reminders' };
  it('counts the selection first, then the rows', () => {
    assert.equal(jobsCounter({ shown: 5, total: 5, selected: 2, noun }), '2 selected');
    assert.equal(jobsCounter({ shown: 1, total: 1, selected: 0, noun }), '1 reminder');
    assert.equal(jobsCounter({ shown: 30, total: 30, selected: 0, noun }), '30 reminders');
    assert.equal(jobsCounter({ shown: 4, total: 30, selected: 0, noun }), '4 of 30');
    assert.equal(jobsCounter({ shown: 0, total: 0, selected: 0, noun }), '');
  });
});

describe('listTime', () => {
  const zone = 'America/New_York';
  const formatter = makeFormatter({ SOGoLanguage: 'English', SOGoTimeZone: zone });
  // Wednesday 2030-01-09 10:30 in New York
  const now = Date.UTC(2030, 0, 9, 15, 30);
  const at = (day, hour, minute = 0) => Date.UTC(2030, 0, day, hour + 5, minute);

  it('shows the time for today, and Tomorrow with the time for the next day', () => {
    assert.equal(listTime(at(9, 17, 5), now, formatter, zone), '5:05 PM');
    assert.equal(listTime(at(10, 9), now, formatter, zone), 'Tomorrow 9:00 AM');
  });

  it('uses the day in the person\'s zone, not in UTC', () => {
    // 22:00 in New York is already the next day in UTC
    assert.equal(listTime(at(9, 22), now, formatter, zone), '10:00 PM');
  });

  it('shows the weekday within a week and the date beyond it', () => {
    assert.equal(listTime(at(12, 8), now, formatter, zone), 'Sat 8:00 AM');
    assert.equal(listTime(at(8, 8), now, formatter, zone), 'Yesterday');
    assert.equal(listTime(at(5, 8), now, formatter, zone), 'Sat');
    assert.match(listTime(at(25, 8), now, formatter, zone), /2030/);
    assert.match(listTime(at(1, 8), now, formatter, zone), /2030/);
  });
});
