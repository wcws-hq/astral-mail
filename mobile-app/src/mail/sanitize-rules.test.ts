import {
  blockedSource,
  classifyUrlValue,
  cleanCss,
  frameCsp,
  heldAttributeTarget,
  holdUnsafeAttributes,
  isRemoteUrl,
  plainTextToHtml,
  remoteAllowedByPreference,
  HELD_ATTRIBUTES,
} from './sanitize-rules';

describe('body safety rules', () => {
  it('recognises remote URLs', () => {
    expect(isRemoteUrl('https://x.test/a.png')).toBe(true);
    expect(isRemoteUrl('//x.test/a.png')).toBe(true);
    expect(isRemoteUrl('HTTP://x.test/a.png')).toBe(true);
    expect(isRemoteUrl('data:image/png;base64,AAA')).toBe(false);
    expect(isRemoteUrl('/api/sogo/me/Mail/0/x')).toBe(false);
  });

  it('blocks remote content unless allowed, and never restores plain http', () => {
    expect(classifyUrlValue('src', 'https://x.test/a.png', false)).toBe('block');
    expect(classifyUrlValue('background', 'https://x.test/a.png', false)).toBe('drop');
    expect(classifyUrlValue('src', 'https://x.test/a.png', true)).toBe('keep');
    expect(classifyUrlValue('src', 'http://x.test/a.png', true)).toBe('block');
    expect(classifyUrlValue('src', 'data:image/png;base64,AAA', false)).toBe('keep');
    expect(blockedSource()).toBe('data:,');
  });

  it('holds SOGo unsafe-* attributes under a name the sanitiser keeps', () => {
    expect(
      holdUnsafeAttributes('<img unsafe-src="https://x.test/a.png" alt="a"><div unsafe-style="background:url(x)">'),
    ).toBe('<img data-held-src="https://x.test/a.png" alt="a"><div data-held-style="background:url(x)">');
    expect(holdUnsafeAttributes('<p unsafe-onclick="x">unsafe-src=</p>')).toBe('<p unsafe-onclick="x">unsafe-src=</p>');
    expect(heldAttributeTarget('data-held-src')).toBe('src');
    expect(heldAttributeTarget('DATA-HELD-STYLE')).toBe('style');
    expect(heldAttributeTarget('data-held-onclick')).toBe(null);
    expect(heldAttributeTarget('src')).toBe(null);
  });

  it('cleans CSS', () => {
    const css =
      '@import url(https://x.test/a.css); .a{background:url("https://x.test/p.png")} .b{background:url(data:image/png;base64,AA)} .c{background:url(/local.png)}';
    const blocked = cleanCss(css, false);
    expect(blocked.blocked).toBe(3);
    expect(blocked.css.includes('x.test')).toBe(false);
    expect(blocked.css.includes('local.png')).toBe(false);
    expect(blocked.css.includes('url(data:image/png;base64,AA)')).toBe(true);
    const allowed = cleanCss('.a{background:url(https://x.test/p.png)} .b{background:url(http://x.test/p.png)}', true);
    expect(allowed.blocked).toBe(1);
    expect(allowed.css.includes('url(https://x.test/p.png)')).toBe(true);
    expect(allowed.css.includes('http://x.test')).toBe(false);
    expect(cleanCss('@import "a.css"; p{}', true).css.includes('@import')).toBe(false);
  });

  it('builds a locked-down frame policy', () => {
    expect(frameCsp(false)).toMatch(/img-src data:;/);
    expect(frameCsp(true)).toMatch(/img-src data: https:;/);
    expect(frameCsp(false)).toMatch(/default-src 'none'/);
    expect(remoteAllowedByPreference({ SOGoMailDisplayRemoteInlineImages: 'always' })).toBe(true);
    expect(remoteAllowedByPreference({ SOGoMailDisplayRemoteInlineImages: 'never' })).toBe(false);
    expect(remoteAllowedByPreference(undefined)).toBe(false);
  });

  it('escapes and links plain text', () => {
    expect(plainTextToHtml('a <b> & "c"\nhttps://x.test/p?a=1&b=2.')).toBe(
      'a &lt;b&gt; &amp; &quot;c&quot;<br><a href="https://x.test/p?a=1&amp;b=2">https://x.test/p?a=1&amp;b=2</a>.',
    );
  });
});

describe('held attributes', () => {
  it('lists every attribute SOGo renames, plus the style', () => {
    expect(HELD_ATTRIBUTES).toStrictEqual([
      'data-held-src',
      'data-held-background',
      'data-held-poster',
      'data-held-data',
      'data-held-classid',
      'data-held-style',
    ]);
  });
});
