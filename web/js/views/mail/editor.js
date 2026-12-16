/**
 * Message body editor: a contenteditable rich text area (sanitised with DOMPurify on the way in and out) or a plain
 * text area, depending on the draft's format. Remote images in quoted text are not loaded while editing; they are
 * restored unchanged when the draft is saved.
 */
import DOMPurify from '../../../vendor/dompurify/purify.es.mjs';
import { $, html, render } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { openModal } from '../../core/ui.js';
import { replyCaretOffset, stripHtmlWrappers } from './compose-model.js';
import { heldImagesMarkup, restoredImagesMarkup } from './editor-images.js';
import { safeStyle } from './style-allowlist.js';

const purify = DOMPurify(window);
/** A document without a window: nothing in it is ever loaded (see editor-images.js). */
const inert = document.implementation.createHTMLDocument('');
const MAX_INLINE_IMAGE_BYTES = 2 * 1024 * 1024;
const FORBIDDEN_TAGS = ['script', 'style', 'iframe', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'link', 'meta', 'base', 'svg', 'math', 'video', 'audio'];
const SAFE_LINK = /^(?:https?:|mailto:|tel:)/i;
// Class, id and background are dropped. Inline styles are filtered by property (style-allowlist.js) and dropped inside quoted
// text: mail from other people must not restyle or overlay this page, or load remote content.
const BASE_OPTIONS = { FORBID_TAGS: FORBIDDEN_TAGS, FORBID_ATTR: ['srcset', 'class', 'id', 'background', 'name'], ALLOW_DATA_ATTR: false };

purify.addHook('afterSanitizeAttributes', (node) => {
  if (!(node instanceof Element)) return;
  const style = node.getAttribute('style');
  if (style !== null) {
    const kept = node.closest('blockquote') ? '' : safeStyle(style);
    if (kept === '') node.removeAttribute('style');
    else node.setAttribute('style', kept);
  }
  if (node.tagName === 'A') {
    const link = node.getAttribute('href');
    if (link !== null && !SAFE_LINK.test(link) && !link.startsWith('#')) node.removeAttribute('href');
    node.setAttribute('rel', 'noopener noreferrer');
    node.setAttribute('target', '_blank');
  }
});

/** Sanitises draft HTML and swaps remote image sources for a placeholder so the editor never contacts other servers. */
function toEditorHtml(markup) {
  return heldImagesMarkup(purify.sanitize(stripHtmlWrappers(markup), { ...BASE_OPTIONS, RETURN_DOM_FRAGMENT: true }));
}

/** Editor content as clean HTML for saving: placeholders are replaced by the original remote sources. */
function fromEditorHtml(element) {
  return purify.sanitize(restoredImagesMarkup(element, inert), { ...BASE_OPTIONS, ADD_DATA_URI_TAGS: ['img'] });
}

/** Re-parses HTML the way the editor will, so signature strings compare equal to the editor's own serialisation. */
export function normalizeHtml(markup) {
  const holder = document.createElement('div');
  holder.innerHTML = toEditorHtml(markup);
  return holder.innerHTML;
}

/** Sanitises HTML for storage (snippets) with the same rules the editor applies when it saves a draft. */
export function sanitizeHtml(markup) {
  return purify.sanitize(stripHtmlWrappers(markup), { ...BASE_OPTIONS, ADD_DATA_URI_TAGS: ['img'] });
}

const SIGNATURE_SEPARATOR = /^\s*--[ \u00a0]\s*$/;

/**
 * The node a reply written below the quoted text goes in front of: the line break above the signature separator ("-- " on
 * a line of its own, outside quoted text), or null when the body has no signature.
 */
function signatureStart(area) {
  const walker = document.createTreeWalker(area, NodeFilter.SHOW_TEXT);
  let separator = null;
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (SIGNATURE_SEPARATOR.test(node.nodeValue ?? '') && node.nextSibling?.nodeName === 'BR' && !node.parentElement?.closest('blockquote')) separator = node;
  }
  if (separator === null) return null;
  return separator.previousSibling?.nodeName === 'BR' ? separator.previousSibling : separator;
}

const TOOLS = [
  { command: 'bold', icon: 'bold', label: 'Bold' },
  { command: 'italic', icon: 'italic', label: 'Italic' },
  { command: 'underline', icon: 'underline', label: 'Underline' },
  'divider',
  { command: 'insertUnorderedList', icon: 'list', label: 'Bullet list' },
  { command: 'insertOrderedList', icon: 'list-todo', label: 'Numbered list' },
  'divider',
  { command: 'createLink', icon: 'link', label: 'Link' },
  { command: 'insertImage', icon: 'image', label: 'Insert image' },
  { command: 'removeFormat', icon: 'minimize', label: 'Clear formatting' },
];

/**
 * Builds the editor in `host`.
 * @param {HTMLElement} host
 * @param {{isHtml: boolean, fontSize: number, onChange: () => void}} options
 */
