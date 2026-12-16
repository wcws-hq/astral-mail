import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cleanCss } from '../../web/js/views/mail/sanitize.js';
import { TRACKERS, cleanTrackingParams, findTracker, isTrackingParam, registrableDomain } from '../../web/js/views/mail/tracker-list.js';
import { STATS_PATH, emptyStats, messageKey, normalizeStats, recordMessage, summarize, weekStart } from '../../web/js/views/mail/tracker-stats.js';
import { createScan, domainCounts, hasFindings, imageKind, pixelTotal, shortUrl, trackerSummary } from '../../web/js/views/mail/trackers.js';
import { HOW, MAX_UNSUBSCRIBED, composeQuery, findUnsubscribed, looksLikeBulkMail, normalizeUnsubscribed, rememberUnsubscribed, rememberedText } from '../../web/js/views/mail/unsubscribe-model.js';

const DAY = 86_400_000;
const NOW = Date.parse('2026-11-14T12:00:00Z');

describe('tracker list', () => {
  it('finds a provider by host and by any sub-domain of it, and never by a lookalike', () => {
    assert.equal(findTracker('list-manage.com')?.name, 'Mailchimp');
    assert.equal(findTracker('us12.campaign-archive.list-manage.com')?.domain, 'mailchimp.com');
    assert.equal(findTracker('click.mail.list-manage.com.')?.name, 'Mailchimp');
    assert.equal(findTracker('UPPER.LIST-MANAGE.COM')?.name, 'Mailchimp');
    assert.equal(findTracker('notlist-manage.com'), null);
    assert.equal(findTracker('list-manage.com.evil.example'), null);
    assert.equal(findTracker('example.com'), null);
    assert.equal(findTracker(''), null);
    assert.equal(findTracker('com'), null);
  });

  it('numbered Campaign Monitor hosts are covered', () => {
    assert.equal(findTracker('t.cmail19.com')?.name, 'Campaign Monitor');
    assert.equal(findTracker('cmail1.com')?.name, 'Campaign Monitor');
    assert.equal(findTracker('cmail21.com'), null);
  });

  it('has no duplicate host between providers and well-formed entries', () => {
    const seen = new Map();
    for (const entry of TRACKERS) {
      assert.ok(entry.name && entry.domain && entry.hosts.length > 0, entry.name);
      for (const host of entry.hosts) {
        assert.match(host, /^[a-z0-9.-]+\.[a-z]{2,}$/, host);
        assert.equal(seen.has(host), false, `${host} listed by ${seen.get(host)} and ${entry.name}`);
        seen.set(host, entry.name);
      }
    }
  });

  it('treats ad pixels as image-only so a plain link to the site is not flagged', () => {
    assert.equal(findTracker('www.facebook.com')?.imageOnly, true);
    assert.equal(findTracker('list-manage.com')?.imageOnly, false);
  });

  it('names the registrable domain of a host', () => {
    assert.equal(registrableDomain('click.news.example.com'), 'example.com');
    assert.equal(registrableDomain('example.com'), 'example.com');
    assert.equal(registrableDomain('t.news.example.co.uk'), 'example.co.uk');
    assert.equal(registrableDomain('shop.example.com.au.'), 'example.com.au');
    assert.equal(registrableDomain('localhost'), 'localhost');
  });
});

