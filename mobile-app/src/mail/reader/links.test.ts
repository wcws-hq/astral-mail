import { decideNavigation, isOwnDocument, parseMailto } from './links';

describe('decideNavigation', () => {
  it('lets the message page load itself and jump inside itself', () => {
    expect(decideNavigation({ url: 'about:blank' })).toEqual({ kind: 'allow' });
    expect(decideNavigation({ url: 'about:blank#section' })).toEqual({ kind: 'allow' });
    expect(isOwnDocument('about:blank')).toBe(true);
    expect(isOwnDocument('about:srcdoc')).toBe(false);
  });

  it('sends web links to the in-app browser', () => {
    expect(decideNavigation({ url: 'https://example.com/a?b=1', isTopFrame: true })).toEqual({
      kind: 'browser',
      url: 'https://example.com/a?b=1',
    });
    expect(decideNavigation({ url: 'http://example.com' }).kind).toBe('browser');
  });

  it('opens mailto links in the composer', () => {
    expect(decideNavigation({ url: 'mailto:dana@example.test?subject=Hi%20there&body=Line%201' })).toEqual({
      kind: 'compose',
      params: { mode: 'new', to: 'dana@example.test', subject: 'Hi there', body: 'Line 1' },
    });
  });

  it('hands telephone numbers to the phone', () => {
    expect(decideNavigation({ url: 'tel:+1 (555) 010-0100' })).toEqual({ kind: 'phone', url: 'tel:+1 (555) 010-0100' });
    expect(decideNavigation({ url: 'tel:javascript:alert(1)' }).kind).toBe('block');
  });

  it('refuses everything else', () => {
    for (const url of [
      'javascript:alert(1)',
      'data:text/html,<script>1</script>',
      'file:///etc/passwd',
      'intent://scan/#Intent;scheme=zxing;end',
      'sms:+15550100',
      'ftp://example.com/file',
      'https:///nohost',
      'about:srcdoc',
      '',
    ]) {
      expect(decideNavigation({ url }).kind).toBe('block');
    }
  });

  it('refuses a navigation of a frame inside the page and addresses that are too long', () => {
    expect(decideNavigation({ url: 'https://example.com', isTopFrame: false }).kind).toBe('block');
    expect(decideNavigation({ url: `https://example.com/${'a'.repeat(5000)}` }).kind).toBe('block');
  });
});

describe('parseMailto', () => {
  it('reads recipients, copies, subject and body', () => {
    expect(parseMailto('mailto:a@x.test,b@x.test?cc=c@x.test&bcc=d@x.test&subject=S&body=B')).toEqual({
      mode: 'new',
      to: 'a@x.test,b@x.test',
      cc: 'c@x.test',
      bcc: 'd@x.test',
      subject: 'S',
      body: 'B',
    });
  });

  it('keeps a plus in an address and reads a plus in a value as a space', () => {
    expect(parseMailto('mailto:dana+news@x.test?subject=a+b')).toMatchObject({
      to: 'dana+news@x.test',
      subject: 'a b',
    });
  });

  it('accepts addresses in the query only', () => {
    expect(parseMailto('mailto:?to=a@x.test')).toEqual({ mode: 'new', to: 'a@x.test' });
  });

  it('survives text that is not valid percent encoding', () => {
    expect(parseMailto('mailto:a@x.test?subject=100%')).toMatchObject({ subject: '100%' });
  });

  it('is null when no one is addressed', () => {
    expect(parseMailto('mailto:')).toBeNull();
    expect(parseMailto('mailto:?subject=hello')).toBeNull();
    expect(parseMailto('https://example.com')).toBeNull();
  });
});
