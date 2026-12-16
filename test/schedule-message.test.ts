import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildMessage, composedMessage, htmlToText, MessageError, parseMailbox, safeContentType, safeFilename, type ComposedMessage } from '../server/schedule-message.ts';

const SEND_AT = Date.UTC(2030, 0, 3, 8, 0, 0);

function composed(overrides: Partial<ComposedMessage> = {}): ComposedMessage {
  return {
    from: 'Alice <alice@example.test>',
    to: ['Bob <bob@example.test>'],
    cc: [],
    bcc: [],
    subject: 'Quarterly numbers',
    priority: 3,
    receipt: false,
    isHTML: true,
    text: '<p>Hello <b>Bob</b></p>',
    ...overrides,
  };
}

async function build(overrides: Partial<ComposedMessage> = {}, extra: { attachments?: { filename: string; contentType: string; content: Buffer }[]; copyTo?: string } = {}) {
  return buildMessage({ message: composed(overrides), sendAt: SEND_AT, attachments: extra.attachments ?? [], ...(extra.copyTo ? { copyTo: extra.copyTo } : {}) });
}

async function rejection(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    assert.ok(error instanceof MessageError, `unexpected error ${String(error)}`);
    return error.problem;
  }
}

describe('parseMailbox', () => {
  it('reads the usual forms', () => {
    assert.deepEqual(parseMailbox('bob@example.test'), { name: '', address: 'bob@example.test' });
    assert.deepEqual(parseMailbox('<bob@example.test>'), { name: '', address: 'bob@example.test' });
    assert.deepEqual(parseMailbox('Bob Builder <bob@example.test>'), { name: 'Bob Builder', address: 'bob@example.test' });
    assert.deepEqual(parseMailbox('"Builder, Bob" <bob@example.test>'), { name: 'Builder, Bob', address: 'bob@example.test' });
    assert.deepEqual(parseMailbox('"Say \\"hi\\"" <bob@example.test>'), { name: 'Say "hi"', address: 'bob@example.test' });
    assert.deepEqual(parseMailbox('  bob+tag@Example.TEST  '), { name: '', address: 'bob+tag@example.test' });
    assert.deepEqual(parseMailbox('Zoë Müller <zoe@bücher.example>'), { name: 'Zoë Müller', address: 'zoe@xn--bcher-kva.example' });
  });

  it('rejects anything that is not one plain address', () => {
    const bad = [
      '',
      '   ',
      'bob',
      'bob@',
      '@example.test',
      'bob@localhost',
      'bob@example',
      'bob@-example.test',
      'bob@example..test',
      'bob@exa mple.test',
      'bob smith@example.test',
      'bob@example.test, eve@example.test',
      'bob@example.test;eve@example.test',
      '<bob@example.test> <eve@example.test>',
      'Bob <bob@example.test',
      'Bob bob@example.test>',
      '"Bob <bob@example.test>',
      'Bob <<bob@example.test>>',
      'a..b@example.test',
      '.a@example.test',
      'a.@example.test',
      'bob@[127.0.0.1]',
      `${'a'.repeat(65)}@example.test`,
      `bob@${'a'.repeat(64)}.test`,
      `${'x'.repeat(600)}@example.test`,
      'bob(comment)@example.test',
      'bob@example.test\r\nBcc: eve@example.test',
      'bob@example.test\nBcc: eve@example.test',
      'Bob\r\n <bob@example.test>',
      'bob@exam\u0000ple.test',
      'Bob\u007f <bob@example.test>',
    ];
    for (const value of bad) assert.equal(parseMailbox(value), undefined, JSON.stringify(value));
  });
});

