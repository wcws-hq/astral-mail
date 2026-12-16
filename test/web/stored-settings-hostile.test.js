/**
 * Hostile values in the user's stored settings (settings.AstralMail.*), fed to every loader that reads them: reminders, pins,
 * snippets, saved searches, the unsubscribed list and tracker statistics. Each loader has to answer with clean data inside
 * its limit, without throwing and without touching a prototype, and the Scheduled and Reminders markup has to show whatever
 * is left as text.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { getAtPath, splitPath } from '../../web/js/core/astral-settings.js';
import { makeFormatter } from '../../web/js/core/format.js';
import { pageHtml, paneHtml, rowHtml } from '../../web/js/views/mail/jobs-markup.js';
import { MAX_PINS, normalizePins } from '../../web/js/views/mail/pinned.js';
import { MAX_LOCAL_JOBS, normalizeLocalJobs, reminderDetail, reminderRow } from '../../web/js/views/mail/reminders-model.js';
import { MAX_SAVED_SEARCHES, normalizeSearches } from '../../web/js/views/mail/saved-searches.js';
import { MAX_REMEMBERED_FAILURES, rememberFailures, scheduledDetail, scheduledRow } from '../../web/js/views/mail/scheduled-model.js';
import { MAX_BODY_BYTES, MAX_SNIPPETS, normalizeSnippets } from '../../web/js/views/mail/snippets.js';
import { normalizeStats } from '../../web/js/views/mail/tracker-stats.js';
import { MAX_UNSUBSCRIBED, normalizeUnsubscribed } from '../../web/js/views/mail/unsubscribe-model.js';

const XSS = '<img src=x onerror=window.__xss=1>"\'><script>window.__xss=1</script>';
const POLLUTING = JSON.parse('{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":1}}}');
const JUNK = [undefined, null, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1e308, '', XSS, '__proto__', true, [], {}, [[]], POLLUTING, () => 1, Symbol.iterator, 10n, new Date(Number.NaN), { length: 1e9 }];
const MANY = 20_000;
const NOW = Date.UTC(2026, 10, 14, 10);
const iso = (minutes) => new Date(NOW + minutes * 60_000).toISOString();
const env = { now: NOW, formatter: makeFormatter({ SOGoLanguage: 'English', SOGoTimeZone: 'UTC' }), timeZone: 'UTC', background: null };

const snoozeJob = (index, extra = {}) => ({ id: `s${index}`, kind: 'snooze', status: 'waiting', dueAt: iso(index), createdAt: iso(0), subject: XSS, from: XSS, folder: XSS, snoozed: { path: XSS, uid: index + 1 }, flag: true, error: XSS, messageId: XSS, ...extra });
const followJob = (index, extra = {}) => ({ id: `f${index}`, kind: 'followup', status: 'due', dueAt: iso(index), createdAt: iso(0), sentAt: iso(-5), subject: XSS, to: [`${XSS}@x.test`, 'b@x.test'], days: 3, sent: { path: XSS, uid: 5 }, possibleReplyFrom: `${XSS}@evil.test`, error: XSS, ...extra });
const pin = (index, extra = {}) => ({ accountId: '0', path: `INBOX/${XSS}`, uid: index + 1, subject: XSS, from: XSS, time: index, ...extra });
const snippet = (index, extra = {}) => ({ id: `n${index}`, name: XSS.slice(0, 50), subject: XSS, body: XSS, html: true, ...extra });

const LOADERS = { normalizeLocalJobs, normalizePins, normalizeSnippets, normalizeSearches, normalizeUnsubscribed, normalizeStats };

/** Fails when markup holds anything but the tags our templates write: a value that was not escaped leaves a "<" or an attribute behind. */
function assertOnlyOurTags(markup) {
  assert.ok(!/<img|<script/i.test(markup));
  const names = new Set();
  const rest = markup.replace(/<\/[a-z0-9]+>|<[a-z0-9]+((?:\s+[a-z-]+(?:="[^"]*")?)*)\s*>/g, (_tag, attributes = '') => {
    for (const [, name] of attributes.matchAll(/\s([a-z-]+)(?:="[^"]*")?/g)) names.add(name);
    return '';
  });
  assert.ok(!rest.includes('<'), rest.slice(0, 200));
  for (const name of names) assert.ok(!name.startsWith('on') && ['class', 'role', 'aria-selected', 'tabindex', 'data-key', 'aria-label', 'type', 'data-select', 'aria-hidden', 'datetime', 'data-row-act', 'title', 'data-icon', 'data-job-action', 'href'].includes(name), name);
}

describe('stored settings that are not what they should be', () => {
  it('are read as empty, whatever they are', () => {
    const before = Object.getOwnPropertyNames(Object.prototype).join();
    for (const [name, load] of Object.entries(LOADERS)) {
      for (const value of JUNK) {
        const out = load(value);
        if (name === 'normalizeStats') assert.deepEqual(out, { v: 1, weeks: {}, seen: [] }, name);
        else assert.deepEqual(out, [], name);
      }
      const fromList = load(Array.from({ length: MANY }, (_unused, index) => JUNK[index % JUNK.length]));
      assert.equal(Array.isArray(fromList) ? fromList.length : Object.keys(fromList.weeks).length, 0, name);
    }
    assert.equal(Object.getOwnPropertyNames(Object.prototype).join(), before);
    assert.equal({}.polluted, undefined);
  });

  it('keep to their limits', () => {
    assert.equal(normalizeLocalJobs(Array.from({ length: MANY }, (_unused, index) => (index % 2 ? snoozeJob(index) : followJob(index)))).length, MAX_LOCAL_JOBS);
    assert.equal(MAX_LOCAL_JOBS, 60);
    assert.equal(normalizePins(Array.from({ length: MANY }, (_unused, index) => pin(index))).length, MAX_PINS);
    assert.equal(MAX_PINS, 50);
    assert.equal(normalizeSnippets(Array.from({ length: MANY }, (_unused, index) => snippet(index))).length, MAX_SNIPPETS);
    assert.deepEqual([MAX_SNIPPETS, MAX_BODY_BYTES], [30, 20 * 1024]);
    assert.equal(normalizeSearches(Array.from({ length: MANY }, (_unused, index) => ({ id: `q${index}`, name: XSS, query: XSS.repeat(10), scope: XSS, accountId: 0, path: XSS.repeat(100) }))).length, MAX_SAVED_SEARCHES);
    const unsubscribed = normalizeUnsubscribed(Array.from({ length: MANY }, (_unused, index) => ({ email: `U${index}@X.test`, at: index, how: 'web' })));
    assert.equal(unsubscribed.length, MAX_UNSUBSCRIBED);
    assert.equal(MAX_UNSUBSCRIBED, 200);
    assert.equal(unsubscribed[0].email, `u${MANY - 1}@x.test`);
    const ids = Array.from({ length: MANY }, (_unused, index) => `id${index}`);
    assert.equal(rememberFailures(new Set(ids), ['__proto__', XSS], [...ids, '__proto__']).length, MAX_REMEMBERED_FAILURES);
  });

  it('drop a snippet that is over its size instead of keeping part of it', () => {
    const kept = normalizeSnippets([snippet(1, { body: 'x'.repeat(MAX_BODY_BYTES) }), snippet(2, { body: 'x'.repeat(MAX_BODY_BYTES + 1) }), snippet(3, { body: '\u20ac'.repeat(7000) }), snippet(4, { id: '__proto__' }), snippet(5, { name: 'x'.repeat(61) }), snippet(6, { subject: 5 }), snippet(7, { html: 'true' })]);
    assert.deepEqual(kept.map((entry) => [entry.id, entry.html]), [['n1', true], ['__proto__', true], ['n7', false]]);
  });

  it('keep tracker statistics under their size, with only dates and domains as keys', () => {
    // Parsed, so "__proto__" is a key of the stored record like any other.
    const weeks = JSON.parse('{"__proto__":{"n":1,"t":{"polluted.example":1},"s":{}},"2026-13-45":{"n":1,"t":{},"s":{}},"2099-01-05":{"n":-5,"t":{"__proto__":5,"<img>":5,"text.example":"5","half.example":3.5,"big.example":1e300,"minus.example":-1,"ok.example":2},"s":{"toString":7}}}');
    for (let week = 0; week < 400; week += 1) {
      const day = new Date(Date.UTC(2020, 0, 6 + week * 7)).toISOString().slice(0, 10);
      weeks[day] = { n: 1e9, t: Object.fromEntries(Array.from({ length: 200 }, (_unused, index) => [`t${index}.${'x'.repeat(60)}.example`, 1e12])), s: Object.fromEntries(Array.from({ length: 200 }, (_unused, index) => [`s${index}.example`, -5])) };
    }
    const stats = normalizeStats({ v: 1, weeks, seen: [...Array.from({ length: MANY }, (_unused, index) => index.toString(16).padStart(8, '0')), '__proto__', XSS, 5] });
    assert.ok(JSON.stringify(stats).length <= 24_000);
    assert.ok(Object.keys(stats.weeks).length > 0);
    for (const [week, entry] of Object.entries(stats.weeks)) {
      assert.match(week, /^\d{4}-\d{2}-\d{2}$/);
      assert.ok(Number.isInteger(entry.n) && entry.n >= 0 && entry.n <= 1_000_000);
      for (const counts of [entry.t, entry.s]) {
        for (const [domain, count] of Object.entries(counts)) {
          assert.match(domain, /^[a-z0-9][a-z0-9.-]*$/);
          assert.ok(Number.isInteger(count) && count > 0 && count <= 1_000_000);
        }
      }
    }
    assert.deepEqual(stats.weeks['2099-01-05'], { n: 0, t: { 'big.example': 1_000_000, 'ok.example': 2 }, s: {} });
    assert.equal(stats.seen.length, 300);
    assert.equal({}.polluted, undefined);
  });

  it('cannot be addressed through a prototype', () => {
    for (const path of ['__proto__.x', 'a.__proto__.b', 'constructor.prototype.x', 'a..b', '']) assert.throws(() => splitPath(path), /Invalid settings path/, path);
    assert.equal(getAtPath({}, ['toString'], 'fallback'), 'fallback');
    assert.equal(getAtPath({ a: 1 }, ['a', 'constructor'], 'fallback'), 'fallback');
  });
});

describe('reminders read from hostile settings', () => {
  const stored = [
    snoozeJob(1),
    followJob(2),
    snoozeJob(3, { id: '__proto__' }),
    snoozeJob(4, { dueAt: 'NaN' }),
    snoozeJob(5, { dueAt: 1e308 }),
    snoozeJob(6, { dueAt: '+275760-09-13T00:00:00.000Z' }),
    followJob(7, { days: Number.NaN }),
    followJob(8, { days: 1.5 }),
    followJob(9, { to: ['@', XSS] }),
    followJob(10, { to: Array.from({ length: 5000 }, (_unused, index) => `u${index}@x.test`) }),
    followJob(11, { sentAt: 'Infinity' }),
    followJob(12, { sent: { path: XSS, uid: -1 } }),
    followJob(13, { status: XSS }),
    followJob(14, { subject: 'x'.repeat(100_000) }),
    snoozeJob(15, { snoozed: POLLUTING, folder: 'INBOX' }),
    snoozeJob(16, { kind: XSS }),
    JSON.parse('{"id":"p1","kind":"snooze","dueAt":"2026-11-14T00:00:00Z","folder":"INBOX","snoozed":{"path":"Snoozed"},"__proto__":{"polluted":true},"subject":{"toString":1}}'),
  ];

  it('keep only well formed jobs, with every text cut to its length', () => {
    const jobs = normalizeLocalJobs(stored);
    assert.deepEqual(jobs.map((job) => job.id), ['s1', 'f2', '__proto__', 's6', 'f9', 'f10', 'f12', 'f13', 'f14', 'p1']);
    for (const job of jobs) {
      assert.ok(Number.isFinite(Date.parse(job.dueAt)));
      assert.ok(job.subject.length <= 200 && (job.to ?? []).length <= 10 && (job.error ?? '').length <= 400);
      assert.ok(['waiting', 'working', 'returned', 'due', 'attention'].includes(job.status));
      assert.equal(Object.getPrototypeOf(job), Object.prototype);
    }
    assert.equal(jobs.find((job) => job.id === 'p1').subject, '');
    assert.equal(jobs.find((job) => job.id === 'f12').sent, undefined);
    assert.equal({}.polluted, undefined);
  });

  it('draw as text in the list and in every form of the reading pane', () => {
    let markup = '';
    for (const job of normalizeLocalJobs(stored)) {
      const detail = reminderDetail(job, env);
      markup += String(rowHtml(reminderRow(job, env), { checked: false, open: true, noun: 'reminder', modern: true }));
      for (const modern of [true, false]) markup += String(paneHtml(detail, modern)) + String(pageHtml(detail, modern, '#/mail/reminders', 'Reminders'));
    }
    assert.ok(markup.includes('&lt;img src=x onerror=window.__xss=1&gt;&quot;&#39;&gt;'));
    assertOnlyOurTags(markup);
  });
});

describe('the Scheduled and Reminders markup', () => {
  it('escapes every value it is given', () => {
    const breakout = `${XSS}" onmouseover="window.__xss=1`;
    const row = { key: breakout, seed: XSS, sender: breakout, subject: breakout, label: breakout, tone: breakout, time: breakout, iso: breakout, hint: breakout, urgent: true, aria: breakout, quick: { id: breakout, label: breakout, icon: breakout } };
    const model = {
      eyebrow: breakout,
      title: breakout,
      chips: [{ label: breakout, tone: breakout }],
      facts: [{ label: breakout, text: breakout, hint: breakout }, { label: breakout, chips: [breakout, breakout] }],
      notes: [{ tone: breakout, text: breakout }],
      footnote: breakout,
      actions: [{ id: breakout, label: breakout, primary: true }, { id: 'open', label: breakout, href: `#/mail/${breakout}` }],
    };
    let markup = String(rowHtml(row, { checked: breakout, open: true, noun: breakout, modern: true })) + String(rowHtml(row, { checked: false, open: false, noun: 'message', modern: false }));
    for (const modern of [true, false]) markup += String(paneHtml(model, modern)) + String(pageHtml(model, modern, breakout, breakout));
    assertOnlyOurTags(markup);
    assert.ok(!markup.includes('" onmouseover="'));
    assert.ok(markup.includes('&quot; onmouseover=&quot;window.__xss=1'));
  });

  it('shows a scheduled message with markup in its summary as text', () => {
    let markup = '';
    for (const status of ['pending', 'sending', 'sent', 'failed', 'attention', XSS]) {
      const job = { id: XSS, status, sendAt: iso(60), summary: { to: [`${XSS} <a@x.test>`, XSS], subject: XSS }, error: XSS, note: XSS, draft: { accountId: XSS, folder: XSS, uid: 3 } };
      markup += String(rowHtml(scheduledRow(job, env), { checked: true, open: false, noun: 'message', modern: true })) + String(paneHtml(scheduledDetail(job, env), true)) + String(pageHtml(scheduledDetail(job, env), false, '#/mail/scheduled', 'Scheduled'));
    }
    assertOnlyOurTags(markup);
  });
});
