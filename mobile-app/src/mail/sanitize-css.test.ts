import { cleanCss } from './sanitize-rules';

const REMOTE = 'https://tracker.example';

describe('message CSS: remote targets that are not written as a plain url()', () => {
  it('blocks url() spelled with CSS escapes', () => {
    for (const css of [
      `div{background:u\\72l(${REMOTE}/a.png)}`,
      `div{background:\\75rl(${REMOTE}/a.png)}`,
      `div{background:\\url(${REMOTE}/a.png)}`,
      `div{background:ur\\6c (${REMOTE}/a.png)}`,
      `div{background:u\\000072l("${REMOTE}/a.png")}`,
      `div{background:U\\52 L(${REMOTE}/a.png)}`,
    ]) {
      const cleaned = cleanCss(css, false);
      expect(cleaned.css.includes('tracker.example')).toBe(false);
      expect(cleaned.blocked).toBe(1);
      expect(cleaned.urls).toStrictEqual([`${REMOTE}/a.png`]);
    }
  });

  it('removes @import spelled with CSS escapes', () => {
    for (const css of [
      `@\\69mport "${REMOTE}/a.css";p{color:red}`,
      `@im\\port url(${REMOTE}/a.css);p{color:red}`,
      `@\\49 MPORT '${REMOTE}/a.css';p{color:red}`,
    ]) {
      const cleaned = cleanCss(css, true);
      expect(cleaned.css.includes('tracker.example')).toBe(false);
      expect(cleaned.css.includes('color:red')).toBe(true);
    }
  });

  it('blocks the bare strings of image-set()', () => {
    for (const css of [
      `div{background-image:image-set("${REMOTE}/a.png" 1x, '${REMOTE}/b.png' 2x)}`,
      `div{background-image:-webkit-image-set("${REMOTE}/a.png" 1x, "${REMOTE}/b.png" 2x)}`,
      `div{background-image:IMAGE-SET( "${REMOTE}/a.png" type("image/png") 1x, "${REMOTE}/b.png" 2x )}`,
      `div{background-image:image\\-set("${REMOTE}/a.png" 1x, "${REMOTE}/b.png" 2x)}`,
    ]) {
      const cleaned = cleanCss(css, false);
      expect(cleaned.css.includes('tracker.example')).toBe(false);
      expect(cleaned.blocked).toBe(2);
      expect(cleaned.urls).toStrictEqual([`${REMOTE}/a.png`, `${REMOTE}/b.png`]);
    }
    const mixed = cleanCss(
      `div{background-image:image-set(url(${REMOTE}/a.png) 1x, "//tracker.example/b.png" 2x, "data:image/png;base64,AA" 3x, "local.png" 4x)}`,
      false,
    );
    expect(mixed.css.includes('tracker.example')).toBe(false);
    expect(mixed.css.includes('local.png')).toBe(false);
    expect(mixed.css.includes('"data:image/png;base64,AA" 3x')).toBe(true);
    expect(mixed.blocked).toBe(3);
  });

  it('keeps https image-set() strings once remote content is allowed, and never plain http', () => {
    const cleaned = cleanCss(
      `div{background-image:image-set("${REMOTE}/a.png" type("image/png") 1x, "http://tracker.example/b.png" 2x)}`,
      true,
    );
    expect(cleaned.css.includes(`"${REMOTE}/a.png" type("image/png") 1x`)).toBe(true);
    expect(cleaned.css.includes('http://tracker.example')).toBe(false);
    expect(cleaned.blocked).toBe(1);
  });

  it('leaves escapes that do not spell a letter, and ordinary CSS, as they were', () => {
    const css = '.sm\\:flex{content:"\\201C";margin:0}.w-1\\/2{width:50%}.\\31 0{color:red}p::before{content:"a\\A b"}';
    expect(cleanCss(css, false).css).toBe(css);
    expect(cleanCss(css, false).blocked).toBe(0);
  });
});

describe('sanitiser CSS report', () => {
  it('lists the remote url() targets it met, kept or blocked, and not data URLs', () => {
    const css =
      '.a{background:url(https://t.list-manage.com/a.png)}.b{background:url("//x.example/b.png")}.c{background:url(data:image/png;base64,AA)}.d{background:url(local.png)}';
    expect(cleanCss(css, false).urls).toStrictEqual(['https://t.list-manage.com/a.png', '//x.example/b.png']);
    expect(cleanCss(css, true).urls).toStrictEqual(['https://t.list-manage.com/a.png', '//x.example/b.png']);
    expect(cleanCss('p{color:red}', false).urls).toStrictEqual([]);
  });
});
