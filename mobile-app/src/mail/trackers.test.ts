import { createScan, domainCounts, hasFindings, imageKind, pixelTotal, shortUrl, trackerSummary } from './trackers';

describe('image classification', () => {
  it('flags 1x1, 0x0 and one-sided zero images, with or without px, from attributes or style', () => {
    expect(imageKind({ width: '1', height: '1' })).toBe('pixel');
    expect(imageKind({ width: '1px', height: '1px' })).toBe('pixel');
    expect(imageKind({ width: '0', height: '0' })).toBe('pixel');
    expect(imageKind({ width: '0', height: '50' })).toBe('pixel');
    expect(imageKind({ width: '1' })).toBe('pixel');
    expect(imageKind({ style: 'width:1px;height:1px' })).toBe('pixel');
    expect(imageKind({ style: 'WIDTH: 1px !important; height: 0' })).toBe('pixel');
  });

  it('flags hidden images', () => {
    expect(imageKind({ style: 'display:none' })).toBe('hidden');
    expect(imageKind({ style: 'color:red; visibility : hidden' })).toBe('hidden');
    expect(imageKind({ style: 'opacity:0' })).toBe('hidden');
    expect(imageKind({ style: 'opacity:0.0;' })).toBe('hidden');
    expect(imageKind({ width: '300', height: '200', hidden: true })).toBe('hidden');
  });

  it('leaves ordinary images alone', () => {
    expect(imageKind({ width: '600', height: '200' })).toBe(null);
    expect(imageKind({ width: '100%' })).toBe(null);
    expect(imageKind({ width: '2', height: '2' })).toBe(null);
    expect(imageKind({ width: '1', height: '40' })).toBe(null);
    expect(imageKind({ style: 'opacity:0.5' })).toBe(null);
    expect(imageKind({ style: 'display:block;width:300px' })).toBe(null);
    expect(imageKind({})).toBe(null);
  });

  it('shows who and what without the query, shortened', () => {
    expect(shortUrl('https://track.list-manage.com/track/open.php?u=1&id=2&e=3')).toBe(
      'track.list-manage.com/track/open.php?...',
    );
    expect(shortUrl('//cdn.example.net/p.gif')).toBe('cdn.example.net/p.gif');
    expect(shortUrl('https://example.com/')).toBe('example.com');
    expect(shortUrl(`https://example.com/${'a'.repeat(300)}`).length <= 72).toBeTruthy();
    expect(shortUrl('not a url')).toBe('');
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

    expect(pixelTotal(result)).toBe(5);
    expect(result.pixels.map((pixel) => pixel.kind)).toStrictEqual(['pixel', 'pixel', 'known', 'hidden', 'known']);
    expect(result.pixels.map((pixel) => pixel.loaded)).toStrictEqual([false, false, false, true, false]);
    expect(result.pixels[0]?.domain).toBe('mailchimp.com');
    expect(result.pixels[0]?.name).toBe('Mailchimp');
    expect(result.pixels[1]?.domain).toBe('mailchimp-like.example');
    expect(result.pixels[1]?.name).toBe('');
    expect(result.pixels[0]?.url).toBe('track.us1.list-manage.com/track/open.php?...');
    expect(result.clicks).toStrictEqual([{ domain: 'mailchimp.com', name: 'Mailchimp', links: 2 }]);
    expect(result.taggedLinks).toBe(3);
    expect(result.params).toStrictEqual([
      { name: 'fbclid', count: 1 },
      { name: 'utm_medium', count: 1 },
      { name: 'utm_source', count: 1 },
    ]);
    expect(hasFindings(result)).toBe(true);
  });

  it('finds nothing in an ordinary message', () => {
    const scan = createScan();
    scan.image({ src: 'https://cdn.example.com/hero.png', width: '600' }, false);
    scan.link('https://example.com/page?id=4');
    const result = scan.result();
    expect(hasFindings(result)).toBe(false);
    expect(trackerSummary(result, false)).toBe('');
    expect(domainCounts(result)).toStrictEqual([]);
  });

  it('caps what it keeps for a hostile message but still counts everything', () => {
    const scan = createScan();
    for (let index = 0; index < 500; index += 1)
      scan.image({ src: `https://t${index}.example.net/p.gif`, width: '1', height: '1' }, false);
    for (let index = 0; index < 500; index += 1) scan.link(`https://u${index}.createsend.com/t/${index}`);
    const result = scan.result();
    expect(result.pixels.length).toBe(200);
    expect(pixelTotal(result)).toBe(500);
    expect(result.clicks.length).toBe(1);
    expect(result.clicks[0]?.links).toBe(500);
  });

  it('writes the quiet summary line', () => {
    const scan = createScan();
    for (const host of ['a.list-manage.com', 'b.list-manage.com', 'c.list-manage.com'])
      scan.image({ src: `https://${host}/o.gif`, width: '1', height: '1' }, false);
    scan.image({ src: 'https://px.example.net/o.gif', width: '1', height: '1' }, false);
    expect(trackerSummary(scan.result(), false)).toBe('Blocked 3 trackers from mailchimp.com and 1 more');
    expect(trackerSummary(scan.result(), true)).toBe('Loaded 3 trackers from mailchimp.com and 1 more');

    const one = createScan();
    one.image({ src: 'https://px.example.net/o.gif', width: '1', height: '1' }, false);
    expect(trackerSummary(one.result(), false)).toBe('Blocked 1 tracker from example.net');

    const links = createScan();
    links.link('https://click.list-manage.com/x');
    links.link('https://r.createsend.com/y');
    expect(trackerSummary(links.result(), false)).toBe(
      'Links go through createsend.com and 1 more, which can see that you clicked',
    );

    const params = createScan();
    params.link('https://a.example/?utm_source=x');
    expect(trackerSummary(params.result(), false)).toBe('1 link carries tracking parameters');
    params.link('https://b.example/?gclid=x');
    expect(trackerSummary(params.result(), false)).toBe('2 links carry tracking parameters');
  });

  it('counts each pixel and each link-tracking service once per message for the report', () => {
    const scan = createScan();
    scan.image({ src: 'https://a.list-manage.com/o.gif', width: '1', height: '1' }, false);
    scan.image({ src: 'https://b.list-manage.com/o.gif', width: '1', height: '1' }, false);
    scan.link('https://click.list-manage.com/1');
    scan.link('https://click.list-manage.com/2');
    scan.link('https://r.createsend.com/3');
    expect(domainCounts(scan.result())).toStrictEqual([
      { domain: 'mailchimp.com', count: 3 },
      { domain: 'createsend.com', count: 1 },
    ]);
  });
});