describe('header injection', () => {
  const attacks = ['\r\nBcc: eve@example.test', '\nBcc: eve@example.test', '\rBcc: eve@example.test', '\u0000', '\u0085x', 'x\u000bx'];

  it('rejects a line break or control character in the subject', async () => {
    // eslint-disable-next-line no-control-regex -- selects the control characters to try
    for (const attack of attacks.filter((value) => /[\u0000-\u001f\u007f]/.test(value))) {
      assert.equal(await rejection(build({ subject: `Hello${attack}` })), 'invalid_subject', JSON.stringify(attack));
    }
  });

  it('rejects a line break in any address field and never lets it reach the output', async () => {
    for (const attack of ['\r\nBcc: eve@example.test', '\nBcc: eve@example.test']) {
      assert.equal(await rejection(build({ from: `Alice${attack} <alice@example.test>` })), 'invalid_from');
      assert.equal(await rejection(build({ from: `alice@example.test${attack}` })), 'invalid_from');
      assert.equal(await rejection(build({ replyTo: `eve@example.test${attack}` })), 'invalid_reply_to');
      for (const field of ['to', 'cc', 'bcc'] as const) {
        assert.equal(await rejection(build({ [field]: [`bob@example.test${attack}`] })), 'invalid_recipient', field);
        assert.equal(await rejection(build({ [field]: [`Bob${attack} <bob@example.test>`] })), 'invalid_recipient', field);
      }
    }
  });

  it('rejects an attachment name with a line break or a path', async () => {
    const file = (filename: string) => ({ filename, contentType: 'text/plain', content: Buffer.from('x') });
    assert.equal(await rejection(build({}, { attachments: [file('a.txt\r\nBcc: eve@example.test')] })), 'invalid_attachment');
    assert.equal(await rejection(build({}, { attachments: [file('a\u0000.txt')] })), 'invalid_attachment');
    assert.equal(await rejection(build({}, { attachments: [file('../../etc/passwd')] })), 'invalid_attachment');
    assert.equal(safeFilename('../../etc/passwd'), '..-..-etc-passwd');
    assert.equal(safeFilename('bad\r\nname'), undefined);
    assert.equal(safeFilename(''), undefined);
    assert.equal(safeFilename('x'.repeat(300)), undefined);
  });

  it('makes a content type safe', () => {
    assert.equal(safeContentType('Image/PNG'), 'image/png');
    for (const bad of ['text/plain\r\nBcc: x', 'text', 'text/plain; boundary=x', '', '/', 'a/b/c', 'te xt/plain']) {
      assert.equal(safeContentType(bad), 'application/octet-stream', JSON.stringify(bad));
    }
  });

  it('puts exactly the headers the builder chose in the output, none from a hostile body', async () => {
    const built = await build({ text: '<p>Body</p>\r\nBcc: eve@example.test\r\n' });
    const [head = ''] = built.raw.toString().split('\r\n\r\n');
    assert.doesNotMatch(head, /eve@example/);
    assert.doesNotMatch(head, /^Bcc:/im);
  });
});

