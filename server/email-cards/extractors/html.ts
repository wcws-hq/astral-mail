/**
 * Reads a message's HTML once with parse5, the WHATWG-conformant tokenizer and tree builder (so unclosed tags, stray end
 * tags and bad nesting come out the way a browser reads them, which is how Gmail reads the same markup). Nothing is ever
 * executed or fetched: the result is a tree that the JSON-LD and Microdata extractors walk.
 */
import { parse } from 'parse5';
import type { DefaultTreeAdapterMap } from 'parse5';
import { cleanUrl } from '../values.ts';

export type Element = DefaultTreeAdapterMap['element'];
export type Node = DefaultTreeAdapterMap['node'];
type TextNode = DefaultTreeAdapterMap['textNode'];

/** More HTML than this is not read (a card is never in the tail of a multi-megabyte newsletter). */
const MAX_HTML_CHARS = 2 * 1024 * 1024;
/** Nodes visited per walk; a hostile document of millions of tiny elements stops here. */
export const MAX_NODES = 250_000;
const MAX_IDS = 5000;

export interface Page {
  readonly root: DefaultTreeAdapterMap['document'];
  /** Elements by id, for Microdata's itemref. The first element with an id wins, as in a browser. */
  readonly ids: ReadonlyMap<string, Element>;
  /** The text of every `<script type="application/ld+json">`, in document order. */
  readonly jsonLd: readonly string[];
  /** The document's `<base href>`, absolute and http(s), or null. */
  readonly base: string | null;
}

export const isElement = (node: Node): node is Element => 'tagName' in node;
const isText = (node: Node): node is TextNode => node.nodeName === '#text';

export function attr(element: Element, name: string): string | undefined {
  return element.attrs.find((entry) => entry.name === name)?.value;
}

/** Depth-first, document order, without recursion (a document nested 100 000 deep must not overflow the stack). Stops after MAX_NODES. */
export function* walk(start: Node): Generator<Node> {
  const stack: Node[] = [start];
  let seen = 0;
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    seen += 1;
    if (seen > MAX_NODES) return;
    yield node;
    if ('childNodes' in node) for (let index = node.childNodes.length - 1; index >= 0; index -= 1) stack.push(node.childNodes[index] as Node);
  }
}

/** The text below `element`, in document order, cut off at `max` characters. Script and style content is not text. */
export function textContent(element: Element, max: number): string {
  let out = '';
  const stack: Node[] = [element];
  let seen = 0;
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    seen += 1;
    if (seen > MAX_NODES || out.length >= max) break;
    if (isText(node)) {
      out += node.value;
    } else if ('childNodes' in node && !(isElement(node) && (node.tagName === 'script' || node.tagName === 'style'))) {
      for (let index = node.childNodes.length - 1; index >= 0; index -= 1) stack.push(node.childNodes[index] as Node);
    }
  }
  return out.slice(0, max);
}

const LD_TYPE = /^application\/ld\+json\s*(?:;|$)/i;

/** Parses `html` and collects what both extractors need in one pass. */
export function readPage(html: string): Page {
  const root = parse(html.length > MAX_HTML_CHARS ? html.slice(0, MAX_HTML_CHARS) : html);
  const ids = new Map<string, Element>();
  const jsonLd: string[] = [];
  let base: string | null = null;
  for (const node of walk(root)) {
    if (!isElement(node)) continue;
    const id = attr(node, 'id');
    if (id !== undefined && id !== '' && ids.size < MAX_IDS && !ids.has(id)) ids.set(id, node);
    if (node.tagName === 'script' && LD_TYPE.test(attr(node, 'type')?.trim() ?? '')) {
      jsonLd.push(node.childNodes.map((child) => (isText(child) ? child.value : '')).join(''));
    } else if (node.tagName === 'base' && base === null) {
      const href = cleanUrl(attr(node, 'href'));
      if (href !== undefined) base = href;
    }
  }
  return { root, ids, jsonLd, base };
}
