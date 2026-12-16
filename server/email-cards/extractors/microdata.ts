/**
 * Microdata (WHATWG HTML, section "Microdata") to SchemaThing trees, following the algorithm for "the properties of an
 * item": itemscope starts an item, itemtype names its types (several are allowed; only schema.org types are kept), itemid is its
 * identifier, itemprop elements below it are its properties, itemref adds elements from elsewhere in the document, a nested
 * itemscope is the value of its itemprop. The value of a property comes from the element: `content` for meta, `href` for a,
 * area and link, `src` for media elements, `data` for object, `value` for data and meter, `datetime` for time (else the
 * text), otherwise the text. Addresses are resolved against the document's `<base href>`.
 */
import type { SchemaThing, SchemaValue } from '../model.ts';
import { cleanUrl } from '../values.ts';
import { attr, isElement, MAX_NODES, textContent, walk } from './html.ts';
import type { Element, Node, Page } from './html.ts';

const MAX_ROOTS = 64;
const MAX_DEPTH = 10;
const MAX_ITEMS = 2000;
const MAX_VALUES = 60;
const MAX_REFS = 16;
const MAX_TEXT = 4096;
const SCHEMA_ITEMTYPE = /^https?:\/\/(?:www\.)?schema\.org\/([A-Za-z][A-Za-z0-9]*)$/i;
const SRC_TAGS: readonly string[] = ['audio', 'embed', 'iframe', 'img', 'source', 'track', 'video'];
const HREF_TAGS: readonly string[] = ['a', 'area', 'link'];

const tokens = (value: string | undefined): string[] => (value ?? '').split(/\s+/).filter(Boolean);

function valueOf(element: Element, base: string | null): string {
  const tag = element.tagName;
  const raw = (name: string): string => (attr(element, name) ?? '').slice(0, MAX_TEXT);
  if (tag === 'meta') return raw('content');
  if (HREF_TAGS.includes(tag)) return resolve(raw('href'), base);
  if (SRC_TAGS.includes(tag)) return resolve(raw('src'), base);
  if (tag === 'object') return resolve(raw('data'), base);
  if ((tag === 'data' || tag === 'meter') && attr(element, 'value') !== undefined) return raw('value');
  if (tag === 'time' && attr(element, 'datetime') !== undefined) return raw('datetime');
  return textContent(element, MAX_TEXT);
}

/** A relative address becomes absolute when the document has a base; an unusable one stays as it was (the normalizer rejects it). */
function resolve(value: string, base: string | null): string {
  return cleanUrl(value, base) ?? value;
}

interface Context {
  readonly page: Page;
  items: number;
}

/**
 * "The properties of an item" (WHATWG HTML, Microdata): start from the item's child elements, then the elements its itemref
 * names; an element is a property when it has an itemprop; its children are searched too unless it starts an item of its own.
 */
function propertyElements(item: Element, context: Context): Element[] {
  const results: Element[] = [];
  const memory = new Set<Element>();
  const pending: Element[] = [];
  const push = (children: readonly Node[]): void => {
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = children[index];
      if (child !== undefined && isElement(child)) pending.push(child);
    }
  };
  const refs = tokens(attr(item, 'itemref')).slice(0, MAX_REFS);
  const referenced = refs.map((id) => context.page.ids.get(id)).filter((element): element is Element => element !== undefined);
  for (let index = referenced.length - 1; index >= 0; index -= 1) pending.push(referenced[index] as Element);
  push(item.childNodes);
  for (let current = pending.pop(), steps = 0; current !== undefined && steps < MAX_NODES; current = pending.pop(), steps += 1) {
    if (memory.has(current) || current === item) continue;
    memory.add(current);
    if (attr(current, 'itemscope') === undefined) push(current.childNodes);
    if (attr(current, 'itemprop') !== undefined) results.push(current);
  }
  return results;
}

function readItem(item: Element, context: Context, depth: number, ancestors: ReadonlySet<Element>): SchemaThing {
  context.items += 1;
  const props = new Map<string, SchemaValue[]>();
  const types = tokens(attr(item, 'itemtype'))
    .map((type) => SCHEMA_ITEMTYPE.exec(type)?.[1])
    .filter((name): name is string => name !== undefined)
    .slice(0, 8);
  const own = new Set([...ancestors, item]);
  if (depth < MAX_DEPTH && context.items < MAX_ITEMS) {
    for (const element of propertyElements(item, context)) {
      const nested = attr(element, 'itemscope') !== undefined;
      if (nested && own.has(element)) continue;
      const value: SchemaValue = nested ? readItem(element, context, depth + 1, own) : valueOf(element, context.page.base);
      // Per the specification a property element may name several properties at once.
      for (const name of tokens(attr(element, 'itemprop'))) {
        if (name.includes(':') || name.includes('/') || name.length > 80) continue;
        const list = props.get(name) ?? [];
        if (list.length < MAX_VALUES) list.push(value);
        props.set(name, list);
      }
    }
  }
  const id = attr(item, 'itemid')?.trim();
  return { kind: 'schema', source: 'microdata', types, props, ...(id !== undefined && id !== '' && id.length <= 512 ? { id } : {}) };
}

/** The top-level items (itemscope without itemprop) of the page that have at least one schema.org type. */
export function extractMicrodata(page: Page): SchemaThing[] {
  const context: Context = { page, items: 0 };
  const things: SchemaThing[] = [];
  for (const node of walk(page.root)) {
    if (!isElement(node) || attr(node, 'itemscope') === undefined || attr(node, 'itemprop') !== undefined) continue;
    if (things.length >= MAX_ROOTS || context.items >= MAX_ITEMS) break;
    const thing = readItem(node, context, 0, new Set());
    if (thing.types.length > 0) things.push(thing);
  }
  return things;
}
