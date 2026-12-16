import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cleanCss } from '../../web/js/views/mail/sanitize.js';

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
      assert.equal(cleaned.css.includes('tracker.example'), false, css);
      assert.equal(cleaned.blocked, 1, css);
      assert.deepEqual(cleaned.urls, [`${REMOTE}/a.png`], css);
    }
  });

  it('removes @import spelled with CSS escapes', () => {
    for (const css of [`@\\69mport "${REMOTE}/a.css";p{color:red}`, `@im\\port url(${REMOTE}/a.css);p{color:red}`, `@\\49 MPORT '${REMOTE}/a.css';p{color:red}`]) {
      const cleaned = cleanCss(css, true);
      assert.equal(cleaned.css.includes('tracker.example'), false, css);
      assert.equal(cleaned.css.includes('color:red'), true, css);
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
      assert.equal(cleaned.css.includes('tracker.example'), false, css);
      assert.equal(cleaned.blocked, 2, css);
      assert.deepEqual(cleaned.urls, [`${REMOTE}/a.png`, `${REMOTE}/b.png`], css);
    }
    const mixed = cleanCss(`div{background-image:image-set(url(${REMOTE}/a.png) 1x, "//tracker.example/b.png" 2x, "data:image/png;base64,AA" 3x, "local.png" 4x)}`, false);
    assert.equal(mixed.css.includes('tracker.example'), false);
    assert.equal(mixed.css.includes('local.png'), false);
    assert.equal(mixed.css.includes('"data:image/png;base64,AA" 3x'), true);
    assert.equal(mixed.blocked, 3);
  });

  it('keeps https image-set() strings once remote content is allowed, and never plain http', () => {
    const cleaned = cleanCss(`div{background-image:image-set("${REMOTE}/a.png" type("image/png") 1x, "http://tracker.example/b.png" 2x)}`, true);
    assert.equal(cleaned.css.includes(`"${REMOTE}/a.png" type("image/png") 1x`), true);
    assert.equal(cleaned.css.includes('http://tracker.example'), false);
    assert.equal(cleaned.blocked, 1);
  });

  it('leaves escapes that do not spell a letter, and ordinary CSS, as they were', () => {
    const css = '.sm\\:flex{content:"\\201C";margin:0}.w-1\\/2{width:50%}.\\31 0{color:red}p::before{content:"a\\A b"}';
    assert.equal(cleanCss(css, false).css, css);
    assert.equal(cleanCss(css, false).blocked, 0);
  });
});
