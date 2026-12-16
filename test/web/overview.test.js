import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { civil, isoDay } from '../../web/js/views/calendar/dates.js';
import { groupEvents, splitTasks, eventsAtOffset, nextEvent, dueOffset } from '../../web/js/views/overview/agenda.js';
import {
  attachmentShare, bucketDays, busiestDay, heatLevel, ownAddresses, rankFolders, rankSenders, sumTotals, topSenderInDays,
  weekComparison, weekdayProfile, windowDays,
} from '../../web/js/views/overview/aggregate.js';
import { createCache, mapLimit } from '../../web/js/views/overview/async-tools.js';
import { areaPath, bandLayout, barPath, labelIndexes, linePath, linearScale, niceScale, rectPath } from '../../web/js/views/overview/chart-math.js';
import { describeDay, volumeChart, volumeSummary } from '../../web/js/views/overview/chart-svg.js';
import { buildHighlights, plural } from '../../web/js/views/overview/highlights.js';
import { combine, derive, LOADING } from '../../web/js/views/overview/model.js';
import { allBody, chunk, dateFilter, dayWindowBody, flaggedBody, recentBody, searchBody, unreadSinceBody } from '../../web/js/views/overview/queries.js';
import { EXPANDED_ROWS, groupResults } from '../../web/js/views/overview/search-model.js';

const TODAY = civil(2026, 11, 13);
const longDay = (date) => isoDay(date);
const shortDay = (date) => isoDay(date).slice(5);

function buckets(totals, unreads = []) {
  const days = windowDays(TODAY, totals.length);
  let uid = 1;
  const lists = totals.map((total) => Array.from({ length: total }, () => uid++));
  const unread = new Set();
  lists.forEach((list, index) => list.slice(0, unreads[index] ?? 0).forEach((id) => unread.add(id)));
  return bucketDays(days, lists, unread);
}

describe('chart math', () => {
  it('builds nice whole-number scales', () => {
    assert.deepEqual(niceScale(0), { max: 1, step: 1, ticks: [0, 1] });
    assert.deepEqual(niceScale(Number.NaN), { max: 1, step: 1, ticks: [0, 1] });
    assert.deepEqual(niceScale(1).ticks, [0, 1]);
    assert.deepEqual(niceScale(23), { max: 30, step: 10, ticks: [0, 10, 20, 30] });
    assert.deepEqual(niceScale(87).ticks, [0, 50, 100]);
    assert.equal(niceScale(3).step, 1);
    assert.ok(niceScale(1234).max >= 1234);
  });
  it('maps values linearly and survives a flat domain', () => {
    const scale = linearScale([0, 10], [100, 0]);
    assert.equal(scale(0), 100);
    assert.equal(scale(5), 50);
    assert.equal(linearScale([3, 3], [7, 9])(3), 7);
  });
  it('lays bars out in bands', () => {
    const layout = bandLayout(10, 200, 0.5);
    assert.equal(layout.band, 20);
    assert.equal(layout.bar, 10);
    assert.equal(layout.x(0), 5);
    assert.equal(bandLayout(0, 200).band, 0);
  });
  it('thins axis labels counting back from the last band', () => {
    assert.deepEqual(labelIndexes(0, 20, 50), []);
    assert.deepEqual(labelIndexes(5, 100, 50), [0, 1, 2, 3, 4]);
    const indexes = labelIndexes(30, 20, 60);
    assert.equal(indexes.at(-1), 29);
    assert.equal(indexes.at(-2), 26);
    assert.ok(indexes.every((value, i) => i === 0 || value - indexes[i - 1] === 3));
  });
  it('builds svg paths', () => {
    assert.equal(linePath([[0, 1], [2.555, 3]]), 'M0 1 L2.56 3');
    assert.equal(areaPath([], 10), '');
    assert.equal(areaPath([[0, 1], [5, 2]], 9), 'M0 1 L5 2 L5 9 L0 9 Z');
    assert.equal(barPath(0, 0, 10, 0), '');
    assert.equal(rectPath(0, 0, 0, 5), '');
    assert.equal(rectPath(1, 2, 3, 4), 'M1 2 H4 V6 H1 Z');
    assert.match(barPath(0, 10, 8, 20, 3), /^M0 30 V13 Q0 10 3 10 H5 Q8 10 8 13 V30 Z$/);
    // The radius never exceeds the bar itself.
    assert.match(barPath(0, 10, 8, 2, 3), /V12 /);
  });
});

