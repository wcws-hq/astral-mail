import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { heldImagesMarkup, restoredImagesMarkup } from '../../web/js/views/mail/editor-images.js';

const PLACEHOLDER = /^data:image\/gif;base64,/;

/** An <img> that records which document it belonged to each time its source was set to something a browser would fetch. */
class FakeImage {
  constructor(owner, attributes) {
    this.owner = owner;
    this.attributes = new Map(Object.entries(attributes));
  }
  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === 'src' && !String(value).startsWith('data:')) this.owner.fetches.push(String(value));
  }
  removeAttribute(name) {
    this.attributes.delete(name);
  }
}

class FakeNode {
  constructor(owner, images = []) {
    this.ownerDocument = owner;
    this.images = images;
  }
  appendChild(fragment) {
    // adoption: the images now belong to this node's document, and a page's document fetches what they point at
    for (const image of fragment.images) {
      image.owner = this.ownerDocument;
      const source = image.getAttribute('src');
      if (source !== null && !source.startsWith('data:')) this.ownerDocument.fetches.push(source);
    }
    this.images = fragment.images;
  }
  querySelectorAll(selector) {
    return selector === 'img' ? this.images : this.images.filter((image) => image.getAttribute('data-orig-src') !== null);
  }
  cloneNode() {
    throw new Error('the editor was cloned in the page');
  }
  get innerHTML() {
    return this.images.map((image) => `<img ${[...image.attributes].map(([name, value]) => `${name}="${value}"`).join(' ')}>`).join('');
  }
}

/** A document that loads nothing: whatever its images point at is never fetched. */
function inertDocument() {
  const inert = {
    fetches: { push() {} },
    created: [],
    createElement(tag) {
      inert.created.push(tag);
      return new FakeNode(inert);
    },
    importNode(node) {
      return new FakeNode(inert, node.images.map((image) => new FakeImage(inert, Object.fromEntries(image.attributes))));
    },
  };
  return inert;
}

/** Runs `task` with a page document that fails the test when it is used at all. */
function withoutThePage(task) {
  const saved = globalThis.document;
  globalThis.document = new Proxy({}, {
    get(_target, name) {
      throw new Error(`the page's document was used (${String(name)})`);
    },
  });
  try {
    return task();
  } finally {
    globalThis.document = saved;
  }
}

describe('remote images in the composer', () => {
  it('swaps remote sources for a placeholder inside the sanitiser\'s own document', () => {
    const inert = inertDocument();
    const sources = ['https://tracker.example/open.gif', 'http://tracker.example/plain.gif', '//tracker.example/relative.gif', 'data:image/png;base64,AA', 'cid:logo', '/api/auth/session', 'javascript:alert(1)'];
    const fragment = new FakeNode(inert, sources.map((src) => new FakeImage(inert, { src, alt: 'x' })));
    const markup = withoutThePage(() => heldImagesMarkup(fragment));
    assert.deepEqual(inert.created, ['div']);
    const held = fragment.images.map((image) => [image.getAttribute('src'), image.getAttribute('data-orig-src')]);
    for (const index of [0, 1, 2]) {
      assert.match(held[index][0], PLACEHOLDER);
      assert.equal(held[index][1], sources[index]);
    }
    assert.deepEqual(held[3], ['data:image/png;base64,AA', null]);
    for (const index of [4, 5, 6]) assert.deepEqual(held[index], [null, null]);
    // every src that is left is an inline image; the remote addresses only survive in data-orig-src
    assert.equal(/\ssrc="(?!data:image\/)/.test(markup), false);
    assert.equal(markup.includes('javascript:'), false);
  });

  it('puts the sources back in a copy made in an inert document, never in the page', () => {
    const page = { fetches: [] };
    const editor = new FakeNode(page, [
      new FakeImage(page, { src: 'data:image/gif;base64,R0lGOD', 'data-orig-src': 'https://tracker.example/open.gif' }),
      new FakeImage(page, { src: 'data:image/png;base64,AA' }),
    ]);
    const inert = inertDocument();
    const markup = withoutThePage(() => restoredImagesMarkup(editor, inert));
    assert.equal(markup, '<img src="https://tracker.example/open.gif"><img src="data:image/png;base64,AA">');
    assert.deepEqual(page.fetches, []);
    assert.equal(editor.images[0].getAttribute('src'), 'data:image/gif;base64,R0lGOD');
    assert.equal(editor.images[0].getAttribute('data-orig-src'), 'https://tracker.example/open.gif');
  });

  it('would be caught fetching if the content were adopted by the page first', () => {
    // What the composer did before: a holder made by the page adopted the sanitised content, and only then were the sources swapped.
    const page = { fetches: [] };
    const fragment = new FakeNode(inertDocument(), [new FakeImage(null, { src: 'https://tracker.example/open.gif' })]);
    new FakeNode(page).appendChild(fragment);
    assert.deepEqual(page.fetches, ['https://tracker.example/open.gif']);
  });
});
