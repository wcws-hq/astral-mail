import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { headerValues, isOneClickUrl, parseListUnsubscribe, parseMailto, readUnsubscribe, unfoldedHeaders } from '../server/unsubscribe-header.ts';

const message = (headers: string[], body = 'Hello\r\n'): string => `From: News <news@sender.example>\r\n${headers.join('\r\n')}\r\nSubject: Weekly\r\n\r\n${body}`;

describe('List-Unsubscribe parsing (RFC 2369)', () => {
  it('reads several bracketed entries, in order, and keeps their kind', () => {
    const entries = parseListUnsubscribe('<mailto:unsub@sender.example?subject=unsubscribe>, <https://sender.example/u/abc>');
    assert.deepEqual(entries, [
      { kind: 'mailto', url: 'mailto:unsub@sender.example?subject=unsubscribe' },
      { kind: 'https', url: 'https://sender.example/u/abc' },
    ]);
  });

  it('accepts comma lists without spaces, comments and extra whitespace', () => {
    const entries = parseListUnsubscribe('(Use this) <http://a.example/x>,<mailto:u@a.example> (or this)  ,  < https://b.example/y >');
    assert.deepEqual(
      entries.map((entry) => entry.url),
      ['http://a.example/x', 'mailto:u@a.example', 'https://b.example/y'],
    );
  });

  it('joins a URL that was folded over several lines', () => {
    const lines = unfoldedHeaders('List-Unsubscribe: <https://sender.example/unsubscribe?\r\n token=abc123>\r\nSubject: x\r\n\r\nbody');
    const [value] = headerValues(lines, 'List-Unsubscribe');
    assert.equal(parseListUnsubscribe(value ?? '')[0]?.url, 'https://sender.example/unsubscribe?token=abc123');
  });

  it('drops anything that is not an absolute http, https or mailto URL', () => {
    const entries = parseListUnsubscribe('<javascript:alert(1)>, <ftp://x.example/>, </relative/path>, <>, <data:text/html,x>, <https://ok.example/>');
    assert.deepEqual(entries, [{ kind: 'https', url: 'https://ok.example/' }]);
  });

  it('survives malformed input without throwing', () => {
    for (const value of ['', '   ', '<', '>', '<<<>>>', '<https://a.example', 'https://a.example/no-brackets', '<https://a.example/\u0000x>', '<mailto:>']) {
      assert.doesNotThrow(() => parseListUnsubscribe(value));
    }
    assert.deepEqual(parseListUnsubscribe('https://a.example/no-brackets'), []);
    assert.deepEqual(parseListUnsubscribe('<https://a.example/\u0000x>'), []);
  });

  it('keeps at most eight entries and refuses very long URLs', () => {
    const many = Array.from({ length: 20 }, (_, index) => `<https://a.example/${index}>`).join(', ');
    assert.equal(parseListUnsubscribe(many).length, 8);
    assert.deepEqual(parseListUnsubscribe(`<https://a.example/${'x'.repeat(3000)}>`), []);
  });
});

describe('mailto unsubscribe addresses (RFC 6068)', () => {
  it('reads address, subject and body', () => {
    assert.deepEqual(parseMailto('mailto:unsub@sender.example?subject=Unsubscribe%20me&body=Please%20remove%20me.'), {
      to: ['unsub@sender.example'],
      cc: [],
      subject: 'Unsubscribe me',
      body: 'Please remove me.',
    });
  });

  it('reads several addresses, to and cc parameters, and ignores every other header', () => {
    const result = parseMailto('mailto:a@x.example,b@x.example?cc=c@x.example&bcc=secret@x.example&from=evil@x.example&in-reply-to=%3Cid%3E&subject=Stop');
    assert.deepEqual(result?.to, ['a@x.example', 'b@x.example']);
    assert.deepEqual(result?.cc, ['c@x.example']);
    assert.equal(result?.subject, 'Stop');
    assert.equal(JSON.stringify(result).includes('secret'), false);
    assert.equal(JSON.stringify(result).includes('evil'), false);
  });

  it('works with only a query, with an address that is percent-encoded, and with a to parameter', () => {
    assert.deepEqual(parseMailto('mailto:?to=x@y.example&subject=s')?.to, ['x@y.example']);
    assert.deepEqual(parseMailto('mailto:u%2Bunsub@y.example')?.to, ['u+unsub@y.example']);
  });

  it('strips control characters and line breaks from the subject and caps lengths', () => {
    const result = parseMailto(`mailto:u@y.example?subject=a%0D%0ABcc:%20x@y.example%00b&body=${'z'.repeat(5000)}`);
    assert.equal(result?.subject.includes('\n'), false);
    assert.equal(result?.subject.includes('\r'), false);
    assert.equal(result?.subject.includes('\u0000'), false);
    assert.ok((result?.body.length ?? 0) <= 1000);
  });

  it('returns undefined when no valid address is left', () => {
    for (const url of ['mailto:', 'mailto:not-an-address', 'mailto:?subject=x', 'mailto:a@b', 'mailto:%ZZ@y.example', 'mailto:"a b"@y.example']) {
      assert.equal(parseMailto(url), undefined, url);
    }
  });
});