describe('day buckets', () => {
  it('lists the window oldest first with the filter strings', () => {
    const days = windowDays(TODAY, 3);
    assert.deepEqual(days.map((day) => day.iso), ['2026-11-11', '2026-11-12', '2026-11-13']);
    assert.equal(days[2].next, '2026-11-14');
    assert.equal(days[2].weekday, 5);
    assert.equal(windowDays(TODAY).length, 30);
  });
  it('crosses month and year boundaries', () => {
    const days = windowDays(civil(2027, 1, 2), 4);
    assert.deepEqual(days.map((day) => day.iso), ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
    assert.equal(days[1].next, '2027-01-01');
  });
  it('splits each day into read and unread', () => {
    const result = bucketDays(windowDays(TODAY, 2), [[1, 2, 3], [4]], new Set([2, 4, 99]));
    assert.deepEqual(result.map(({ total, unread, read }) => ({ total, unread, read })), [
      { total: 3, unread: 1, read: 2 },
      { total: 1, unread: 1, read: 0 },
    ]);
  });
  it('tolerates missing lists and empty input', () => {
    assert.deepEqual(bucketDays([], [], new Set()), []);
    assert.equal(bucketDays(windowDays(TODAY, 1), [], new Set())[0].total, 0);
  });
  it('sums ranges and compares weeks', () => {
    const data = buckets([1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2]);
    assert.equal(sumTotals(data, 0, 7), 7);
    assert.equal(sumTotals(data, -5, 100), 21);
    assert.deepEqual(weekComparison(data), { current: 14, previous: 7, delta: 7 });
    assert.equal(weekComparison(buckets([1, 2, 3])), null);
  });
  it('finds the busiest day and ignores empty periods', () => {
    assert.equal(busiestDay(buckets([0, 0, 0])), null);
    assert.equal(busiestDay(buckets([])), null);
    const data = buckets([2, 5, 5, 1]);
    assert.equal(busiestDay(data), data[2]);
  });
});

describe('weekday profile', () => {
  it('averages per weekday in display order and marks the peak', () => {
    const data = buckets(Array.from({ length: 14 }, (_, index) => (index % 7 === 0 ? 10 : 2)));
    const profile = weekdayProfile(data, 1);
    assert.equal(profile.length, 7);
    assert.equal(profile[0].weekday, 1);
    assert.equal(weekdayProfile(data, 0)[0].weekday, 0);
    const peaks = profile.filter((row) => row.peak);
    assert.equal(peaks.length, 1);
    assert.equal(peaks[0].average, 10);
    assert.equal(peaks[0].level, 4);
    assert.ok(profile.filter((row) => !row.peak).every((row) => row.level >= 1 && row.level < 4));
  });
  it('has no peak without mail', () => {
    const profile = weekdayProfile(buckets([0, 0, 0]), 1);
    assert.ok(profile.every((row) => !row.peak && row.level === 0));
    assert.ok(weekdayProfile([], 1).every((row) => row.average === 0));
  });
  it('scales heat levels', () => {
    assert.equal(heatLevel(0, 10), 0);
    assert.equal(heatLevel(5, 0), 0);
    assert.equal(heatLevel(0.1, 10), 1);
    assert.equal(heatLevel(10, 10), 4);
  });
});

const message = (uid, name, email, extra = {}) => ({ uid, from: [{ name, email }], read: true, hasAttachment: false, ...extra });

describe('senders and attachments', () => {
  const own = new Set(['me@example.test']);
  it('ranks by count, leaves out the user and picks the most used name', () => {
    const ranked = rankSenders([
      message(1, 'Ann', 'ann@x.test'), message(2, 'Ann B', 'ANN@x.test'), message(3, 'Ann', 'ann@x.test', { read: false }),
      message(4, 'Bob', 'bob@x.test'), message(5, 'Me', 'me@example.test'), message(6, '', 'zed@x.test'),
    ], own, 5);
    assert.deepEqual(ranked.map((row) => [row.email.toLowerCase(), row.name, row.count, row.unread]), [
      ['ann@x.test', 'Ann', 3, 1], ['bob@x.test', 'Bob', 1, 0], ['zed@x.test', 'zed@x.test', 1, 0],
    ]);
  });
  it('limits the list and handles empty and unknown senders', () => {
    assert.deepEqual(rankSenders([], own), []);
    assert.equal(rankSenders([message(1, 'A', 'a@x.test'), message(2, 'B', 'b@x.test')], own, 1).length, 1);
    assert.equal(rankSenders([{ uid: 1, from: [], read: true }], own).length, 0);
  });
  it('names the top sender of the last days only when every message of the period is known', () => {
    const data = buckets([0, 0, 0, 2, 1]);
    const known = [message(1, 'Ann', 'ann@x.test'), message(2, 'Ann', 'ann@x.test'), message(3, 'Bob', 'bob@x.test')];
    assert.deepEqual(topSenderInDays(known, data, 3, own), { name: 'Ann', email: 'ann@x.test', count: 2, total: 3 });
    assert.equal(topSenderInDays(known.slice(1), data, 3, own), null);
    assert.equal(topSenderInDays(known, buckets([0, 0]), 2, own), null);
  });
  it('computes the attachment share', () => {
    assert.equal(attachmentShare([]), null);
    assert.deepEqual(attachmentShare([{ hasAttachment: true }, { hasAttachment: false }, { hasAttachment: false }]), { count: 1, total: 3, percent: 33 });
  });
  it('collects own addresses from identities', () => {
    assert.deepEqual([...ownAddresses([{ identities: [{ email: 'Me@Example.test' }, {}] }, {}])], ['me@example.test']);
  });
});

describe('folder ranking', () => {
  it('ranks by total, scales bars and reports unreadable folders', () => {
    const result = rankFolders([
      { id: 'a', name: 'Inbox', total: 10, unseen: 4 },
      { id: 'b', name: 'Archive', total: 40, unseen: 0 },
      { id: 'c', name: 'Broken', total: null, unseen: null },
      { id: 'd', name: 'Empty', total: 0, unseen: null },
    ]);
    assert.deepEqual(result.rows.map((row) => row.id), ['b', 'a', 'd']);
    assert.equal(result.unreadable, 1);
    assert.equal(result.rows[0].width, 1);
    assert.equal(result.rows[1].width, 0.25);
    assert.equal(result.rows[1].unseenWidth, 0.1);
  });
  it('handles nothing to rank', () => {
    assert.deepEqual(rankFolders([]), { rows: [], unreadable: 0 });
    assert.equal(rankFolders([{ id: 'x', name: 'x', total: 0, unseen: 5 }]).rows[0].unseen, 0);
  });
});

describe('agenda', () => {
  const todayStart = TODAY.getTime() / 60_000;
  const at = (dayOffset, hour) => todayStart + dayOffset * 1440 + hour * 60;
  const event = (title, start, end, extra = {}) => ({ title, startWall: start, endWall: end, status: 'confirmed', allDay: false, ...extra });
  it('groups events by day, hides finished and cancelled ones and clamps running ones to today', () => {
    const nowWall = at(0, 12);
    const groups = groupEvents([
      event('Done', at(0, 8), at(0, 9)),
      event('Lunch', at(0, 13), at(0, 14)),
      event('Overnight', at(-1, 22), at(0, 15)),
      event('Tomorrow B', at(1, 15), at(1, 16)),
      event('Tomorrow A', at(1, 9), at(1, 10)),
      event('Cancelled', at(1, 9), at(1, 10), { status: 'cancelled' }),
      event('Too far', at(20, 9), at(20, 10)),
      event('Holiday', at(2, 0), at(3, 0), { allDay: true }),
    ], TODAY, nowWall);
    assert.deepEqual(groups.map((group) => [group.offset, group.events.map((item) => item.title)]), [
      [0, ['Overnight', 'Lunch']], [1, ['Tomorrow A', 'Tomorrow B']], [2, ['Holiday']],
    ]);
    assert.equal(eventsAtOffset(groups, 1), 2);
    assert.equal(eventsAtOffset(groups, 5), 0);
    assert.equal(nextEvent(groups)?.event.title, 'Overnight');
    assert.equal(nextEvent([]), null);
  });
  it('splits tasks by status and due date', () => {
    const task = (title, dueWall, extra = {}) => ({ title, dueWall, status: 'needs-action', flag: '', ...extra });
    const split = splitTasks([
      task('Late', at(-2, 9), { flag: 'overdue' }),
      task('Late by clock', at(0, 8)),
      task('Today', at(0, 17), { flag: 'duetoday' }),
      task('Soon', at(5, 9)),
      task('Later', at(30, 9)),
      task('Someday', null),
      task('Done', at(1, 9), { status: 'completed' }),
      task('Flag done', at(1, 9), { flag: 'completed' }),
    ], TODAY, at(0, 12));
    assert.deepEqual(split.overdue.map((item) => item.title), ['Late', 'Late by clock']);
    assert.deepEqual(split.upcoming.map((item) => item.title), ['Today', 'Soon']);
    assert.deepEqual(split.later.map((item) => item.title), ['Later']);
    assert.deepEqual(split.undated.map((item) => item.title), ['Someday']);
    assert.equal(dueOffset({ dueWall: at(5, 9) }, TODAY), 5);
    assert.equal(dueOffset({ dueWall: at(-1, 9) }, TODAY), -1);
    assert.equal(dueOffset({ dueWall: null }, TODAY), null);
  });
  it('handles empty input', () => {
    assert.deepEqual(groupEvents([], TODAY, 0), []);
    assert.deepEqual(splitTasks([], TODAY, 0), { overdue: [], upcoming: [], later: [], undated: [] });
  });
});

describe('highlights', () => {
  const base = { formatDay: longDay };
  it('says nothing without data', () => {
    assert.deepEqual(buildHighlights(base), []);
  });
  it('writes the sentences that are true', () => {
    const groups = [{ date: TODAY, offset: 0, events: [{ title: 'A' }, { title: 'B' }] }, { date: civil(2026, 11, 14), offset: 1, events: [{ title: 'C' }] }];
    const lines = buildHighlights({
      ...base,
      inboxUnseen: 12,
      eventGroups: groups,
      taskSplit: { overdue: [{}, {}] },
      topSender: { name: 'Olivia', count: 4 },
      buckets: buckets([1, 9, 2]),
    });
    assert.deepEqual(lines, [
      '12 messages are unread in your inbox.',
      'You have 2 events left today.',
      'You have 1 event tomorrow.',
      '2 tasks are overdue.',
      'Most mail this week came from Olivia, 4 messages.',
    ]);
  });
  it('uses singular forms, the next event and the busiest day', () => {
    const lines = buildHighlights({
      ...base,
      inboxUnseen: 1,
      eventGroups: [{ date: civil(2026, 11, 20), offset: 7, events: [{ title: 'Review' }] }],
      taskSplit: { overdue: [{}] },
      buckets: buckets([1, 9, 2]),
    });
    assert.deepEqual(lines, [
      '1 message is unread in your inbox.',
      'Your next event is Review on 2026-11-20.',
      '1 task is overdue.',
      'Your busiest day in the last 30 days was 2026-11-12, with 9 messages.',
    ]);
  });
  it('skips what is not worth saying', () => {
    assert.deepEqual(buildHighlights({ ...base, inboxUnseen: 0, eventGroups: [], taskSplit: { overdue: [] }, topSender: { name: 'A', count: 1 }, buckets: buckets([0, 0]) }), ['Your inbox has no unread messages.']);
  });
  it('pluralizes', () => {
    assert.equal(plural(1, 'event'), '1 event');
    assert.equal(plural(0, 'event'), '0 events');
    assert.equal(plural(2, 'folder', 'folders'), '2 folders');
  });
});

describe('request bodies', () => {
  it('builds a one-day window from the two date filters of the advanced search', () => {
    const body = dayWindowBody({ iso: '2026-11-13', next: '2026-11-14' });
    assert.deepEqual(body.filters, [dateFilter('>=', '2026-11-13'), dateFilter('<', '2026-11-14')]);
    assert.equal(body.sortingAttributes.match, 'AND');
    assert.equal(body.sortingAttributes.noHeaders, 1);
    assert.equal(body.sortingAttributes.dry, 1);
    assert.deepEqual(dateFilter('<', '2026-11-14'), { searchBy: 'date', searchInput: '2026-11-14', negative: 0, operator: '<' });
  });
  it('asks for unread, flagged and all uids without headers', () => {
    assert.equal(unreadSinceBody({ iso: '2026-10-15' }).unseenOnly, 1);
    assert.equal(flaggedBody().flaggedOnly, 1);
    assert.equal(allBody().sortingAttributes.noHeaders, 1);
    assert.equal(allBody().filters, undefined);
  });
  it('keeps the header prefetch for the recent window and never saves the sort order', () => {
    const body = recentBody();
    assert.equal(body.sortingAttributes.noHeaders, undefined);
    assert.equal(body.sortingAttributes.dry, 1);
    assert.equal(body.sortingAttributes.sort, 'arrival');
  });
  it('uses the mail search scopes', () => {
    const body = searchBody('subject_or_from', 'invoice');
    assert.deepEqual(body.filters.map((filter) => filter.searchBy), ['subject', 'from']);
    assert.equal(body.sortingAttributes.match, 'OR');
    assert.equal(searchBody('from', 'a@b.c').sortingAttributes.match, 'AND');
  });
  it('chunks uid lists', () => {
    assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
    assert.deepEqual(chunk([]), []);
    assert.equal(chunk(Array.from({ length: 250 }, (_, i) => i)).length, 3);
  });
});

describe('async tools', () => {
  it('caches for the ttl, shares in-flight loads and forgets failures', async () => {
    let clock = 0;
    const cache = createCache(1000, () => clock);
    let calls = 0;
    const loader = async () => {
      calls += 1;
      return calls;
    };
    const [first, second] = await Promise.all([cache.load('k', loader), cache.load('k', loader)]);
    assert.equal(first.value, 1);
    assert.equal(second.value, 1);
    clock = 999;
    assert.equal((await cache.load('k', loader)).value, 1);
    assert.equal(cache.peek('k')?.value, 1);
    clock = 1000;
    assert.equal(cache.peek('k'), undefined);
    assert.equal((await cache.load('k', loader)).value, 2);
    assert.equal((await cache.load('k', loader, { force: true })).value, 3);
    await assert.rejects(cache.load('bad', () => Promise.reject(new Error('no'))), /no/);
    assert.equal(cache.peek('bad'), undefined);
    cache.clear();
    assert.equal(cache.peek('k'), undefined);
  });
  it('maps with a concurrency limit and keeps the order', async () => {
    let running = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (value) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return value * 2;
    });
    assert.deepEqual(out, [2, 4, 6, 8, 10, 12, 14]);
    assert.equal(peak, 3);
    assert.deepEqual(await mapLimit([], 4, async () => 1), []);
  });
  it('stops starting work after a failure', async () => {
    let started = 0;
    await assert.rejects(
      mapLimit([1, 2, 3, 4, 5, 6], 1, async (value) => {
        started += 1;
        if (value === 2) throw new Error('boom');
        return value;
      }),
      /boom/,
    );
    assert.equal(started, 2);
  });
});

