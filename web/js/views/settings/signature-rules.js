/**
 * What an HTML signature may hold in the signature editor (signature-editor.js). The editor is a contenteditable in the
 * page itself, not in a sandboxed frame, so a stored signature must not bring form controls or embedded content into
 * the page, lay itself over the app, or load anything from another server. DOM-free: the rules are data and a function
 * that works on any element-like object.
 */
import { cleanCss } from '../mail/sanitize.js';

/** Never part of a signature. Form controls would join the dialog's own form; the rest embeds or loads things. */
const FORBIDDEN_TAGS = ['style', 'script', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'option', 'link', 'meta', 'base', 'svg', 'math', 'video', 'audio', 'template'];
/** Positions that take an element out of the editor's box, where its scroll area no longer clips it. */
const OUT_OF_FLOW = /^(?:fixed|absolute|sticky)$/i;

/** DOMPurify options for signatures. `target` is for links; `color`, `size` and `face` are what the editor's own tools write. */
export const SIGNATURE_OPTIONS = Object.freeze({ ADD_ATTR: ['target', 'color', 'size', 'face'], FORBID_TAGS: FORBIDDEN_TAGS, ALLOW_DATA_ATTR: false });

/**
 * Keeps an element's inline style inside the editor: remote url() targets and @import are removed (as in a message
 * with remote content blocked), and a position that would let the element cover the app is dropped.
 * @param {{getAttribute: (name: string) => string | null, setAttribute: (name: string, value: string) => void, style?: {position: string, removeProperty: (name: string) => void}}} node
 */
export function tameSignatureStyle(node) {
  const style = node.getAttribute('style');
  if (style === null) return;
  const cleaned = cleanCss(style, false).css;
  if (cleaned !== style) node.setAttribute('style', cleaned);
  if (node.style && OUT_OF_FLOW.test(node.style.position)) node.style.removeProperty('position');
}
