import { inlineLocalImages, renderBodies } from './render-body';
import type { BodyPart } from './render-body';

const html = (source: string): BodyPart[] => [{ kind: 'html', html: source }];
const OWN = { allowRemote: false, ownUid: 'me@example.com' };
const PROXY = '/api/sogo/me/Mail/0/folderINBOX/12/2/photo.png';
const VIEW_URL = 'https://mail.example.com/SOGo/so/me@example.com/Mail/0/folderINBOX/12/2/photo.png';
const DATA_PNG = 'data:image/png;base64,iVBORw0KGgo=';

describe('hostile markup', () => {
  it('removes script, iframe, form and handlers', () => {
    const { markup } = renderBodies(
      html(
        '<p onclick="x()">hi</p><script>alert(1)</script><iframe src="https://e.example"></iframe><form action="/x"><input></form><img src="x" onerror="alert(1)">',
      ),
      OWN,
    );
    expect(markup).toContain('<p>hi</p>');
    expect(markup).not.toMatch(/<script|<iframe|<form|<input|onclick|onerror|alert/i);
  });

  it('drops javascript: and data:text/html links, also with leading spaces and control characters', () => {
    const links = [
      'javascript:alert(1)',
      ' javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      'java\tscript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:x',
      '//evil.example/x',
    ];
    for (const link of links) {
      const { markup } = renderBodies(html(`<a href="${link}">t</a>`), OWN);
      expect(markup).toContain('<a>t</a>');
    }
    const { markup } = renderBodies(html('<a href=" javascript:alert(1)">t</a>'), OWN);
    expect(markup).not.toMatch(/javascript/i);
  });

  it('keeps http, https, mailto, tel and fragment links', () => {
    const { markup } = renderBodies(
      html(
        '<a href="https://a.example/x?y=1&amp;z=2">1</a><a href="http://b.example">2</a><a href="mailto:a@b.example">3</a><a href="tel:+1555">4</a><a href="#top">5</a>',
      ),
      OWN,
    );
    expect(markup).toContain('<a href="https://a.example/x?y=1&amp;z=2">1</a>');
    expect(markup).toContain('<a href="http://b.example">2</a>');
    expect(markup).toContain('<a href="mailto:a@b.example">3</a>');
    expect(markup).toContain('<a href="tel:+1555">4</a>');
    expect(markup).toContain('<a href="#top">5</a>');
    expect(markup).not.toContain('target=');
  });

  it('removes svg, math and style @import', () => {
    const { markup, blocked } = renderBodies(
      html(
        '<svg onload="x()"><style>@import url(https://e.example/a.css);</style></svg><math><mtext><style><img src=x onerror=alert(1)></style></mtext></math><style>@import url(https://e.example/b.css);p{color:red}</style><p>ok</p>',
      ),
      OWN,
    );
    expect(markup).not.toMatch(/<svg|<math|@import|e\.example|onerror|onload/i);
    expect(markup).toContain('p{color:red}');
    expect(blocked).toBe(1);
  });

  it('does not let </style> inside CSS break out of the style element', () => {
    const { markup } = renderBodies(html('<style>p{color:red}</style><script>alert(1)</script><p>x</p></style>'), OWN);
    expect(markup).not.toMatch(/<script/);
    const attack = renderBodies(html('<p style="color:red</style><script>alert(1)</script>">x</p>'), OWN).markup;
    expect(attack).not.toMatch(/<script|<\/style/);
  });

  it('handles IE conditional comments and the noscript mXSS payload', () => {
    const conditional = renderBodies(
      html('<!--[if gte mso 9]><xml><o:x/></xml><![endif]--><p>visible</p>'),
      OWN,
    ).markup;
    expect(conditional).toContain('<p>visible</p>');
    expect(conditional).not.toContain('<!--');
    const mxss = renderBodies(
      html('<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript><p>after</p>'),
      OWN,
    ).markup;
    expect(mxss).not.toMatch(/<img|onerror/i);
    expect(mxss).toContain('<p>after</p>');
    const svgStyle = renderBodies(html('<svg><style><img src=x onerror=alert(1)></style></svg><p>x</p>'), OWN).markup;
    expect(svgStyle).not.toMatch(/<img|onerror|<svg/i);
  });

  it('keeps balanced output for unclosed markup', () => {
    const { markup } = renderBodies(html('<div><table><tr><td><b>x'), OWN);
    expect(markup).toBe('<div><div><div><table><tr><td><b>x</b></td></tr></table></div></div></div>');
  });

  it('keeps data:image but not svg or xml data URLs, and drops other schemes', () => {
    const { markup } = renderBodies(
      html(
        `<img src="${DATA_PNG}"><img src="data:image/svg+xml;base64,PHN2Zz4="><img src="cid:abc"><img src="javascript:alert(1)">`,
      ),
      OWN,
    );
    expect(markup).toContain(`<img src="${DATA_PNG}">`);
    expect(markup).not.toMatch(/svg|cid:|javascript/i);
  });
});

