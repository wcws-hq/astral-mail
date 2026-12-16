/**
 * A small, safe conversion of the HTML SOGo keeps in some drafts into plain text, so the composer can edit them as text.
 * Nothing is executed or rendered: tags are dropped, line breaks and quote levels are kept, entities are decoded.
 * Images, tables and styling are lost, which is why the composer says that formatting is simplified.
 */
import { stripHtmlWrappers } from '../compose-model';

const NAMED: Record<string, string> = { nbsp: ' ', lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
const BLOCKS: Record<string, true> = {
  p: true,
  div: true,
  li: true,
  ul: true,
  ol: true,
  table: true,
  tr: true,
  pre: true,
  h1: true,
  h2: true,
  h3: true,
  h4: true,
  h5: true,
  h6: true,
};
const PARAGRAPHS: Record<string, true> = {
  p: true,
  ul: true,
  ol: true,
  table: true,
  pre: true,
  h1: true,
  h2: true,
  h3: true,
  h4: true,
  h5: true,
  h6: true,
};
const TAG = /^<(\/?)([a-z][a-z0-9]*)\b[^>]*?(\/?)>$/i;
const MAX_CODE_POINT = 0x10ffff;

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, name: string) => {
    if (name.startsWith('#')) {
      const code = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code > 0 && code <= MAX_CODE_POINT ? String.fromCodePoint(code) : '';
    }
    const lower = name.toLowerCase();
    return Object.hasOwn(NAMED, lower) ? (NAMED[lower] ?? match) : match;
  });
}

/** HTML to plain text. Quoted blocks (`blockquote`) get a "> " prefix per level, as in a text reply. */
export function htmlToText(source: string): string {
  const cleaned = stripHtmlWrappers(source)
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  // The helpers below change these, so they live in one object that the compiler does not narrow.
  const state = { out: '', depth: 0, lineStart: true };

  const write = (text: string): void => {
    if (text === '') return;
    if (state.lineStart) state.out += '> '.repeat(state.depth);
    state.out += text;
    state.lineStart = false;
  };
  const lineBreak = (): void => {
    state.out += '\n';
    state.lineStart = true;
  };
  const ensureLine = (): void => {
    if (!state.lineStart) lineBreak();
  };

  for (const token of cleaned.match(/<[^>]*>|[^<]+|</g) ?? []) {
    const tag = TAG.exec(token);
    if (!tag) {
      if (token.startsWith('<')) continue;
      const collapsed = token.replace(/[ \t\r\n]+/g, ' ');
      write(decodeEntities(state.lineStart ? collapsed.replace(/^ /, '') : collapsed));
      continue;
    }
    const closing = tag[1] === '/';
    const name = (tag[2] ?? '').toLowerCase();
    if (name === 'br') {
      lineBreak();
      continue;
    }
    if (name === 'blockquote') {
      ensureLine();
      state.depth = Math.max(0, state.depth + (closing ? -1 : 1));
      continue;
    }
    if (!Object.hasOwn(BLOCKS, name)) continue;
    ensureLine();
    if (name === 'li' && !closing) write('- ');
    else if (closing && Object.hasOwn(PARAGRAPHS, name) && !state.out.endsWith('\n\n')) lineBreak();
  }
  return state.out.replace(/\n{3,}/g, '\n\n');
}
