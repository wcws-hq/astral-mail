/**
 * Allowlist HTML sanitiser for React Native, where there is no DOM and no DOMPurify. htmlparser2 tokenises the message
 * (it never builds a DOM and never executes anything) and the output is written out again from scratch: only
 * allowlisted tags and attributes are emitted, every attribute is double quoted, text and attribute values are escaped,
 * comments, CDATA and processing instructions are dropped, and every opened tag is closed. What the output contains
 * therefore cannot be re-parsed differently by WKWebView or the Android WebView, whatever the input looked like.
 * The parser is streamed, so nesting depth cannot overflow the stack.
 */
import { Parser } from 'htmlparser2';

/** Tags whose whole subtree is dropped: they either run or load things, or their content is not message text. */
const FORBIDDEN_TAGS = new Set([
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'option',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'link',
  'meta',
  'base',
  'audio',
  'video',
  'source',
  'track',
  'svg',
  'math',
  'script',
  'noscript',
  'template',
  'dialog',
  'canvas',
  'map',
  'area',
  'head',
  'title',
]);

const ALLOWED_TAGS = new Set([
  'a',
  'abbr',
  'acronym',
  'address',
  'article',
  'aside',
  'b',
  'bdi',
  'bdo',
  'big',
  'blockquote',
  'br',
  'caption',
  'center',
  'cite',
  'code',
  'col',
  'colgroup',
  'dd',
  'del',
  'details',
  'dfn',
  'div',
  'dl',
  'dt',
  'em',
  'figcaption',
  'figure',
  'font',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'i',
  'img',
  'ins',
  'kbd',
  'li',
  'main',
  'mark',
  'nav',
  'ol',
  'p',
  'pre',
  'q',
  's',
  'samp',
  'section',
  'small',
  'span',
  'strike',
  'strong',
  'style',
  'sub',
  'summary',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'tt',
  'u',
  'ul',
  'var',
  'wbr',
]);

const VOID_TAGS = new Set(['br', 'hr', 'img', 'col', 'wbr']);

/** Attributes allowed on every allowed tag. The "on*" handlers, ids and classes are not among them. */
const GLOBAL_ATTRIBUTES = new Set([
  'title',
  'lang',
  'dir',
  'style',
  'align',
  'valign',
  'bgcolor',
  'color',
  'width',
  'height',
  'border',
  'colspan',
  'rowspan',
  'cellpadding',
  'cellspacing',
  'face',
  'size',
]);

const TAG_ATTRIBUTES: Record<string, readonly string[]> = {
  a: ['href'],
  img: ['src', 'alt', 'data-local-src', 'data-blocked'],
  table: ['background'],
  tr: ['background'],
  td: ['background'],
  th: ['background'],
};

export type Attributes = Record<string, string>;

/** True when `name` may be written on `tag`. */
export function isAllowedAttribute(tag: string, name: string): boolean {
  return GLOBAL_ATTRIBUTES.has(name) || (TAG_ATTRIBUTES[tag]?.includes(name) ?? false);
}

export interface SanitizeHooks {
  /**
   * Called for every element that will be written. `attributes` are the parsed attributes (lower-case names, first one
   * wins); `ancestorStyles` are the `style` values of the written ancestors, nearest first. Returns the attributes to
   * write: the sanitiser still drops any that are not allowlisted for the tag.
   */
  element: (tag: string, attributes: Attributes, ancestorStyles: readonly string[]) => Attributes;
  /** Called with the text of every written `<style>` element. Returns the CSS to write. */
  style: (css: string) => string;
}

/** How many written ancestors an element's hooks get to see (tracker scan: hidden ancestors up to 8 levels). */
const MAX_ANCESTORS = 8;

export function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function escapeAttribute(value: string): string {
  return escapeText(value).replace(/"/g, '&quot;');
}

type Mode = 'keep' | 'unwrap' | 'drop' | 'style';

interface Frame {
  mode: Mode;
  tag: string;
  style: string;
  css: string;
}

/** Re-serialises `html` with only allowlisted tags and attributes, running `hooks` on every element written. */
export function sanitizeHtml(html: string, hooks: SanitizeHooks): string {
  const out: string[] = [];
  const stack: Frame[] = [];
  const written: string[] = [];

  const parser = new Parser(
    {
      onopentag(rawName, rawAttributes) {
        const tag = rawName.toLowerCase();
        const parent = stack.at(-1);
        const frame: Frame = { mode: 'drop', tag, style: '', css: '' };
        stack.push(frame);
        if (parent?.mode === 'drop' || parent?.mode === 'style') return;
        if (FORBIDDEN_TAGS.has(tag)) return;
        if (!ALLOWED_TAGS.has(tag)) {
          frame.mode = 'unwrap';
          return;
        }
        if (tag === 'style') {
          frame.mode = 'style';
          return;
        }
        const ancestors = written.slice(-MAX_ANCESTORS).reverse();
        const attributes = hooks.element(tag, { ...rawAttributes }, ancestors);
        frame.mode = 'keep';
        let open = `<${tag}`;
        for (const [name, value] of Object.entries(attributes)) {
          if (!isAllowedAttribute(tag, name)) continue;
          open += ` ${name}="${escapeAttribute(value)}"`;
          if (name === 'style') frame.style = value;
        }
        out.push(`${open}>`);
        if (VOID_TAGS.has(tag)) return;
        written.push(frame.style);
      },
      ontext(data) {
        const frame = stack.at(-1);
        if (frame === undefined) out.push(escapeText(data));
        else if (frame.mode === 'style') frame.css += data;
        else if (frame.mode !== 'drop') out.push(escapeText(data));
      },
      onclosetag() {
        const frame = stack.pop();
        if (frame === undefined) return;
        if (frame.mode === 'style') {
          out.push(`<style>${hooks.style(frame.css).replace(/</g, '')}</style>`);
        } else if (frame.mode === 'keep' && !VOID_TAGS.has(frame.tag)) {
          written.pop();
          out.push(`</${frame.tag}>`);
        }
      },
    },
    { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true, recognizeCDATA: false },
  );
  parser.write(html);
  parser.end();
  return out.join('');
}