describe('buildMessage', () => {
  it('builds a multipart message with plain and HTML parts and the right headers', async () => {
    const built = await build();
    const text = built.raw.toString();
    assert.match(text, /^From: Alice <alice@example\.test>/m);
    assert.match(text, /^To: Bob <bob@example\.test>/m);
    assert.match(text, /^Subject: Quarterly numbers/m);
    assert.match(text, /^Date: Thu, 03 Jan 2030 08:00:00 \+0000/m, 'the Date is the send time');
    assert.match(text, /^Message-ID: <[^>]+@example\.test>/m);
    assert.match(text, /^MIME-Version: 1\.0/m);
    assert.match(text, /multipart\/alternative/);
    assert.match(text, /Content-Type: text\/plain/);
    assert.match(text, /Content-Type: text\/html/);
    assert.match(text, /Hello Bob/);
    assert.match(text, /<p>Hello <b>Bob<\/b><\/p>/);
    assert.equal(built.from, 'alice@example.test');
    assert.deepEqual(built.recipients, ['bob@example.test']);
    assert.deepEqual(built.summary, { to: ['Bob <bob@example.test>'], subject: 'Quarterly numbers' });
  });

  it('sends plain text as plain text only', async () => {
    const text = (await build({ isHTML: false, text: 'Just text & <tags>' })).raw.toString();
    assert.doesNotMatch(text, /text\/html/);
    assert.match(text, /Just text & <tags>/);
  });

  it('keeps Bcc out of every header but delivers to it', async () => {
    const built = await build({ cc: ['Cara <cara@example.test>'], bcc: ['Hidden <hidden@example.test>'] });
    const head = built.raw.toString().split('\r\n\r\n')[0] ?? '';
    assert.match(head, /^Cc: Cara <cara@example\.test>/m);
    assert.doesNotMatch(built.raw.toString(), /hidden@example\.test/);
    assert.doesNotMatch(built.raw.toString(), /^Bcc:/im);
    assert.deepEqual(built.recipients, ['bob@example.test', 'cara@example.test', 'hidden@example.test']);
  });

  it('adds the optional copy to self to the envelope only, once', async () => {
    const built = await build({}, { copyTo: 'alice@example.test' });
    assert.deepEqual(built.recipients, ['bob@example.test', 'alice@example.test']);
    assert.doesNotMatch(built.raw.toString(), /^Bcc:/im);
    assert.deepEqual((await build({ to: ['Alice <ALICE@example.test>'] }, { copyTo: 'alice@example.test' })).recipients, ['ALICE@example.test']);
    assert.deepEqual(built.summary.to, ['Bob <bob@example.test>'], 'the copy is not listed as a recipient');
  });

  it('removes duplicate recipients case-insensitively', async () => {
    const built = await build({ to: ['bob@example.test', 'BOB@example.test'], cc: ['Bob <bob@example.test>'] });
    assert.deepEqual(built.recipients, ['bob@example.test']);
  });

  it('encodes non-ASCII names and subjects', async () => {
    const built = await build({ from: 'Zoë <alice@example.test>', subject: 'Grüße aus Köln ✓', text: '<p>Grüße</p>' });
    const head = built.raw.toString().split('\r\n\r\n')[0] ?? '';
    assert.match(head, /^From: =\?UTF-8\?/m);
    assert.match(head, /^Subject: =\?UTF-8\?/m);
    // eslint-disable-next-line no-control-regex -- checks that only ASCII is left in the header block
    assert.doesNotMatch(head, /[^\x00-\x7f]/);
  });

  it('sets reply-to, priority and the read receipt request', async () => {
    const text = (await build({ replyTo: 'Team <team@example.test>', priority: 1, receipt: true })).raw.toString();
    assert.match(text, /^Reply-To: Team <team@example\.test>/m);
    assert.match(text, /^X-Priority: 1/m);
    assert.match(text, /^Disposition-Notification-To: <alice@example\.test>/m);
    assert.match((await build({ priority: 5 })).raw.toString(), /^X-Priority: 5/m);
    assert.doesNotMatch((await build({ priority: 3 })).raw.toString(), /^X-Priority:/m);
    assert.doesNotMatch((await build()).raw.toString(), /Disposition-Notification-To/);
  });

  it('attaches files and turns inline data: images into attachments the receiver can show', async () => {
    const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    const built = await build(
      { text: `<p>Look <img src="data:image/png;base64,${pixel}"></p>` },
      { attachments: [{ filename: 'Report 2030.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF-1.4 fake') }] },
    );
    const text = built.raw.toString();
    assert.match(text, /multipart\/mixed/);
    assert.match(text, /Content-Type: application\/pdf; name="Report 2030\.pdf"/);
    assert.match(text, /Content-Disposition: attachment; filename="Report 2030\.pdf"/);
    assert.match(text, /Content-ID: <[^>]+>/);
    assert.match(text, /src="cid:/);
    assert.doesNotMatch(text, /src="data:/);
  });

  it('refuses a message with no recipient, too many recipients or a bad address', async () => {
    assert.equal(await rejection(build({ to: [], cc: [], bcc: [] })), 'no_recipient');
    assert.equal(await rejection(build({ to: Array.from({ length: 201 }, (_, index) => `u${index}@example.test`) })), 'too_many_recipients');
    assert.equal(await rejection(build({ to: ['not an address'] })), 'invalid_recipient');
    assert.equal(await rejection(build({ from: 'nobody' })), 'invalid_from');
  });

  it('handles an empty subject and a large body', async () => {
    const noSubject = (await build({ subject: '' })).raw.toString();
    assert.doesNotMatch(noSubject, /^Subject:/m);
    assert.match(noSubject, /^To: Bob/m);
    const big = await build({ text: `<p>${'x'.repeat(2_000_000)}</p>` });
    assert.ok(big.raw.length > 2_000_000);
  });
});

describe('composedMessage', () => {
  it('accepts exactly the composer fields', () => {
    assert.ok(composedMessage.safeParse(composed()).success);
    assert.ok(composedMessage.safeParse({ ...composed(), replyTo: 'x@example.test' }).success);
    assert.equal(composedMessage.safeParse({ ...composed(), bogus: 1 }).success, false);
    assert.equal(composedMessage.safeParse({ ...composed(), priority: 9 }).success, false);
    assert.equal(composedMessage.safeParse({ ...composed(), to: 'bob@example.test' }).success, false);
    assert.equal(composedMessage.safeParse({ ...composed(), subject: 'x'.repeat(999) }).success, false);
  });
});

describe('htmlToText', () => {
  it('keeps the readable text and structure', () => {
    assert.equal(htmlToText('<p>Hello&nbsp;<b>Bob</b></p><p>Next &amp; last &lt;3 &#65;&#x42;</p>'), 'Hello Bob\nNext & last <3 AB');
    assert.equal(htmlToText('a<br>b<br/>c'), 'a\nb\nc');
    assert.equal(htmlToText('<style>p{color:red}</style><script>alert(1)</script>text'), 'text');
    assert.equal(htmlToText('<ul><li>one</li><li>two</li></ul>'), 'one\ntwo');
    assert.equal(htmlToText('&bogus; &#0; &#99999999;'), '&bogus; &#0; &#99999999;');
  });
});

describe('htmlToText on hostile input', () => {
  const MEGABYTES = 5 * 1024 * 1024;
  const fast = (label: string, html: string): void => {
    const started = performance.now();
    htmlToText(html);
    const took = performance.now() - started;
    // The quadratic version this guards against took minutes, so a generous limit still catches it on a busy machine.
    assert.ok(took < 5000, `${label} took ${Math.round(took)} ms`);
  };

  it('converts 5 MB of angle brackets or spaces in well under a second', () => {
    fast('open brackets', '<'.repeat(MEGABYTES));
    fast('spaces', ' '.repeat(MEGABYTES));
    fast('spaces and tabs before nothing', '\t '.repeat(MEGABYTES / 2));
    fast('unclosed style blocks', '<style'.repeat(MEGABYTES / 6));
    fast('unclosed br tags', '<br '.repeat(MEGABYTES / 4));
    fast('line ends after spaces', ` ${'\n'.repeat(1)}`.repeat(MEGABYTES / 2));
    fast('brackets with text', '<a '.repeat(MEGABYTES / 3));
    fast('entities', '&amp'.repeat(MEGABYTES / 4));
  });

  it('still gives the same text for the shapes of input that matter', () => {
    assert.equal(htmlToText('a < b and c'), 'a < b and c');
    assert.equal(htmlToText('<style>x</style>keep<style>never closed'), 'keepnever closed');
    assert.equal(htmlToText('line   \nnext\t\n\n\n\nend'), 'line\nnext\n\nend');
    assert.equal(htmlToText('<p>one</p><p>two</p>'), 'one\ntwo');
    assert.equal(htmlToText('x<br   />y</DIV>z'), 'x\ny\nz');
  });

  it('refuses a body longer than the request limit', () => {
    assert.equal(composedMessage.safeParse({ ...composed(), text: 'x'.repeat(11 * 1024 * 1024) }).success, false);
    assert.equal(composedMessage.safeParse({ ...composed(), text: 'x'.repeat(1024) }).success, true);
  });
});