describe('tracking parameters', () => {
  it('recognises the families and the single names, in any case', () => {
    for (const name of ['utm_source', 'UTM_Medium', 'utm_anything', 'fbclid', 'gclid', 'mc_eid', 'msclkid', '_hsenc', 'mkt_tok', 'pk_campaign', 'ttclid']) assert.equal(isTrackingParam(name), true, name);
    for (const name of ['id', 'token', 'q', 'page', 'utm', 'source', 'ref', 'lang', 'u', 'e']) assert.equal(isTrackingParam(name), false, name);
  });

  it('removes only tracking parameters and keeps the rest of the address byte for byte', () => {
    const result = cleanTrackingParams('https://shop.example.com/p/1?color=red%20blue&utm_source=news&fbclid=abc&size=m#reviews');
    assert.equal(result.url, 'https://shop.example.com/p/1?color=red%20blue&size=m#reviews');
    assert.deepEqual(result.removed, ['utm_source', 'fbclid']);
  });

  it('drops the question mark when nothing is left, and keeps the fragment', () => {
    assert.equal(cleanTrackingParams('https://a.example/x?utm_source=a&gclid=b#top').url, 'https://a.example/x#top');
    assert.equal(cleanTrackingParams('https://a.example/x?utm_source=a').url, 'https://a.example/x');
  });

  it('returns an address unchanged when there is nothing to remove', () => {
    for (const url of ['https://a.example/x', 'https://a.example/x?a=1&b=2', 'https://a.example/x?a=1&&b=2', 'https://a.example/x?', 'https://a.example/#frag?utm_source=a']) {
      assert.deepEqual(cleanTrackingParams(url), { url, removed: [] }, url);
    }
  });

  it('handles encoded names and valueless parameters, and ignores other schemes', () => {
    assert.equal(cleanTrackingParams('https://a.example/?utm%5Fsource=x&keep=1&gclid').url, 'https://a.example/?keep=1');
    for (const url of ['mailto:a@b.example?utm_source=x', 'tel:+123', '#utm_source=1', 'javascript:void(0)?utm_source=1']) assert.deepEqual(cleanTrackingParams(url), { url, removed: [] });
  });
});

describe('image classification', () => {
  it('flags 1x1, 0x0 and one-sided zero images, with or without px, from attributes or style', () => {
    assert.equal(imageKind({ width: '1', height: '1' }), 'pixel');
    assert.equal(imageKind({ width: '1px', height: '1px' }), 'pixel');
    assert.equal(imageKind({ width: '0', height: '0' }), 'pixel');
    assert.equal(imageKind({ width: '0', height: '50' }), 'pixel');
    assert.equal(imageKind({ width: '1' }), 'pixel');
    assert.equal(imageKind({ style: 'width:1px;height:1px' }), 'pixel');
    assert.equal(imageKind({ style: 'WIDTH: 1px !important; height: 0' }), 'pixel');
  });

  it('flags hidden images', () => {
    assert.equal(imageKind({ style: 'display:none' }), 'hidden');
    assert.equal(imageKind({ style: 'color:red; visibility : hidden' }), 'hidden');
    assert.equal(imageKind({ style: 'opacity:0' }), 'hidden');
    assert.equal(imageKind({ style: 'opacity:0.0;' }), 'hidden');
    assert.equal(imageKind({ width: '300', height: '200', hidden: true }), 'hidden');
  });

  it('leaves ordinary images alone', () => {
    assert.equal(imageKind({ width: '600', height: '200' }), null);
    assert.equal(imageKind({ width: '100%' }), null);
    assert.equal(imageKind({ width: '2', height: '2' }), null);
    assert.equal(imageKind({ width: '1', height: '40' }), null);
    assert.equal(imageKind({ style: 'opacity:0.5' }), null);
    assert.equal(imageKind({ style: 'display:block;width:300px' }), null);
    assert.equal(imageKind({}), null);
  });

  it('shows who and what without the query, shortened', () => {
    assert.equal(shortUrl('https://track.list-manage.com/track/open.php?u=1&id=2&e=3'), 'track.list-manage.com/track/open.php?...');
    assert.equal(shortUrl('//cdn.example.net/p.gif'), 'cdn.example.net/p.gif');
    assert.equal(shortUrl('https://example.com/'), 'example.com');
    assert.ok(shortUrl(`https://example.com/${'a'.repeat(300)}`).length <= 72);
    assert.equal(shortUrl('not a url'), '');
  });
});