describe('volume chart', () => {
  const options = { width: 600, height: 240, formatDay: shortDay, formatDayLong: longDay };
  it('draws one focusable point per day with a single tab stop', () => {
    const data = buckets([3, 0, 5], [1, 0, 5]);
    const svg = volumeChart(data, options);
    assert.equal((svg.match(/class="ov-point"/g) ?? []).length, 3);
    assert.equal((svg.match(/tabindex="0"/g) ?? []).length, 1);
    assert.equal((svg.match(/tabindex="-1"/g) ?? []).length, 2);
    assert.match(svg, /aria-label="2026-11-13: 5 messages, 5 still unread"/);
    assert.match(svg, /aria-label="2026-11-12: no messages"/);
    assert.match(svg, /data-tip-body="3 messages received, 1 still unread"/);
    // The accent series exists only on days with unread mail; fully read days draw one neutral bar.
    assert.equal((svg.match(/class="ov-unread"/g) ?? []).length, 2);
    assert.equal((svg.match(/class="ov-read"/g) ?? []).length, 1);
    assert.match(svg, /role="group"/);
  });
  it('labels the axis from zero to a nice maximum and always labels today', () => {
    const svg = volumeChart(buckets(Array.from({ length: 30 }, (_, i) => i)), options);
    assert.match(svg, />0<\/text>/);
    assert.match(svg, />30<\/text>/);
    assert.match(svg, />11-13<\/text>/);
  });
  it('draws an empty period and a single day without throwing', () => {
    const empty = volumeChart(buckets([0, 0, 0]), options);
    assert.equal((empty.match(/class="ov-read"/g) ?? []).length, 0);
    assert.match(empty, />1<\/text>/);
    assert.match(volumeChart(buckets([4]), options), /class="ov-point"/);
    assert.match(volumeChart([], options), /<svg/);
    assert.match(volumeChart(buckets([1, 2]), { ...options, width: 10 }), /viewBox="0 0 166 240"/);
  });
  it('escapes day labels', () => {
    const svg = volumeChart(buckets([1]), { ...options, formatDayLong: () => '"<b>"', formatDay: () => '<i>' });
    assert.ok(!svg.includes('<b>'));
    assert.ok(!svg.includes('<i>'));
  });
  it('summarizes the chart in words', () => {
    assert.equal(volumeSummary([], longDay), 'No days to show.');
    assert.match(volumeSummary(buckets([0, 0]), longDay), /no messages in this period/);
    const text = volumeSummary(buckets([1, 9, 2], [0, 3, 0]), longDay);
    assert.match(text, /12 messages in total, 3 still unread/);
    assert.match(text, /busiest day was 2026-11-12 with 9 messages/);
    assert.equal(describeDay(buckets([1])[0], longDay), '2026-11-13: 1 message, 0 still unread');
  });
});