describe('remote content', () => {
  const remote =
    '<img src="https://cdn.example/a.png" width="200" height="100"><div style="background:url(https://cdn.example/b.png)">t</div><table background="https://cdn.example/c.png"></table>';

  it('blocks remote images, CSS and background attributes', () => {
    const { markup, blocked } = renderBodies(html(remote), OWN);
    expect(markup).toContain('<img src="data:," width="200" height="100" data-blocked="1">');
    expect(markup).not.toContain('cdn.example');
    expect(markup).toContain('url(&quot;data:,&quot;)');
    expect(blocked).toBe(3);
  });

  it('restores https content when remote content is allowed, never plain http', () => {
    const { markup, blocked } = renderBodies(html(remote), { ...OWN, allowRemote: true });
    expect(markup).toContain('<img src="https://cdn.example/a.png" width="200" height="100">');
    expect(markup).toContain('https://cdn.example/b.png');
    expect(markup).toContain('background="https://cdn.example/c.png"');
    expect(blocked).toBe(0);
    const plain = renderBodies(html('<img src="http://cdn.example/a.png">'), { ...OWN, allowRemote: true });
    expect(plain.markup).toContain('<img src="data:," data-blocked="1">');
    expect(plain.blocked).toBe(1);
  });

  it('blocks protocol-relative sources until allowed', () => {
    expect(renderBodies(html('<img src="//cdn.example/a.png">'), OWN).markup).not.toContain('cdn.example');
    expect(renderBodies(html('<img src="//cdn.example/a.png">'), { ...OWN, allowRemote: true }).markup).toContain(
      '//cdn.example/a.png',
    );
  });

  it('handles SOGo unsafe-* attributes', () => {
    const blocked = renderBodies(
      html(
        '<img unsafe-src="https://cdn.example/a.png"><td unsafe-style="background:url(https://cdn.example/b.png)">x</td><img unsafe-poster="https://cdn.example/p.png">',
      ),
      OWN,
    );
    expect(blocked.markup).not.toMatch(/cdn\.example|unsafe|poster/i);
    expect(blocked.markup).toContain('<img src="data:," data-blocked="1">');
    expect(blocked.blocked).toBe(3);
    const allowed = renderBodies(html('<img unsafe-src="https://cdn.example/a.png">'), { ...OWN, allowRemote: true });
    expect(allowed.markup).toContain('<img src="https://cdn.example/a.png">');
    expect(allowed.blocked).toBe(0);
  });

  it('does not let a message plant the app-owned markers', () => {
    const { markup, localImages } = renderBodies(
      html('<img src="x" data-local-src="/api/sogo/me/Mail/0/folderINBOX/1/2/a.png" data-blocked="1">'),
      OWN,
    );
    expect(markup).not.toContain('data-local-src');
    expect(markup).not.toContain('data-blocked');
    expect(localImages).toEqual([]);
  });
});

describe('trackers', () => {
  it('counts pixels and hidden images, loaded or not', () => {
    const source =
      '<img src="https://t.example/p.gif" width="1" height="1"><div style="display:none"><img src="https://u.example/q.gif"></div><img src="https://v.example/photo.jpg" width="300">';
    const blocked = renderBodies(html(source), OWN);
    expect(blocked.trackers.pixels.map((pixel) => [pixel.host, pixel.kind, pixel.loaded])).toEqual([
      ['t.example', 'pixel', false],
      ['u.example', 'hidden', false],
    ]);
    const loaded = renderBodies(html(source), { ...OWN, allowRemote: true });
    expect(loaded.trackers.pixels.every((pixel) => pixel.loaded)).toBe(true);
  });

  it('sees a hiding ancestor up to 8 levels up, not further', () => {
    const image = '<img src="https://t.example/q.gif">';
    const nest = (levels: number): string =>
      `<div style="display:none">${'<span>'.repeat(levels)}${image}${'</span>'.repeat(levels)}</div>`;
    expect(renderBodies(html(nest(6)), OWN).trackers.pixels).toHaveLength(1);
    expect(renderBodies(html(nest(8)), OWN).trackers.pixels).toHaveLength(0);
  });

  it('counts resources from CSS, link trackers and tracking parameters', () => {
    const { trackers } = renderBodies(
      html(
        '<a href="https://shop.example/x?utm_source=a&amp;utm_medium=b">buy</a><style>p{background:url(https://t.example/c.png)}</style>',
      ),
      OWN,
    );
    expect(trackers.taggedLinks).toBe(1);
    expect(trackers.params.map((param) => param.name)).toEqual(['utm_medium', 'utm_source']);
  });

  it('cleans tracking parameters out of hrefs only when asked', () => {
    const source = '<a href="https://shop.example/x?utm_source=a&amp;id=7">https://shop.example/x?utm_source=a</a>';
    expect(renderBodies(html(source), OWN).markup).toContain('href="https://shop.example/x?utm_source=a&amp;id=7"');
    const cleaned = renderBodies(html(source), { ...OWN, cleanLinks: true }).markup;
    expect(cleaned).toContain('href="https://shop.example/x?id=7"');
    expect(cleaned).toContain('>https://shop.example/x?utm_source=a</a>');
  });
});