describe('message scan', () => {
  it('counts pixels, known trackers, tracking services behind links and parameters', () => {
    const scan = createScan();
    scan.image({ src: 'https://track.us1.list-manage.com/track/open.php?u=1', width: '1', height: '1' }, false);
    scan.image({ src: 'https://a.mailchimp-like.example/hello.gif', width: '1', height: '1' }, false);
    scan.image({ src: 'https://cdn.example.com/hero.png', width: '600', height: '300' }, false);
    scan.image({ src: 'https://www.facebook.com/tr?id=1', width: '300' }, false);
    scan.image({ src: 'https://news.example.com/o.gif', style: 'display:none' }, true);
    scan.resource('https://px.ads.linkedin.com/collect', false);
    scan.resource('https://cdn.example.com/bg.png', false);
    scan.link('https://click.list-manage.com/track/click?u=1&id=2');
    scan.link('https://click.list-manage.com/track/click?u=1&id=3');
    scan.link('https://shop.example.com/p?utm_source=news&utm_medium=email&fbclid=1');
    scan.link('https://www.facebook.com/page');
    scan.link('mailto:a@b.example');
    scan.link('not a url');
    const result = scan.result();

    assert.equal(pixelTotal(result), 5);
    assert.deepEqual(result.pixels.map((pixel) => pixel.kind), ['pixel', 'pixel', 'known', 'hidden', 'known']);
    assert.deepEqual(result.pixels.map((pixel) => pixel.loaded), [false, false, false, true, false]);
    assert.equal(result.pixels[0].domain, 'mailchimp.com');
    assert.equal(result.pixels[0].name, 'Mailchimp');
    assert.equal(result.pixels[1].domain, 'mailchimp-like.example');
    assert.equal(result.pixels[1].name, '');
    assert.equal(result.pixels[0].url, 'track.us1.list-manage.com/track/open.php?...');
    assert.deepEqual(result.clicks, [{ domain: 'mailchimp.com', name: 'Mailchimp', links: 2 }]);
    assert.equal(result.taggedLinks, 3, 'two tracked redirects and one link with parameters; a plain facebook.com link is not tracked');
    assert.deepEqual(result.params, [{ name: 'fbclid', count: 1 }, { name: 'utm_medium', count: 1 }, { name: 'utm_source', count: 1 }]);
    assert.equal(hasFindings(result), true);
  });

  it('finds nothing in an ordinary message', () => {
    const scan = createScan();
    scan.image({ src: 'https://cdn.example.com/hero.png', width: '600' }, false);
    scan.link('https://example.com/page?id=4');
    const result = scan.result();
    assert.equal(hasFindings(result), false);
    assert.equal(trackerSummary(result, false), '');
    assert.deepEqual(domainCounts(result), []);
  });

  it('caps what it keeps for a hostile message but still counts everything', () => {
    const scan = createScan();
    for (let index = 0; index < 500; index += 1) scan.image({ src: `https://t${index}.example.net/p.gif`, width: '1', height: '1' }, false);
    for (let index = 0; index < 500; index += 1) scan.link(`https://u${index}.createsend.com/t/${index}`);
    const result = scan.result();
    assert.equal(result.pixels.length, 200);
    assert.equal(pixelTotal(result), 500);
    assert.equal(result.clicks.length, 1, 'one service');
    assert.equal(result.clicks[0].links, 500);
  });

  it('writes the quiet summary line', () => {
    const scan = createScan();
    for (const host of ['a.list-manage.com', 'b.list-manage.com', 'c.list-manage.com']) scan.image({ src: `https://${host}/o.gif`, width: '1', height: '1' }, false);
    scan.image({ src: 'https://px.example.net/o.gif', width: '1', height: '1' }, false);
    assert.equal(trackerSummary(scan.result(), false), 'Blocked 3 trackers from mailchimp.com and 1 more');
    assert.equal(trackerSummary(scan.result(), true), 'Loaded 3 trackers from mailchimp.com and 1 more');

    const one = createScan();
    one.image({ src: 'https://px.example.net/o.gif', width: '1', height: '1' }, false);
    assert.equal(trackerSummary(one.result(), false), 'Blocked 1 tracker from example.net');

    const links = createScan();
    links.link('https://click.list-manage.com/x');
    links.link('https://r.createsend.com/y');
    assert.equal(trackerSummary(links.result(), false), 'Links go through createsend.com and 1 more, which can see that you clicked');

    const params = createScan();
    params.link('https://a.example/?utm_source=x');
    assert.equal(trackerSummary(params.result(), false), '1 link carries tracking parameters');
    params.link('https://b.example/?gclid=x');
    assert.equal(trackerSummary(params.result(), false), '2 links carry tracking parameters');
  });

  it('counts each pixel and each link-tracking service once per message for the report', () => {
    const scan = createScan();
    scan.image({ src: 'https://a.list-manage.com/o.gif', width: '1', height: '1' }, false);
    scan.image({ src: 'https://b.list-manage.com/o.gif', width: '1', height: '1' }, false);
    scan.link('https://click.list-manage.com/1');
    scan.link('https://click.list-manage.com/2');
    scan.link('https://r.createsend.com/3');
    assert.deepEqual(domainCounts(scan.result()), [{ domain: 'mailchimp.com', count: 3 }, { domain: 'createsend.com', count: 1 }]);
  });
});