export function createEditor(host, { isHtml, fontSize, onChange }) {
  const sizeStyle = fontSize > 0 ? `font-size:calc(${fontSize}px * var(--msg-scale, 1))` : '';
  if (isHtml) {
    render(host, html`<div class="editor-tools" role="toolbar" aria-label="Text formatting">${TOOLS.map((tool) => (tool === 'divider' ? html`<span class="editor-divider"></span>` : html`<button type="button" class="icon-button" data-format="${tool.command}" aria-label="${tool.label}" title="${tool.label}"><span data-icon="${tool.icon}"></span></button>`))}</div>
      <div class="editor" id="composeEditor" role="textbox" aria-multiline="true" aria-label="Message body" contenteditable="true" data-placeholder="Message" style="${sizeStyle}"></div>
      <input type="file" accept="image/*" class="visually-hidden" id="editorImage" tabindex="-1">`);
  } else {
    render(host, html`<textarea class="editor plain-editor" id="composeEditor" aria-label="Message body" placeholder="Message" style="${sizeStyle}"></textarea>`);
  }
  iconize(host);
  const area = $('#composeEditor', host);
  let savedRange = null;

  const remember = () => {
    const selection = window.getSelection();
    if (selection && selection.rangeCount > 0 && area.contains(selection.anchorNode)) savedRange = selection.getRangeAt(0).cloneRange();
  };
  const restore = () => {
    area.focus();
    const selection = window.getSelection();
    if (savedRange && selection) {
      selection.removeAllRanges();
      selection.addRange(savedRange);
    }
  };

  area.addEventListener('input', onChange);
  if (isHtml) {
    document.addEventListener('selectionchange', remember);
    host.addEventListener('mousedown', (event) => {
      if (event.target instanceof Element && event.target.closest('[data-format]')) event.preventDefault();
    });
    host.addEventListener('click', (event) => {
      const button = event.target instanceof Element ? event.target.closest('[data-format]') : null;
      if (!button) return;
      const command = button.dataset.format;
      restore();
      if (command === 'createLink') askLink();
      else if (command === 'insertImage') $('#editorImage', host).click();
      else document.execCommand(command, false);
      onChange();
    });
    $('#editorImage', host)?.addEventListener('change', (event) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;
      if (file.size > MAX_INLINE_IMAGE_BYTES) {
        openModal({ title: 'Image too large', body: html`<p class="modal-message">Inline images can be up to 2 MB. Attach larger pictures as files instead.</p>`, actions: [{ label: 'OK', kind: 'primary' }] });
        return;
      }
      const reader = new FileReader();
      reader.addEventListener('load', () => {
        restore();
        document.execCommand('insertImage', false, String(reader.result));
        onChange();
      });
      reader.readAsDataURL(file);
    });
    area.addEventListener('paste', (event) => {
      event.preventDefault();
      const text = event.clipboardData?.getData('text/plain') ?? '';
      document.execCommand('insertText', false, text);
    });
  }

  function askLink() {
    const range = savedRange;
    openModal({
      title: 'Add a link',
      body: html`<label class="field-label" for="linkUrl">Web address</label><input id="linkUrl" class="text-field" type="url" placeholder="https://example.com" required>`,
      actions: [
        { label: 'Cancel' },
        {
          label: 'Add link',
          kind: 'primary',
          onClick: (event, dialog) => {
            const value = String($('#linkUrl', dialog.form).value).trim();
            if (!SAFE_LINK.test(value)) throw new Error('Enter a web address that starts with http:// or https://.');
            savedRange = range;
            restore();
            document.execCommand('createLink', false, value);
            onChange();
          },
        },
      ],
    });
  }

  return {
    isHtml,
    element: area,
    /** Current body: sanitised HTML or plain text. */
    getContent: () => (isHtml ? fromEditorHtml(area) : area.value),
    setContent(text) {
      if (isHtml) area.innerHTML = toEditorHtml(text);
      else area.value = text;
    },
    /** Puts the caret at the top (reply above) or above the signature, at the end when there is none (reply below). */
    placeCaret(top) {
      area.focus();
      if (!isHtml) {
        const at = top ? 0 : replyCaretOffset(area.value);
        area.setSelectionRange(at, at);
        area.scrollTop = top ? 0 : area.scrollHeight;
        return;
      }
      const range = document.createRange();
      const signature = top ? null : signatureStart(area);
      if (signature) {
        range.setStartBefore(signature);
        range.collapse(true);
      } else {
        range.selectNodeContents(area);
        range.collapse(top);
      }
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    },
    /** Inserts content at the caret, replacing the selection: sanitised HTML in an HTML editor, text in a plain one. */
    insertContent(content) {
      if (!isHtml) {
        area.focus();
        const start = area.selectionStart ?? area.value.length;
        area.setRangeText(content, start, area.selectionEnd ?? start, 'end');
        onChange();
        return;
      }
      if (savedRange) restore();
      else this.placeCaret(false);
      document.execCommand('insertHTML', false, toEditorHtml(content));
      onChange();
    },
    focus: () => area.focus(),
    destroy() {
      document.removeEventListener('selectionchange', remember);
    },
  };
}