describe('local attachment images', () => {
  it('lists distinct proxy URLs and marks the elements, then inlines them', () => {
    const { markup, localImages, blocked } = renderBodies(
      html(
        `<img src="${VIEW_URL}" alt="photo"><img src="${VIEW_URL}"><img src="https://mail.example.com/SOGo/so/me@example.com/Mail/0/folderINBOX/12/3/b.png">`,
      ),
      OWN,
    );
    expect(localImages).toEqual([PROXY, '/api/sogo/me/Mail/0/folderINBOX/12/3/b.png']);
    expect(blocked).toBe(0);
    expect(markup).toContain(`<img alt="photo" src="data:," data-local-src="${PROXY}">`);
    const inlined = inlineLocalImages(markup, new Map([[PROXY, DATA_PNG]]));
    expect(inlined).toContain(`<img alt="photo" src="${DATA_PNG}">`);
    expect(inlined).toContain(`<img src="${DATA_PNG}">`);
    expect(inlined).toContain('<img alt="Image could not be loaded">');
    expect(inlined).not.toMatch(/data-local-src|\/api\/sogo/);
  });

  it("rejects proxy URLs that are not message parts and other users' parts keep their owner", () => {
    const { localImages, markup } = renderBodies(
      html(
        '<img src="https://mail.example.com/SOGo/so/me@example.com/Contacts/personal/x.vcf"><img src="https://mail.example.com/SOGo/so/other@example.com/Mail/0/folderINBOX/1/2/a.png">',
      ),
      OWN,
    );
    expect(localImages).toEqual(['/api/sogo/other@example.com/Mail/0/folderINBOX/1/2/a.png']);
    expect(markup).toContain('<img><img src="data:,"');
  });

  it('caps the list at 40 images', () => {
    const images = Array.from(
      { length: 45 },
      (_, index) =>
        `<img src="https://mail.example.com/SOGo/so/me@example.com/Mail/0/folderINBOX/1/${index + 1}/a.png">`,
    ).join('');
    expect(renderBodies(html(images), OWN).localImages).toHaveLength(40);
  });

  it('refuses a resolved value that is not an image data URL', () => {
    const { markup } = renderBodies(html(`<img src="${VIEW_URL}">`), OWN);
    for (const bad of [
      'javascript:alert(1)',
      'data:image/svg+xml;base64,PHN2Zz4=',
      'https://e.example/a.png',
      'data:text/html,x',
    ]) {
      const out = inlineLocalImages(markup, new Map([[PROXY, bad]]));
      expect(out).toBe('<div><div><img alt="Image could not be loaded"></div></div>');
    }
  });

  it('inlining twice is stable and keeps attribute escaping', () => {
    const { markup } = renderBodies(html(`<img src="${VIEW_URL}" alt='a"b'>`), OWN);
    const once = inlineLocalImages(markup, new Map([[PROXY, DATA_PNG]]));
    expect(once).toContain('alt="a&quot;b"');
    expect(inlineLocalImages(once, new Map())).toBe(once);
  });
});

describe('parts', () => {
  it('wraps each part and reports paper for HTML mail only', () => {
    const text = renderBodies([{ kind: 'text', html: 'a<br>b' }], OWN);
    expect(text.paper).toBe(false);
    expect(text.markup).toBe('<div><div>a<br>b</div></div>');
    const both = renderBodies(
      [
        { kind: 'text', html: 'a' },
        { kind: 'html', html: '<p>b</p>' },
      ],
      OWN,
    );
    expect(both.paper).toBe(true);
    expect(both.markup).toBe('<div><div>a</div><div><p>b</p></div></div>');
  });

  it('keeps tracker state separate between renders', () => {
    renderBodies(html('<img src="https://t.example/p.gif" width="1" height="1">'), OWN);
    expect(renderBodies(html('<p>clean</p>'), OWN).trackers.pixels).toEqual([]);
  });
});
