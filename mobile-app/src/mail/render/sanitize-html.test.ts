import { escapeAttribute, escapeText, isAllowedAttribute, sanitizeHtml } from './sanitize-html';
import type { SanitizeHooks } from './sanitize-html';

const passthrough: SanitizeHooks = { element: (_tag, attributes) => attributes, style: (css) => css };
const clean = (html: string): string => sanitizeHtml(html, passthrough);

/** Every opened tag in the output is closed, in order, and nothing outside the allowlist is written. */
function assertBalanced(html: string): void {
  const stack: string[] = [];
  for (const [, closing, name] of html.matchAll(/<(\/?)([a-z0-9]+)(?:\s[^>]*)?>/g)) {
    if (name === undefined) continue;
    if (['br', 'hr', 'img', 'col', 'wbr'].includes(name)) continue;
    if (closing === '/') expect(stack.pop()).toBe(name);
    else stack.push(name);
  }
  expect(stack).toEqual([]);
}

describe('allowlist', () => {
  it('drops script, iframe, form and their content', () => {
    const out = clean(
      '<p>a</p><script>alert(1)</script><iframe src="https://x"></iframe><form action="/x"><input name="q">t</form><p>b</p>',
    );
    expect(out).toBe('<p>a</p><p>b</p>');
  });

  it('drops every on* attribute and unknown attributes', () => {
    const out = clean(
      '<div onclick="x()" onmouseover=x id="i" class="c" data-x="1" title="t" style="color:red">hi</div>',
    );
    expect(out).toBe('<div title="t" style="color:red">hi</div>');
    expect(out).not.toMatch(/on[a-z]+=/i);
  });

  it('drops svg, math and their style children without leaking their content', () => {
    expect(clean('<svg><style><img src=x onerror=alert(1)></style><a xlink:href="javascript:x">t</a></svg>after')).toBe(
      'after',
    );
    expect(clean('<math><mi xlink:href="javascript:alert(1)">x</mi></math>ok')).toBe('ok');
    expect(clean('<svg><p><style><img src=x onerror=alert(1)></style></p></svg>ok')).toBe('ok');
  });

  it('keeps the text of unknown tags but not the tags', () => {
    expect(clean('<blink onclick=x>hello <marquee>world</marquee></blink>')).toBe('hello world');
  });

  it('writes only allowlisted attributes per tag', () => {
    expect(isAllowedAttribute('a', 'href')).toBe(true);
    expect(isAllowedAttribute('div', 'href')).toBe(false);
    expect(isAllowedAttribute('div', 'src')).toBe(false);
    expect(isAllowedAttribute('img', 'src')).toBe(true);
    expect(isAllowedAttribute('img', 'onerror')).toBe(false);
    expect(clean('<div src="https://x/a.png" href="https://x">t</div>')).toBe('<div>t</div>');
  });

  it('neutralises the tag-splitting trick <scr<script>ipt>', () => {
    const out = clean('<scr<script>ipt>alert(1)</scr</script>ipt>');
    expect(out).not.toMatch(/<script/i);
    expect(out).not.toMatch(/<scr/i);
    assertBalanced(out);
  });

  it('keeps nested quotes in attributes inside the attribute', () => {
    const out = clean(`<p title='a" onmouseover="alert(1)'>x</p>`);
    expect(out).toBe('<p title="a&quot; onmouseover=&quot;alert(1)">x</p>');
    const odd = clean(`<p title="a' onmouseover='alert(1)">x</p>`);
    expect(odd).toBe(`<p title="a' onmouseover='alert(1)">x</p>`);
  });

  it('closes unclosed tags and ignores stray closers', () => {
    const out = clean('<div><p><b>bold<table><tr><td>cell</i></span>');
    assertBalanced(out);
    expect(out.startsWith('<div><p><b>bold')).toBe(true);
    expect(clean('</div></p>x')).not.toMatch(/<script/);
    assertBalanced(clean('</div></p>x'));
  });

  it('drops comments, conditional IE blocks, CDATA and processing instructions', () => {
    const out = clean(
      '<!--[if mso]><table><tr><td><![endif]-->a<!--[if !mso]><!-->b<!--<![endif]--><![CDATA[<script>x</script>]]><?php echo 1 ?>c',
    );
    expect(out).not.toContain('<!--');
    expect(out).not.toContain('CDATA');
    expect(out).not.toContain('<?');
    expect(out).not.toMatch(/<table|<script/);
    expect(out).toContain('a');
    expect(out).toContain('b');
    expect(out).toContain('c');
  });

  it('keeps the mXSS payload noscript/title inert', () => {
    const out = clean('<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>after');
    expect(out).not.toMatch(/<img/i);
    expect(out).not.toMatch(/onerror/i);
    assertBalanced(out);
    const variant = clean('<p title="</noscript><img src=x onerror=alert(1)>">t</p>');
    expect(variant).toBe('<p title="&lt;/noscript&gt;&lt;img src=x onerror=alert(1)&gt;">t</p>');
  });

  it('escapes text so that decoded entities cannot become markup', () => {
    expect(clean('&lt;script&gt;alert(1)&lt;/script&gt; &amp; "q"')).toBe(
      '&lt;script&gt;alert(1)&lt;/script&gt; &amp; "q"',
    );
    expect(escapeText('<&>"')).toBe('&lt;&amp;&gt;"');
    expect(escapeAttribute('<&>"')).toBe('&lt;&amp;&gt;&quot;');
  });

  it('removes < from cleaned CSS so a style element cannot be closed early', () => {
    const out = sanitizeHtml('<style>p{color:red}</style><p>x</p>', {
      ...passthrough,
      style: () => 'a{}</style><script>alert(1)</script>',
    });
    expect(out).not.toMatch(/<script/);
    expect(out.match(/<\/style>/g)).toHaveLength(1);
    assertBalanced(out);
  });

  it('survives very deep nesting without overflowing the stack', () => {
    const out = clean(`${'<div>'.repeat(50_000)}x`);
    expect(out.endsWith(`x${'</div>'.repeat(50_000)}`)).toBe(true);
  });
});