describe('sanitiser CSS report', () => {
  it('lists the remote url() targets it met, kept or blocked, and not data URLs', () => {
    const css = '.a{background:url(https://t.list-manage.com/a.png)}.b{background:url("//x.example/b.png")}.c{background:url(data:image/png;base64,AA)}.d{background:url(local.png)}';
    assert.deepEqual(cleanCss(css, false).urls, ['https://t.list-manage.com/a.png', '//x.example/b.png']);
    assert.deepEqual(cleanCss(css, true).urls, ['https://t.list-manage.com/a.png', '//x.example/b.png']);
    assert.deepEqual(cleanCss('p{color:red}', false).urls, []);
  });
});

describe('privacy report statistics', () => {
  const hits = (...pairs) => pairs.map(([domain, count]) => ({ domain, count }));

  it('adds a message to this week and counts it once', () => {
    let stats = emptyStats();
    const first = recordMessage(stats, { key: messageKey('0/folderINBOX/1'), sender: 'news.example.com', hits: hits(['mailchimp.com', 2], ['example.net', 1]), now: NOW });
    assert.deepEqual(first.weeks['2026-11-09'], { n: 1, t: { 'mailchimp.com': 2, 'example.net': 1 }, s: { 'news.example.com': 1 } });
    assert.equal(recordMessage(first, { key: messageKey('0/folderINBOX/1'), sender: 'news.example.com', hits: hits(['mailchimp.com', 2]), now: NOW }), first, 'same message again changes nothing');
    stats = recordMessage(first, { key: messageKey('0/folderINBOX/2'), sender: 'news.example.com', hits: hits(['mailchimp.com', 1]), now: NOW + DAY });
    assert.deepEqual(stats.weeks['2026-11-09'], { n: 2, t: { 'mailchimp.com': 3, 'example.net': 1 }, s: { 'news.example.com': 2 } });
  });

  it('ignores a message with no trackers', () => {
    const stats = emptyStats();
    assert.equal(recordMessage(stats, { key: 'aaaaaaaa', sender: 'a.example', hits: [], now: NOW }), stats);
  });

  it('puts messages in weekly buckets that start on Monday (UTC)', () => {
    assert.equal(weekStart(Date.parse('2026-11-09T00:00:00Z')), '2026-11-09');
    assert.equal(weekStart(Date.parse('2026-11-15T23:59:59Z')), '2026-11-09');
    assert.equal(weekStart(Date.parse('2026-11-16T00:00:00Z')), '2026-11-16');
    assert.equal(weekStart(Date.parse('2026-01-01T10:00:00Z')), '2025-12-29');
  });

  it('keeps at most 14 weeks, 30 entries per week and 300 message keys', () => {
    let stats = emptyStats();
    for (let week = 0; week < 30; week += 1) {
      stats = recordMessage(stats, { key: messageKey(`w${week}`), sender: 's.example', hits: hits(['a.example', 1]), now: NOW - week * 7 * DAY });
    }
    assert.equal(Object.keys(stats.weeks).length, 14);
    assert.ok(stats.weeks['2026-11-09'], 'the newest week is kept');
    assert.equal(stats.weeks[weekStart(NOW - 29 * 7 * DAY)], undefined, 'the oldest is dropped');

    stats = emptyStats();
    for (let index = 0; index < 100; index += 1) {
      stats = recordMessage(stats, { key: messageKey(`m${index}`), sender: `s${index}.example`, hits: hits([`t${index}.example`, index + 1]), now: NOW });
    }
    const week = stats.weeks['2026-11-09'];
    assert.equal(Object.keys(week.t).length, 30);
    assert.equal(Object.keys(week.s).length, 30);
    assert.ok(week.t['t99.example'], 'the biggest entries survive');
    assert.equal(week.t['t0.example'], undefined);
    assert.equal(week.n, 100);

    for (let index = 0; index < 500; index += 1) stats = recordMessage(stats, { key: messageKey(`k${index}`), sender: 's.example', hits: hits(['a.example', 1]), now: NOW });
    assert.ok(stats.seen.length <= 300);
  });

  it('stays under its total size limit however many different names arrive', () => {
    let stats = emptyStats();
    for (let week = 0; week < 14; week += 1) {
      for (let index = 0; index < 60; index += 1) {
        stats = recordMessage(stats, { key: messageKey(`${week}-${index}`), sender: `${'s'.repeat(60)}${index}.example`, hits: hits([`${'t'.repeat(60)}${index}.example`, 1]), now: NOW - week * 7 * DAY });
      }
    }
    assert.ok(JSON.stringify(stats).length <= 24_000, String(JSON.stringify(stats).length));
    assert.ok(Object.keys(stats.weeks).length >= 1);
  });

  it('summarises the last 90 days and leaves older weeks out', () => {
    let stats = emptyStats();
    stats = recordMessage(stats, { key: messageKey('a'), sender: 'a.example', hits: hits(['mailchimp.com', 2]), now: NOW });
    stats = recordMessage(stats, { key: messageKey('b'), sender: 'b.example', hits: hits(['mailchimp.com', 1], ['example.net', 4]), now: NOW - 20 * DAY });
    stats = recordMessage(stats, { key: messageKey('c'), sender: 'a.example', hits: hits(['old.example', 9]), now: NOW - 120 * DAY });
    const report = summarize(stats, NOW);
    assert.equal(report.messages, 2);
    assert.equal(report.hits, 7);
    assert.deepEqual(report.trackers, hits(['example.net', 4], ['mailchimp.com', 3]));
    assert.deepEqual(report.senders, [{ domain: 'a.example', count: 1 }, { domain: 'b.example', count: 1 }]);
    assert.equal(summarize(emptyStats(), NOW).messages, 0);
    assert.equal(summarize(stats, NOW + 400 * DAY).messages, 0, 'everything has aged out');
  });

  it('never trusts a stored value: malformed records become empty or lose their bad parts', () => {
    for (const raw of [null, undefined, 'x', 5, [], {}, { v: 2, weeks: {} }, { v: 1 }, { v: 1, weeks: [] }]) assert.deepEqual(normalizeStats(raw), emptyStats(), JSON.stringify(raw));
    const cleaned = normalizeStats({
      v: 1,
      weeks: {
        '2026-11-09': { n: 3.5, t: { 'ok.example': 2, 'Bad Name': 1, '__proto__': 5, 'neg.example': -1, 'text.example': 'x' }, s: 'nope' },
        'not-a-week': { n: 1, t: {}, s: {} },
        '2026-13-45': { n: 1, t: {}, s: {} },
        '2026-11-16': 'x',
      },
      seen: ['deadbeef', 'zzzzzzzz', 5, 'DEADBEEF', 'abc'],
    });
    assert.deepEqual(cleaned, { v: 1, weeks: { '2026-11-09': { n: 0, t: { 'ok.example': 2 }, s: {} } }, seen: ['deadbeef'] });
  });

  it('refuses to record a hit with an unusable domain name', () => {
    const stats = recordMessage(emptyStats(), { key: messageKey('x'), sender: 'Bad Sender!', hits: hits(['bad name', 1], ['good.example', 1]), now: NOW });
    assert.deepEqual(stats.weeks['2026-11-09'], { n: 1, t: { 'good.example': 1 }, s: {} });
  });

  it('uses the setting name the report card and the message view share', () => {
    assert.equal(STATS_PATH, 'trackerStats');
    assert.match(messageKey('0/folderINBOX/1'), /^[0-9a-f]{8}$/);
    assert.notEqual(messageKey('0/folderINBOX/1'), messageKey('0/folderINBOX/2'));
  });
});

