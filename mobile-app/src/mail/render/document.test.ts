import { frameDocument, plainTextPart } from './document';
import { inlineLocalImages, renderBodies } from './render-body';

const light = { allowRemote: false, paper: false, dark: false, fontScale: 1 };

describe('frameDocument', () => {
  it('carries the CSP of the web frame and never a script', () => {
    const blocked = frameDocument('<p>x</p>', light);
    expect(blocked).toContain(
      `content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'"`,
    );
    expect(blocked).not.toMatch(/<script/i);
    expect(frameDocument('<p>x</p>', { ...light, allowRemote: true })).toContain('img-src data: https:;');
  });

  it('has a viewport, color scheme, system fonts and text size adjust', () => {
    const doc = frameDocument('<p>x</p>', light);
    expect(doc).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(doc).toContain('<meta name="color-scheme" content="light">');
    expect(doc).toContain('-webkit-text-size-adjust:100%');
    expect(doc).toContain('-apple-system,Roboto,sans-serif');
    expect(doc).toContain('margin:0;padding:16px');
    expect(doc).toContain('img{max-width:100%');
    expect(doc).toContain('table{max-width:100%}');
    expect(doc.startsWith('<!doctype html>')).toBe(true);
    expect(doc.endsWith('<p>x</p></body></html>')).toBe(true);
  });

  it('puts HTML mail on white paper even in dark mode, plain text on the app theme', () => {
    const paper = frameDocument('x', {
      ...light,
      paper: true,
      dark: true,
      backgroundColor: '#123456',
      textColor: '#abcdef',
    });
    expect(paper).toContain('background:#ffffff;color:#221c30');
    expect(paper).toContain('content="light"');
    const text = frameDocument('x', {
      ...light,
      dark: true,
      backgroundColor: '#123456',
      textColor: '#abcdef',
      accentColor: '#ff0000',
    });
    expect(text).toContain('background:#123456;color:#abcdef');
    expect(text).toContain('a{color:#ff0000}');
    expect(text).toContain('content="dark"');
  });

  it('scales the font size and clamps nonsense', () => {
    expect(frameDocument('x', { ...light, fontScale: 1.25 })).toContain('font:20px/1.5');
    expect(frameDocument('x', { ...light, fontScale: 100 })).toContain('font:48px/1.5');
    expect(frameDocument('x', { ...light, fontScale: Number.NaN })).toContain('font:16px/1.5');
  });

  it('does not write a color option that could close the rule', () => {
    const doc = frameDocument('x', {
      ...light,
      textColor: 'red}</style><script>alert(1)</script>',
      accentColor: 'url(x)',
    });
    expect(doc).not.toMatch(/<script/i);
    expect(doc).not.toContain('url(x)');
  });
});

describe('plain text and the whole flow', () => {
  it('escapes plain text, links bare addresses and keeps line breaks', () => {
    const part = plainTextPart('hi <b>you</b>\nsee https://example.com/a?x=1&y=2.');
    expect(part.kind).toBe('text');
    const { markup, paper } = renderBodies([part], { allowRemote: false, ownUid: 'me' });
    expect(paper).toBe(false);
    expect(markup).toContain(
      'hi &lt;b&gt;you&lt;/b&gt;<br>see <a href="https://example.com/a?x=1&amp;y=2">https://example.com/a?x=1&amp;y=2</a>.',
    );
    expect(markup).not.toContain('<b>');
  });

  it('renders, inlines and frames a hostile message without a script', () => {
    const view = 'https://mail.example.com/SOGo/so/me@example.com/Mail/0/folderINBOX/12/2/photo.png';
    const { markup, localImages } = renderBodies(
      [{ kind: 'html', html: `<script>alert(1)</script><img src="${view}"><img src="x" onerror="alert(1)">` }],
      { allowRemote: false, ownUid: 'me@example.com' },
    );
    const resolved = new Map(localImages.map((url) => [url, 'data:image/png;base64,AAAA']));
    const doc = frameDocument(inlineLocalImages(markup, resolved), { ...light, paper: true });
    expect(doc).toContain('<img src="data:image/png;base64,AAAA">');
    expect(doc).not.toMatch(/<script|onerror|alert/i);
  });
});
