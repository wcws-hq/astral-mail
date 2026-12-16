import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SIGNATURE_OPTIONS, tameSignatureStyle } from '../../web/js/views/settings/signature-rules.js';

/** An element with a style attribute and just enough of the style object: `position` as a browser would read it from the text. */
function styled(text) {
  const node = {
    attributes: new Map(text === null ? [] : [['style', text]]),
    writes: 0,
    getAttribute: (name) => node.attributes.get(name) ?? null,
    setAttribute(name, value) {
      node.writes += 1;
      node.attributes.set(name, value);
    },
    style: {
      get position() {
        return /(?:^|;)\s*position\s*:\s*([a-z-]+)/i.exec(node.attributes.get('style') ?? '')?.[1] ?? '';
      },
      removeProperty(name) {
        node.attributes.set('style', (node.attributes.get('style') ?? '').split(';').filter((declaration) => declaration.split(':')[0].trim().toLowerCase() !== name).join(';'));
      },
    },
  };
  return node;
}

describe('signature rules', () => {
  it('keeps form controls, embedded content and page-level tags out of a signature', () => {
    for (const tag of ['script', 'style', 'form', 'input', 'button', 'textarea', 'select', 'iframe', 'object', 'embed', 'link', 'meta', 'base', 'svg', 'math', 'video', 'audio']) {
      assert.equal(SIGNATURE_OPTIONS.FORBID_TAGS.includes(tag), true, tag);
    }
    assert.equal(SIGNATURE_OPTIONS.ALLOW_DATA_ATTR, false);
    assert.deepEqual(SIGNATURE_OPTIONS.ADD_ATTR, ['target', 'color', 'size', 'face']);
  });

  it('drops a position that would lay the signature over the app', () => {
    for (const position of ['fixed', 'absolute', 'sticky', 'FIXED']) {
      const node = styled(`color:red;position:${position};inset:0;z-index:99999`);
      tameSignatureStyle(node);
      assert.equal(node.getAttribute('style'), 'color:red;inset:0;z-index:99999', position);
    }
    const relative = styled('position:relative;top:2px');
    tameSignatureStyle(relative);
    assert.equal(relative.getAttribute('style'), 'position:relative;top:2px');
  });

  it('removes what a style could load from another server, however it is spelled', () => {
    for (const css of [
      'background:url(https://tracker.example/bg.png)',
      'background:u\\72l(https://tracker.example/bg.png)',
      'background-image:image-set("https://tracker.example/bg.png" 1x)',
      'list-style-image:url("//tracker.example/li.png")',
    ]) {
      const node = styled(css);
      tameSignatureStyle(node);
      assert.equal(node.getAttribute('style').includes('tracker.example'), false, css);
    }
    const inline = styled('background:url(data:image/png;base64,AA)');
    tameSignatureStyle(inline);
    assert.equal(inline.getAttribute('style'), 'background:url(data:image/png;base64,AA)');
  });

  it('leaves ordinary styles and elements without a style alone', () => {
    const plain = styled('color:#aa3355;font-family:Georgia, serif;font-size:13px');
    tameSignatureStyle(plain);
    assert.equal(plain.getAttribute('style'), 'color:#aa3355;font-family:Georgia, serif;font-size:13px');
    assert.equal(plain.writes, 0);
    const bare = styled(null);
    tameSignatureStyle(bare);
    assert.equal(bare.getAttribute('style'), null);
    // an element whose kind has no style object (not an HTML element) still has its text cleaned
    const foreign = { getAttribute: () => 'position:fixed;background:url(https://tracker.example/x.png)', setAttribute: (_name, value) => { foreign.value = value; } };
    tameSignatureStyle(foreign);
    assert.equal(foreign.value.includes('tracker.example'), false);
  });
});
