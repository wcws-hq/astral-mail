import { replyCaretOffset } from '../compose-model';
import { htmlToText } from './html-text';

describe('htmlToText', () => {
  it('turns a SOGo reply into text with a quoted block and a signature separator', () => {
    const html =
      '<br /><br />On Mon, Ana wrote:<br /><blockquote type="cite"><p>Hi &amp; bye</p></blockquote>--&nbsp;<br />Sig';
    const text = htmlToText(html);
    expect(text).toBe('\n\nOn Mon, Ana wrote:\n> Hi & bye\n\n-- \nSig');
    expect(replyCaretOffset(text)).toBe(text.indexOf('\n-- \n'));
  });

  it('prefixes every level of a nested quote', () => {
    expect(htmlToText('<blockquote>one<blockquote>two</blockquote></blockquote>')).toBe('> one\n> > two\n');
  });

  it('keeps lists and paragraph breaks', () => {
    expect(htmlToText('<ul><li>One</li><li>Two</li></ul>')).toBe('- One\n- Two\n\n');
    expect(htmlToText('<p>A</p><p>B</p>')).toBe('A\n\nB\n\n');
  });

  it('drops scripts, styles, comments and unknown tags, and decodes entities', () => {
    const html =
      '<html><head><style>p{color:red}</style></head><body><script>alert(1)</script><!-- note --><span style="x">a</span><b>b</b> &#65;&#x42; &lt;ok&gt; &nbsp;&unknown;</body></html>';
    expect(htmlToText(html)).toBe('ab AB <ok>  &unknown;');
  });

  it('never executes or keeps markup from the draft', () => {
    expect(htmlToText('<img src="x" onerror="alert(1)">text<a href="javascript:alert(1)">link</a>')).toBe('textlink');
  });

  it('ignores a prototype name used as an entity', () => {
    expect(htmlToText('&constructor;')).toBe('&constructor;');
  });
});