describe('what a message offers (RFC 8058)', () => {
  const oneClick = ['List-Unsubscribe: <https://sender.example/u/1>, <mailto:u@sender.example>', 'List-Unsubscribe-Post: List-Unsubscribe=One-Click'];

  it('offers one-click when the Post header and an https URL are both present, and keeps the URL for the server only', () => {
    const offer = readUnsubscribe(message(oneClick));
    assert.deepEqual(offer?.options.oneClick, { host: 'sender.example' });
    assert.equal(offer?.oneClickUrl, 'https://sender.example/u/1');
    assert.equal(JSON.stringify(offer?.options.oneClick).includes('/u/1'), false, 'the one-click entry only names the host');
    assert.equal(offer?.options.mailto?.to[0], 'u@sender.example');
    assert.equal(offer?.options.web?.url, 'https://sender.example/u/1');
  });

  it('is case-insensitive about the header names and the One-Click token', () => {
    const offer = readUnsubscribe(message(['list-unsubscribe: <https://sender.example/u/1>', 'LIST-UNSUBSCRIBE-POST: list-unsubscribe=one-click']));
    assert.ok(offer?.oneClickUrl);
  });

  it('does not offer one-click without the Post header, with another Post value, or with only http or mailto', () => {
    assert.equal(readUnsubscribe(message(['List-Unsubscribe: <https://sender.example/u/1>']))?.oneClickUrl, undefined);
    assert.equal(readUnsubscribe(message(['List-Unsubscribe: <https://sender.example/u/1>', 'List-Unsubscribe-Post: something=else']))?.oneClickUrl, undefined);
    assert.equal(readUnsubscribe(message(['List-Unsubscribe: <http://sender.example/u/1>', oneClick[1] ?? '']))?.oneClickUrl, undefined);
    assert.equal(readUnsubscribe(message(['List-Unsubscribe: <mailto:u@sender.example>', oneClick[1] ?? '']))?.oneClickUrl, undefined);
  });

  it('refuses a one-click target that the server must never request', () => {
    for (const url of ['https://127.0.0.1/u', 'https://[::1]/u', 'https://user:pass@sender.example/u', 'https://sender.example:8443/u', 'https://intranet/u']) {
      assert.equal(isOneClickUrl(url), false, url);
      assert.equal(readUnsubscribe(message([`List-Unsubscribe: <${url}>`, oneClick[1] ?? '']))?.oneClickUrl, undefined, url);
    }
    assert.equal(isOneClickUrl('https://sender.example/u?x=1'), true);
    assert.equal(isOneClickUrl('https://sender.example:443/u'), true);
  });

  it('falls back to the page and the mailto when one-click is not possible', () => {
    const offer = readUnsubscribe(message(['List-Unsubscribe: <http://sender.example/u/1>, <mailto:u@sender.example>']));
    assert.equal(offer?.options.oneClick, undefined);
    assert.deepEqual(offer?.options.web, { url: 'http://sender.example/u/1', host: 'sender.example', secure: false });
    assert.ok(offer?.options.mailto);
  });

  it('has nothing to offer without the header or with nothing usable in it', () => {
    assert.equal(readUnsubscribe(message([])), undefined);
    assert.equal(readUnsubscribe(message(['List-Unsubscribe: <javascript:alert(1)>'])), undefined);
    assert.equal(readUnsubscribe(message(['List-Unsubscribe: ftp://x'])), undefined);
  });

  it('refuses a message with two List-Unsubscribe headers, and never one-clicks with two Post headers', () => {
    assert.equal(readUnsubscribe(message(['List-Unsubscribe: <https://a.example/u>', 'List-Unsubscribe: <https://b.example/u>'])), undefined);
    const doubled = readUnsubscribe(message(['List-Unsubscribe: <https://a.example/u>', oneClick[1] ?? '', oneClick[1] ?? '']));
    assert.equal(doubled?.oneClickUrl, undefined);
  });

  it('only looks at the header block, never at a header-like line in the body', () => {
    const source = message([], 'List-Unsubscribe: <https://evil.example/u>\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n');
    assert.equal(readUnsubscribe(source), undefined);
  });

  it('copes with bare LF line endings', () => {
    const offer = readUnsubscribe('From: a@b.example\nList-Unsubscribe: <https://sender.example/u/1>\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\n\nbody');
    assert.ok(offer?.oneClickUrl);
  });
});
