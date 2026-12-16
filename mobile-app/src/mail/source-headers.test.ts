import { decodeWords, normalizeMessageId, readSourceHeaders, unescapeSource, MAX_HEADER_BYTES } from './source-headers';

const T0 = Date.UTC(2030, 0, 1, 12);

describe('reading message headers from the source', () => {
  const escaped = [
    'Return-Path: &lt;bob@example.test&gt;',
    'From: =?utf-8?B?Sm9zw6k=?= &lt;Jose@Example.test&gt;',
    'To: Alice &lt;alice@example.test&gt;,',
    '  "Doe, Jane" &lt;jane@example.test&gt;',
    'Cc: carol@example.test',
    'Subject: =?utf-8?Q?Re:_Caf=C3=A9?= =?utf-8?Q?_menu?=',
    'Message-ID: &lt;Abc.123@Mail.Example.Test&gt;',
    'In-Reply-To: &lt;sent@example.test&gt;',
    'References: &lt;root@example.test&gt;',
    ' &lt;sent@example.test&gt;',
    'Date: Tue, 01 Jan 2030 12:00:00 +0000',
    '',
    'Body &lt;b&gt;never read&lt;/b&gt; Message-ID: &lt;not-a-header@x&gt;',
  ].join('\r\n');

  it('undoes the HTML escaping SOGo applies', () => {
    expect(unescapeSource('a &lt;b&gt; &amp; &quot;c&quot; &#39;d&#39;')).toBe('a <b> & "c" \'d\'');
  });

  it('reads the ids, addresses, subject and date, and nothing from the body', () => {
    const headers = readSourceHeaders(escaped);
    expect(headers.messageId).toBe('<Abc.123@Mail.Example.Test>');
    expect(headers.inReplyTo).toBe('<sent@example.test>');
    expect(headers.references).toStrictEqual(['<root@example.test>', '<sent@example.test>']);
    expect(headers.from).toStrictEqual(['jose@example.test']);
    expect(headers.to).toStrictEqual(['alice@example.test', 'jane@example.test']);
    expect(headers.cc).toStrictEqual(['carol@example.test']);
    expect(headers.subject).toBe('Re: Café menu');
    expect(headers.date).toBe(T0);
  });

  it('copes with a source that is missing fields, or has nothing but a header block', () => {
    const headers = readSourceHeaders('Subject: Hi\n');
    expect(headers.messageId).toBe('');
    expect(headers.references).toStrictEqual([]);
    expect(headers.from).toStrictEqual([]);
    expect(headers.date).toBe(null);
    expect(readSourceHeaders('').subject).toBe('');
  });

  it('decodes encoded words and leaves what it cannot decode', () => {
    expect(decodeWords('=?utf-8?B?SGVsbG8=?= world')).toBe('Hello world');
    expect(decodeWords('=?x-unknown-charset?Q?abc?=')).toBe('=?x-unknown-charset?Q?abc?=');
    expect(decodeWords('plain')).toBe('plain');
  });

  it('normalises Message-IDs', () => {
    expect(normalizeMessageId(' <a@b> ')).toBe('<a@b>');
    expect(normalizeMessageId('a@b')).toBe('<a@b>');
    expect(normalizeMessageId('')).toBe('');
    expect(normalizeMessageId('a b')).toBe('');
  });
});

describe('limits', () => {
  it('reads at most 32 KB of header block', () => {
    expect(MAX_HEADER_BYTES).toBe(32 * 1024);
  });
});
