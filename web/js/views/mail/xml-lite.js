/**
 * A minimal reader for the XML inside Office files, written so that nothing in a file can be dangerous or slow:
 *  - a document type declaration (DOCTYPE, ENTITY) is refused, so there are no custom entities and no entity expansion; only
 *    the five predefined entities and numeric character references are decoded, and anything else stays as it is written;
 *  - nesting is limited and every closing tag has to match its opening tag;
 *  - the text is scanned once, in a straight line (no backtracking patterns), and the caller can stop early.
 * It walks the text and reports elements to a visitor, which is how the spreadsheet reader stops after the rows it shows.
 * Names are reported without their namespace prefix ("x:row" is "row"); namespace declarations are dropped. DOM-free.
 */
import { PreviewError } from './table-model.js';

const MAX_DEPTH = 64;
/** Longest run of text, or attribute value, that is decoded and reported; the rest of a longer one is left out. A cell holds at most 32,767 characters. */
const MAX_RUN = 65_536;
const ENTITIES = new Map([['lt', '<'], ['gt', '>'], ['amp', '&'], ['quot', '"'], ['apos', "'"]]);
const ESCAPED_CHAR = /_x([0-9a-fA-F]{4})_/g;

const malformed = () => new PreviewError('This file contains XML that could not be read.');

const isSpace = (code) => code === 32 || code === 9 || code === 10 || code === 13;
const localName = (name) => name.slice(name.indexOf(':') + 1);

/** Replaces &lt; &gt; &amp; &quot; &apos; and numeric references. Other entities are left as written. */
export function decodeEntities(text) {
  if (!text.includes('&')) return text;
  return text.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-z]{2,4});/g, (whole, body) => {
    if (body[0] !== '#') return ENTITIES.get(body) ?? whole;
    const code = body[1] === 'x' ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
    return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? '\ufffd' : String.fromCodePoint(code);
  });
}

/** Office writes control characters inside strings as _x000D_; this turns them back into characters. */
export const decodeEscapes = (text) => (text.includes('_x') ? text.replace(ESCAPED_CHAR, (_whole, hex) => String.fromCharCode(Number.parseInt(hex, 16))) : text);

/** Reads the name and attributes of the tag that starts at `start` (a "<"); returns where it ends. */
function readTag(text, start) {
  let cursor = start + 1;
  const length = text.length;
  while (cursor < length && !isSpace(text.charCodeAt(cursor)) && text[cursor] !== '/' && text[cursor] !== '>') cursor += 1;
  const name = text.slice(start + 1, cursor);
  if (name === '') throw malformed();
  const attributes = {};
  for (;;) {
    while (cursor < length && isSpace(text.charCodeAt(cursor))) cursor += 1;
    const char = text[cursor];
    if (char === undefined) throw malformed();
    if (char === '>') return { name, attributes, selfClosing: false, end: cursor + 1 };
    if (char === '/') {
      if (text[cursor + 1] !== '>') throw malformed();
      return { name, attributes, selfClosing: true, end: cursor + 2 };
    }
    const nameStart = cursor;
    while (cursor < length && !isSpace(text.charCodeAt(cursor)) && text[cursor] !== '=' && text[cursor] !== '>' && text[cursor] !== '/') cursor += 1;
    const attribute = text.slice(nameStart, cursor);
    while (cursor < length && isSpace(text.charCodeAt(cursor))) cursor += 1;
    if (attribute === '' || text[cursor] !== '=') throw malformed();
    cursor += 1;
    while (cursor < length && isSpace(text.charCodeAt(cursor))) cursor += 1;
    const quote = text[cursor];
    if (quote !== '"' && quote !== "'") throw malformed();
    const close = text.indexOf(quote, cursor + 1);
    if (close < 0) throw malformed();
    if (attribute !== 'xmlns' && !attribute.startsWith('xmlns:')) attributes[localName(attribute)] = decodeEntities(text.slice(cursor + 1, Math.min(close, cursor + 1 + MAX_RUN)));
    cursor = close + 1;
  }
}

/**
 * Walks an XML document. A visitor method that returns `false` stops the walk. Throws PreviewError for XML that is malformed or
 * uses a document type declaration.
 * @param {string} text
 * @param {{open?: (name: string, attributes: Record<string, string>) => boolean | void, close?: (name: string) => boolean | void, text?: (text: string) => boolean | void}} visitor
 */
export function walkXml(text, visitor) {
  const stack = [];
  let cursor = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const length = text.length;
  while (cursor < length) {
    const next = text.indexOf('<', cursor);
    const stop = next < 0 ? length : next;
    if (stop > cursor && stack.length > 0 && visitor.text?.(decodeEntities(text.slice(cursor, Math.min(stop, cursor + MAX_RUN)))) === false) return;
    if (next < 0) break;
    cursor = next;
    if (text.startsWith('<?', cursor)) {
      const end = text.indexOf('?>', cursor + 2);
      if (end < 0) throw malformed();
      cursor = end + 2;
    } else if (text.startsWith('<!--', cursor)) {
      const end = text.indexOf('-->', cursor + 4);
      if (end < 0) throw malformed();
      cursor = end + 3;
    } else if (text.startsWith('<![CDATA[', cursor)) {
      const end = text.indexOf(']]>', cursor + 9);
      if (end < 0 || stack.length === 0) throw malformed();
      if (end > cursor + 9 && visitor.text?.(text.slice(cursor + 9, end)) === false) return;
      cursor = end + 3;
    } else if (text.startsWith('<!', cursor)) {
      throw new PreviewError('This file contains XML with a document type declaration, which is not allowed, so it was not opened.');
    } else if (text.startsWith('</', cursor)) {
      const end = text.indexOf('>', cursor + 2);
      if (end < 0) throw malformed();
      const name = text.slice(cursor + 2, end).trim();
      if (stack.pop() !== name) throw malformed();
      if (visitor.close?.(localName(name)) === false) return;
      cursor = end + 1;
    } else {
      const tag = readTag(text, cursor);
      cursor = tag.end;
      if (visitor.open?.(localName(tag.name), tag.attributes) === false) return;
      if (tag.selfClosing) {
        if (visitor.close?.(localName(tag.name)) === false) return;
      } else {
        stack.push(tag.name);
        if (stack.length > MAX_DEPTH) throw new PreviewError('This file contains XML that is nested too deeply.');
      }
    }
  }
  if (stack.length > 0) throw malformed();
}