describe('search groups', () => {
  const header = (uid, subject, extra = {}) => ({ uid, subject, from: [{ name: 'Ann', email: 'ann@x.test' }], to: [{ name: 'Bob', email: 'bob@x.test' }], read: false, hasAttachment: false, date: 'Mon 10:00', ...extra });
  it('keeps folders with matches, largest first, and describes rows', () => {
    const result = groupResults([
      { id: '0/a', name: 'Inbox', type: 'inbox', accountId: '0', path: 'INBOX', uids: [2, 1], messages: [header(2, 'Hello'), header(1, '')] },
      { id: '0/b', name: 'Sent', type: 'sent', accountId: '0', path: 'Sent', uids: [5, 6, 7], messages: [header(5, 'Out')] },
      { id: '0/c', name: 'Empty', type: 'folder', accountId: '0', path: 'Empty', uids: [], messages: [] },
      { id: '0/d', name: 'Broken', type: 'folder', accountId: '0', path: 'Broken', uids: [], messages: [], failed: true },
    ]);
    assert.equal(result.total, 5);
    assert.equal(result.failed, 1);
    assert.deepEqual(result.groups.map((group) => [group.folder.name, group.total, group.rows.length]), [['Sent', 3, 1], ['Inbox', 2, 2]]);
    assert.equal(result.groups[0].rows[0].who, 'To Bob');
    assert.equal(result.groups[1].rows[1].subject, '(no subject)');
    assert.equal(result.groups[1].rows[0].who, 'Ann');
    assert.equal(result.groups[1].rows[0].unread, true);
  });
  it('lists at most the expanded row count per folder', () => {
    const uids = Array.from({ length: 80 }, (_, i) => i + 1);
    const [group] = groupResults([{ id: 'x', name: 'Big', type: 'folder', accountId: '0', path: 'Big', uids, messages: uids.map((uid) => header(uid, `m${uid}`)) }]).groups;
    assert.equal(group.total, 80);
    assert.equal(group.rows.length, EXPANDED_ROWS);
  });
  it('handles no results', () => {
    assert.deepEqual(groupResults([]), { groups: [], failed: 0, total: 0 });
  });
});

