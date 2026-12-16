import { TRACKERS, cleanTrackingParams, findTracker, isTrackingParam, registrableDomain } from './tracker-list';

describe('tracker list', () => {
  it('finds a provider by host and by any sub-domain of it, and never by a lookalike', () => {
    expect(findTracker('list-manage.com')?.name).toBe('Mailchimp');
    expect(findTracker('us12.campaign-archive.list-manage.com')?.domain).toBe('mailchimp.com');
    expect(findTracker('click.mail.list-manage.com.')?.name).toBe('Mailchimp');
    expect(findTracker('UPPER.LIST-MANAGE.COM')?.name).toBe('Mailchimp');
    expect(findTracker('notlist-manage.com')).toBe(null);
    expect(findTracker('list-manage.com.evil.example')).toBe(null);
    expect(findTracker('example.com')).toBe(null);
    expect(findTracker('')).toBe(null);
    expect(findTracker('com')).toBe(null);
  });

  it('numbered Campaign Monitor hosts are covered', () => {
    expect(findTracker('t.cmail19.com')?.name).toBe('Campaign Monitor');
    expect(findTracker('cmail1.com')?.name).toBe('Campaign Monitor');
    expect(findTracker('cmail21.com')).toBe(null);
  });

  it('has no duplicate host between providers and well-formed entries', () => {
    const seen = new Map();
    for (const entry of TRACKERS) {
      expect(entry.name && entry.domain && entry.hosts.length > 0).toBeTruthy();
      for (const host of entry.hosts) {
        expect(host).toMatch(/^[a-z0-9.-]+\.[a-z]{2,}$/);
        expect(seen.has(host)).toBe(false);
        seen.set(host, entry.name);
      }
    }
  });

  it('treats ad pixels as image-only so a plain link to the site is not flagged', () => {
    expect(findTracker('www.facebook.com')?.imageOnly).toBe(true);
    expect(findTracker('list-manage.com')?.imageOnly).toBe(false);
  });

  it('names the registrable domain of a host', () => {
    expect(registrableDomain('click.news.example.com')).toBe('example.com');
    expect(registrableDomain('example.com')).toBe('example.com');
    expect(registrableDomain('t.news.example.co.uk')).toBe('example.co.uk');
    expect(registrableDomain('shop.example.com.au.')).toBe('example.com.au');
    expect(registrableDomain('localhost')).toBe('localhost');
  });
});

describe('tracking parameters', () => {
  it('recognises the families and the single names, in any case', () => {
    for (const name of [
      'utm_source',
      'UTM_Medium',
      'utm_anything',
      'fbclid',
      'gclid',
      'mc_eid',
      'msclkid',
      '_hsenc',
      'mkt_tok',
      'pk_campaign',
      'ttclid',
    ])
      expect(isTrackingParam(name)).toBe(true);
    for (const name of ['id', 'token', 'q', 'page', 'utm', 'source', 'ref', 'lang', 'u', 'e'])
      expect(isTrackingParam(name)).toBe(false);
  });

  it('removes only tracking parameters and keeps the rest of the address byte for byte', () => {
    const result = cleanTrackingParams(
      'https://shop.example.com/p/1?color=red%20blue&utm_source=news&fbclid=abc&size=m#reviews',
    );
    expect(result.url).toBe('https://shop.example.com/p/1?color=red%20blue&size=m#reviews');
    expect(result.removed).toStrictEqual(['utm_source', 'fbclid']);
  });

  it('drops the question mark when nothing is left, and keeps the fragment', () => {
    expect(cleanTrackingParams('https://a.example/x?utm_source=a&gclid=b#top').url).toBe('https://a.example/x#top');
    expect(cleanTrackingParams('https://a.example/x?utm_source=a').url).toBe('https://a.example/x');
  });

  it('returns an address unchanged when there is nothing to remove', () => {
    for (const url of [
      'https://a.example/x',
      'https://a.example/x?a=1&b=2',
      'https://a.example/x?a=1&&b=2',
      'https://a.example/x?',
      'https://a.example/#frag?utm_source=a',
    ]) {
      expect(cleanTrackingParams(url)).toStrictEqual({ url, removed: [] });
    }
  });

  it('handles encoded names and valueless parameters, and ignores other schemes', () => {
    expect(cleanTrackingParams('https://a.example/?utm%5Fsource=x&keep=1&gclid').url).toBe('https://a.example/?keep=1');
    for (const url of [
      'mailto:a@b.example?utm_source=x',
      'tel:+123',
      '#utm_source=1',
      'javascript:void(0)?utm_source=1',
    ])
      expect(cleanTrackingParams(url)).toStrictEqual({ url, removed: [] });
  });
});
