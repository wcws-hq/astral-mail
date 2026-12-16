import { must } from './test-support';
import {
  addRecipients,
  collectIdentities,
  fingerprint,
  mailtoPrefill,
  pickIdentity,
  replyCaretOffset,
  savePayload,
  signatureApplies,
  stripHtmlWrappers,
  swapSignature,
  validateForSend,
  PRIORITIES,
  PRIORITY_NORMAL,
} from './compose-model';

describe('composer model', () => {
  const accounts = [
    {
      id: '0',
      identities: [
        { fullName: 'Demo', email: 'demo@x.com', signature: 'Best,<br>Demo', isDefault: true },
        { email: 'sales@x.com' },
        { fullName: 'No mail' },
      ],
    },
  ];
  const identities = collectIdentities(accounts);
  const demo = must(identities[0], 'demo');
  const sales = must(identities[1], 'sales');

  it('collects identities and picks one from a From value', () => {
    expect(identities.length).toBe(2);
    expect(demo.full).toBe('Demo <demo@x.com>');
    expect(sales.full).toBe('<sales@x.com>');
    expect(pickIdentity(identities, 'Someone <SALES@x.com>', '0')).toBe(sales);
    expect(pickIdentity(identities, '', '0')).toBe(demo);
    expect(pickIdentity(identities, 'zzz@q.com')).toBe(demo);
  });

  it('applies signature rules per message kind', () => {
    const defaults = { SOGoMailUseSignatureOnNew: 1, SOGoMailUseSignatureOnReply: 0, SOGoMailUseSignatureOnForward: 1 };
    expect(signatureApplies('new', defaults)).toBe(true);
    expect(signatureApplies('reply', defaults)).toBe(false);
    expect(signatureApplies('replyall', defaults)).toBe(false);
    expect(signatureApplies('forward', defaults)).toBe(true);
    expect(signatureApplies('draft', defaults)).toBe(false);
  });

  const withSignature = {
    SOGoMailUseSignatureOnNew: 1,
    SOGoMailUseSignatureOnReply: 1,
    SOGoMailUseSignatureOnForward: 1,
    SOGoMailSignaturePlacement: 'below',
    SOGoMailReplyPlacement: 'below',
  };
  const other = { ...sales, signature: 'Sales team' };

  it('replaces the previous signature in HTML', () => {
    const text = 'Hello<br /><br />--&nbsp;<br />Best,<br>Demo';
    expect(swapSignature(text, demo, other, { html: true, kind: 'new', defaults: withSignature })).toBe(
      'Hello<br /><br />--&nbsp;<br />Sales team',
    );
  });

  it('replaces the previous signature in plain text', () => {
    const plain = { ...demo, signature: 'Best,\nDemo' };
    const next = { ...sales, signature: 'Sales team' };
    expect(
      swapSignature('Hi\n\n-- \nBest,\nDemo', plain, next, { html: false, kind: 'new', defaults: withSignature }),
    ).toBe('Hi\n\n-- \nSales team');
  });

  it('appends a signature when none is present', () => {
    expect(swapSignature('Hi', undefined, other, { html: false, kind: 'new', defaults: withSignature })).toBe(
      'Hi\n-- \nSales team',
    );
    expect(
      swapSignature('Hi', undefined, other, {
        html: true,
        kind: 'new',
        defaults: { ...withSignature, SOGoMailSignaturePlacement: 'above' },
      }),
    ).toBe('Hi<br /><br />--&nbsp;<br />Sales team');
  });

  it('inserts the signature above the quote when both placements are above', () => {
    const quoted = '<br /><br />On Monday, Ann wrote:<br /><br /><blockquote type="cite">hi</blockquote>';
    const above = { ...withSignature, SOGoMailSignaturePlacement: 'above', SOGoMailReplyPlacement: 'above' };
    const result = swapSignature(quoted, undefined, other, { html: true, kind: 'reply', defaults: above });
    expect(result.indexOf('Sales team') < result.indexOf('blockquote')).toBeTruthy();
    expect(result.indexOf('Sales team') > 0).toBeTruthy();
  });

  it('leaves the text alone when signatures are disabled for this kind', () => {
    const off = { ...withSignature, SOGoMailUseSignatureOnReply: 0 };
    expect(swapSignature('Hi', undefined, other, { html: false, kind: 'reply', defaults: off })).toBe('Hi');
  });

  it('handles regex metacharacters in signatures', () => {
    const odd = { ...demo, signature: 'Cost (approx.) $5+' };
    const text = 'Hi<br /><br />--&nbsp;<br />Cost (approx.) $5+';
    expect(
      swapSignature(text, odd, { ...other, signature: '' }, { html: true, kind: 'new', defaults: withSignature }),
    ).toBe('Hi<br />');
  });

  it('strips document wrappers from HTML drafts', () => {
    expect(
      stripHtmlWrappers(
        '<html><head><title>t</title><meta charset="utf-8"></head><body class="x"><p>hi</p></body></html>',
      ),
    ).toBe('<head></head><p>hi</p>'.replace('<head></head>', '<head></head>'));
  });

  it('prefills from mailto parameters', () => {
    const params = new URLSearchParams({
      to: 'a@x.com, Bob <b@x.com>',
      cc: 'c@x.com',
      subject: 'Hi',
      body: 'one\ntwo',
    });
    const html = mailtoPrefill(params, true);
    expect(html.to).toStrictEqual(['a@x.com', 'Bob <b@x.com>']);
    expect(html.cc).toStrictEqual(['c@x.com']);
    expect(html.subject).toBe('Hi');
    expect(html.text).toBe('one<br/>two');
    expect(mailtoPrefill(params, false).text).toBe('one\ntwo');
    expect(mailtoPrefill(new URLSearchParams(), true)).toStrictEqual({
      to: [],
      cc: [],
      bcc: [],
      subject: '',
      text: '',
    });
    expect(mailtoPrefill(new URLSearchParams({ body: '<div style="position:fixed">x</div>' }), true).text).toBe(
      '&lt;div style=&quot;position:fixed&quot;&gt;x&lt;/div&gt;',
    );
  });

  it('adds recipients without duplicates and reports invalid ones', () => {
    const result = addRecipients(['Ann <ann@x.com>'], 'ANN@x.com, bob@x.com; nonsense, "Lee, C" <c@x.com>');
    expect(result.list).toStrictEqual(['Ann <ann@x.com>', 'bob@x.com', '"Lee, C" <c@x.com>']);
    expect(result.invalid).toStrictEqual(['nonsense']);
  });

  it('validates before sending', () => {
    const base = {
      from: 'a@x.com',
      to: ['b@x.com'],
      cc: [],
      bcc: [],
      subject: 's',
      text: '',
      priority: 3,
      receipt: false,
      isHTML: true,
      attachments: [],
    };
    expect(validateForSend(base)).toBe(null);
    expect(validateForSend({ ...base, to: [] })).toMatch(/recipient/);
    expect(validateForSend({ ...base, to: ['bad'] })).toMatch(/not a valid/);
    expect(validateForSend({ ...base, from: '' })).toMatch(/from/);
    expect(validateForSend({ ...base, to: [], bcc: ['c@x.com'] })).toBe(null);
  });

  it('finds where a reply below the quote starts: above the signature, else at the end', () => {
    const reply = '\n\nOn Monday, Ann wrote:\n> first\n> -- \n> her signature\n\n-- \nBest,\nDemo';
    expect(replyCaretOffset(reply)).toBe(reply.indexOf('\n-- \nBest'));
    expect(replyCaretOffset('no signature here')).toBe('no signature here'.length);
    expect(replyCaretOffset('')).toBe(0);
  });

  it('builds the save payload and a change fingerprint', () => {
    const model = {
      from: 'a@x.com',
      replyTo: '',
      to: ['b@x.com'],
      cc: [],
      bcc: [],
      subject: 's',
      text: '<p>x</p>',
      priority: 1,
      receipt: true,
      isHTML: true,
      attachments: [{ filename: 'f.txt' }],
    };
    const payload = savePayload(model);
    expect(payload.replyTo).toBe(undefined);
    expect(payload.priority).toBe(1);
    expect(payload.receipt).toBe(true);
    expect(payload.sign).toBe(false);
    expect(payload.text).toBe('<p>x</p>');
    const before = fingerprint(model);
    expect(fingerprint({ ...model })).toBe(before);
    expect(fingerprint({ ...model, subject: 'other' })).not.toBe(before);
    expect(fingerprint({ ...model, attachments: [] })).not.toBe(before);
  });
});

describe('priorities', () => {
  it('offers five levels with Normal in the middle', () => {
    expect(PRIORITIES.map((priority) => priority.label)).toStrictEqual(['Highest', 'High', 'Normal', 'Low', 'Lowest']);
    expect(PRIORITIES.find((priority) => priority.level === PRIORITY_NORMAL)?.label).toBe('Normal');
  });
});