describe('page model', () => {
  const context = { today: TODAY, nowWall: TODAY.getTime() / 60_000 + 600, firstDay: 1, ownEmails: new Set(['me@x.test']), formatDay: longDay, liveUnseen: undefined, quota: { percent: 31, label: '3.1 MB of 10 MB used' } };
  const ready = (data) => ({ status: 'ready', data });
  it('combines source states', () => {
    assert.equal(combine(ready(1), ready(2)).status, 'ready');
    assert.equal(combine(ready(1), LOADING).status, 'loading');
    assert.equal(combine(ready(1), undefined).status, 'loading');
    const failed = combine(LOADING, { status: 'error', error: new Error('x') });
    assert.equal(failed.status, 'error');
    assert.equal(failed.error.message, 'x');
    assert.equal(combine().status, 'ready');
  });
  it('derives nothing from sources that are not ready and still returns highlights', () => {
    const states = { mail: LOADING, counts: LOADING, volume: LOADING, recent: LOADING, events: LOADING, tasks: LOADING, contacts: LOADING };
    const model = derive(states, context);
    assert.equal(model.folders, undefined);
    assert.equal(model.buckets, undefined);
    assert.equal(model.inboxUnseen, null);
    assert.deepEqual(model.highlights, []);
    assert.deepEqual(model.quota, context.quota);
  });
  it('derives every card from ready sources and prefers the live unread count', () => {
    const data = buckets(Array.from({ length: 30 }, (_, i) => (i === 29 ? 3 : 1)), Array(30).fill(0));
    const states = {
      mail: ready({ inbox: {} }),
      counts: ready({ entries: [{ id: 'i', name: 'Inbox', type: 'inbox', total: 40, unseen: 5 }, { id: 'a', name: 'Archive', type: 'folder', total: 200, unseen: 0 }], omitted: 2 }),
      volume: ready({ buckets: data }),
      recent: ready({ messages: [message(30, 'Ann', 'ann@x.test'), message(31, 'Ann', 'ann@x.test'), message(32, 'Me', 'me@x.test')], inboxTotal: 40, flagged: 3 }),
      events: ready({ events: [] }),
      tasks: ready({ tasks: [] }),
      contacts: ready({ books: [] }),
    };
    const model = derive(states, { ...context, liveUnseen: 2 });
    assert.equal(model.inboxUnseen, 2);
    assert.equal(model.inboxTotal, 40);
    assert.equal(model.total, 32);
    assert.equal(model.foldersOmitted, 2);
    assert.equal(model.folders.rows[0].name, 'Archive');
    assert.equal(model.senders[0].count, 2);
    assert.equal(model.attachments.total, 3);
    assert.equal(model.week.current, 9);
    assert.deepEqual(derive(states, context).inboxUnseen, 5);
    assert.ok(model.highlights.length > 0 && model.highlights.length <= 5);
  });
});