describe('unsubscribed senders', () => {
  it('remembers a sender once, newest first, lower-cased', () => {
    let list = [];
    list = rememberUnsubscribed(list, { email: 'News@Sender.Example', how: 'one-click', at: 100 });
    list = rememberUnsubscribed(list, { email: 'other@sender.example', how: 'web', at: 200 });
    list = rememberUnsubscribed(list, { email: 'news@sender.example', how: 'email', at: 300 });
    assert.deepEqual(list, [
      { email: 'news@sender.example', at: 300, how: 'email' },
      { email: 'other@sender.example', at: 200, how: 'web' },
    ]);
    assert.deepEqual(findUnsubscribed(list, 'NEWS@sender.example'), { email: 'news@sender.example', at: 300, how: 'email' });
    assert.equal(findUnsubscribed(list, 'nobody@sender.example'), undefined);
    assert.equal(findUnsubscribed(list, ''), undefined);
    assert.equal(findUnsubscribed(list, undefined), undefined);
  });

  it('refuses invalid entries', () => {
    const list = [];
    assert.equal(rememberUnsubscribed(list, { email: 'not an address', how: 'web', at: 1 }), list);
    assert.equal(rememberUnsubscribed(list, { email: 'a@b.example', how: 'carrier-pigeon', at: 1 }), list);
  });

  it('is capped', () => {
    let list = [];
    for (let index = 0; index < MAX_UNSUBSCRIBED + 50; index += 1) list = rememberUnsubscribed(list, { email: `s${index}@x.example`, how: 'web', at: index });
    assert.equal(list.length, MAX_UNSUBSCRIBED);
    assert.equal(list[0].email, `s${MAX_UNSUBSCRIBED + 49}@x.example`);
    assert.equal(findUnsubscribed(list, 's0@x.example'), undefined);
  });

  it('cleans a stored list', () => {
    assert.deepEqual(normalizeUnsubscribed(undefined), []);
    assert.deepEqual(normalizeUnsubscribed('x'), []);
    const cleaned = normalizeUnsubscribed([
      { email: 'A@b.example', at: 5, how: 'web' },
      { email: 'a@b.example', at: 9, how: 'email' },
      { email: 'bad', at: 1, how: 'web' },
      { email: 'c@d.example', at: 'x', how: 'web' },
      { email: 'c@d.example', at: 3, how: 'nope' },
      null,
      7,
    ]);
    assert.deepEqual(cleaned, [{ email: 'a@b.example', at: 9, how: 'email' }]);
    assert.deepEqual(HOW, ['one-click', 'email', 'web']);
  });

  it('words the reminder by what really happened', () => {
    assert.match(rememberedText({ how: 'one-click' }, 'Linear', '3 Nov 2026'), /^You unsubscribed on 3 Nov 2026\./);
    assert.match(rememberedText({ how: 'email' }, 'Linear', '3 Nov 2026'), /started unsubscribing from Linear by email on 3 Nov 2026/);
    assert.match(rememberedText({ how: 'web' }, 'Linear', '3 Nov 2026'), /opened the unsubscribe page of Linear on 3 Nov 2026/);
  });
});

