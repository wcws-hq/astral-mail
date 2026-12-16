/**
 * DOM-free rules for showing message bodies safely. SOGo already strips scripts and event handlers from HTML parts
 * and renames remote-loading attributes to "unsafe-<name>" (UIxMailPartHTMLViewer.m); these rules decide what this app
 * does with them and add a second layer for anything that slipped through.
 */

const HELD_PREFIX = 'data-held-';
/** Attributes that SOGo renames to unsafe-<name> when they can load remote content. */
const URL_ATTRIBUTES = ['src', 'background', 'poster', 'data', 'classid'];
const PROTOCOL_RELATIVE = '//';
const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi;
const CSS_IMPORT = /@import[^;{]*;?/gi;
/** The CSS escapes spellOutNames looks at: an escaped backslash, up to six hex digits with one optional white space after them, or a letter or hyphen that is not a hex digit. */
const CSS_ESCAPE = /\\(?:(\\)|([0-9a-f]{1,6})[ \t\n\r\f]?|([g-z-]))/gi;
const NAME_CHARACTER = /^[a-z-]$/i;
const MAX_CODE_POINT = 0x10ffff;
const IMAGE_SET = /image-set\(/gi;
const CSS_STRING = /"([^"]*)"|'([^']*)'/g;
/** type("image/png") and url("...") inside image-set(): the first is not an address, the second was already decided. */
const NOT_A_BARE_IMAGE = /(?:type|url)\(\s*$/i;
const EMPTY_IMAGE = 'url("data:,")';
const NEUTRAL_REMOTE_SRC = 'data:,';

type Decide = (target: string) => string | null;

/** True when loading the URL would contact another server. */
export function isRemoteUrl(url: unknown): boolean {
  const value = String(url).trimStart().toLowerCase();
  return value.startsWith('http://') || value.startsWith('https://') || value.startsWith(PROTOCOL_RELATIVE);
}

/** True when the URL may be restored once the person allows remote content (https only, never plain http). */
function isRestorableRemoteUrl(url: unknown): boolean {
  const value = String(url).trimStart().toLowerCase();
  return value.startsWith('https://') || value.startsWith(PROTOCOL_RELATIVE);
}

const UNSAFE_ATTRIBUTE = /(\s)unsafe-(src|background|style|poster|data|classid)(\s*=)/gi;

/**
 * DOMPurify drops attributes it does not know, so SOGo's unsafe-<name> attributes are renamed to data-held-<name>
 * (which it is told to keep) before sanitising; heldAttributeTarget() maps them back afterwards.
 */
export function holdUnsafeAttributes(html: unknown): string {
  return String(html).replace(UNSAFE_ATTRIBUTE, `$1${HELD_PREFIX}$2$3`);
}

/** Names of the held attributes, for DOMPurify's ADD_ATTR. */
export const HELD_ATTRIBUTES: string[] = [...URL_ATTRIBUTES, 'style'].map((name) => `${HELD_PREFIX}${name}`);

/** Name of the original attribute for a held attribute (data-held-src -> src), or null. */
export function heldAttributeTarget(name: unknown): string | null {
  const lower = String(name).toLowerCase();
  return lower.startsWith(HELD_PREFIX) && HELD_ATTRIBUTES.includes(lower) ? lower.slice(HELD_PREFIX.length) : null;
}

export interface CleanCssResult {
  css: string;
  blocked: number;
  /** Every remote target met, kept or not, for the tracker analysis (trackers). */
  urls: string[];
}

/**
 * Cleans CSS text: @import rules are always removed; url() targets that are remote are replaced by an empty image
 * unless `allowRemote` is true and the target is https.
 */
export function cleanCss(css: unknown, allowRemote: boolean): CleanCssResult {
  let blocked = 0;
  const urls: string[] = [];
  /** What one target becomes: itself when it may load, otherwise null. */
  const decide: Decide = (target) => {
    if (target === '' || /^data:/i.test(target)) return target;
    if (isRemoteUrl(target)) urls.push(target);
    if (allowRemote && isRestorableRemoteUrl(target)) return target;
    blocked += 1;
    return null;
  };
  let text = spellOutNames(String(css)).replace(CSS_IMPORT, () => {
    blocked += 1;
    return '';
  });
  text = text.replace(CSS_URL, (whole: string, double?: string, single?: string, bare?: string) =>
    decide(String(double ?? single ?? bare ?? '').trim()) === null ? EMPTY_IMAGE : whole,
  );
  text = cleanImageSets(text, decide);
  // A stray "<" could rejoin text into a closing style tag after @import removal.
  return { css: text.replace(/</g, ''), blocked, urls };
}

/**
 * Writes out the CSS escapes that stand for a letter or a hyphen ("u\72l(", "\url(", "@\69mport", "image\-set("), so the
 * rules in cleanCss see the name the browser sees. Other escapes (".sm\:flex", content:"\201C") are left as they are.
 */
function spellOutNames(css: string): string {
  return css.replace(CSS_ESCAPE, (whole: string, backslash?: string, hex?: string, character?: string) => {
    if (backslash !== undefined) return whole;
    if (character !== undefined) return character;
    const code = Number.parseInt(hex ?? '', 16);
    const decoded = code <= MAX_CODE_POINT ? String.fromCodePoint(code) : '';
    return NAME_CHARACTER.test(decoded) ? decoded : whole;
  });
}

/** Index just past the ")" that closes the function whose arguments start at `start`. */
function functionEnd(text: string, start: number): number {
  let depth = 1;
  let quote = '';
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (quote !== '') {
      if (character === quote) quote = '';
    } else if (character === '"' || character === "'") quote = character;
    else if (character === '(') depth += 1;
    else if (character === ')') {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return text.length;
}

/** image-set() also takes its images as bare strings ("a.png" 1x): each one goes through `decide` like a url() target. */
function cleanImageSets(text: string, decide: Decide): string {
  let out = '';
  let from = 0;
  for (const match of text.matchAll(IMAGE_SET)) {
    const start = match.index + match[0].length;
    if (start < from) continue;
    const end = functionEnd(text, start);
    const inner = text
      .slice(start, end)
      .replace(
        CSS_STRING,
        (whole: string, double: string | undefined, single: string | undefined, offset: number, all: string) => {
          if (NOT_A_BARE_IMAGE.test(all.slice(0, offset))) return whole;
          return decide(String(double ?? single ?? '').trim()) === null ? `"${NEUTRAL_REMOTE_SRC}"` : whole;
        },
      );
    out += text.slice(from, start) + inner;
    from = end;
  }
  return out + text.slice(from);
}

export type UrlDecision = 'keep' | 'block' | 'drop';

/** Decides what to do with one URL attribute value: keep it, replace it with an empty placeholder, or remove the attribute. */
export function classifyUrlValue(name: string, value: unknown, allowRemote: boolean): UrlDecision {
  if (!isRemoteUrl(value)) return 'keep';
  if (allowRemote && isRestorableRemoteUrl(value)) return 'keep';
  return name === 'src' ? 'block' : 'drop';
}

/** The inert value used in place of a blocked image source. */
export function blockedSource(): string {
  return NEUTRAL_REMOTE_SRC;
}

/** Whether to show remote content straight away: SOGoMailDisplayRemoteInlineImages is "always". */
export function remoteAllowedByPreference(
  defaults: { SOGoMailDisplayRemoteInlineImages?: string } | null | undefined,
): boolean {
  return defaults?.SOGoMailDisplayRemoteInlineImages === 'always';
}

/**
 * Content-Security-Policy placed inside the message frame. Nothing may run, and images may only be data: URLs
 * (local attachments are inlined by the app) or, once allowed, https.
 */
export function frameCsp(allowRemote: boolean): string {
  const images = allowRemote ? 'data: https:' : 'data:';
  return `default-src 'none'; img-src ${images}; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'`;
}

/** Plain-text fallback body: escapes, links bare http(s) URLs and keeps line breaks. Used when a message has no rendered part. */
export function plainTextToHtml(text: unknown): string {
  const escaped = String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
  const linked = escaped.replace(/\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)]/gi, (url) => `<a href="${url}">${url}</a>`);
  return linked.replace(/\r?\n/g, '<br>');
}