describe('bulk mail hint and mailto link', () => {
  const none = { pixels: [], clicks: [], extraPixels: 0 };

  it('looks for trackers and for unsubscribe wording in several languages', () => {
    assert.equal(looksLikeBulkMail([{ html: '<p>Hi Sam, lunch?</p>' }], none), false);
    assert.equal(looksLikeBulkMail([{ html: '<a>Unsubscribe</a>' }], none), true);
    assert.equal(looksLikeBulkMail([{ html: '<a>Click to UNSUBSCRIBE from this list</a>' }], none), true);
    assert.equal(looksLikeBulkMail([{ html: 'Pour vous désinscrire' }], none), true);
    assert.equal(looksLikeBulkMail([{ html: 'Hier abmelden' }], none), true);
    assert.equal(looksLikeBulkMail([{ html: 'Manage your preferences' }], none), true);
    assert.equal(looksLikeBulkMail([{ html: 'plain' }], { pixels: [{}], clicks: [], extraPixels: 0 }), true);
    assert.equal(looksLikeBulkMail([], { pixels: [], clicks: [{}], extraPixels: 0 }), true);
    assert.equal(looksLikeBulkMail([], none), false);
  });

  it('builds the composer link the compose page reads', () => {
    const query = new URLSearchParams(composeQuery({ to: ['a@x.example', 'b@x.example'], cc: ['c@x.example'], subject: 'Unsubscribe me', body: 'Please\nremove me' }));
    assert.equal(query.get('to'), 'a@x.example,b@x.example');
    assert.equal(query.get('cc'), 'c@x.example');
    assert.equal(query.get('subject'), 'Unsubscribe me');
    assert.equal(query.get('body'), 'Please\nremove me');
    assert.equal(composeQuery({ to: ['a@x.example'], cc: [], subject: '', body: '' }), 'to=a%40x.example');
  });
});
