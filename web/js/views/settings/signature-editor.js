/**
 * Signature editor for identities. SOGo uses CKEditor for HTML signatures and a textarea when the compose
 * type is plain text (UIxAccountEditor.wox). This is a small contenteditable equivalent with the same tool set
 * (bold, italic, font colour and size, link, image, HTML source); the stored HTML is always sanitised.
 * Remote images of a stored signature are not loaded while it is edited: a placeholder holds their place and the
 * address is put back when the signature is read out (mail/editor-images.js), as in the composer.
 */
import DOMPurify from '../../../vendor/dompurify/purify.es.mjs';
import { html, render } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { heldImagesMarkup, restoredImagesMarkup } from '../mail/editor-images.js';
import { PICTURE_TYPES, uploadSignatureImage } from '../signature/image-upload.js';
import { signatureOrigin } from '../signature/origin.js';
import { signatureImagesEnabled } from '../signature/store.js';
import { SIGNATURE_OPTIONS, tameSignatureStyle } from './signature-rules.js';

const purify = DOMPurify(window);
purify.addHook('afterSanitizeAttributes', (node) => {
  if (node instanceof Element) tameSignatureStyle(node);
});
/** A document without a window: nothing in it is ever loaded. */
const inert = document.implementation.createHTMLDocument('');
const FONT_SIZES = [
  { value: '2', label: 'Small' },
  { value: '3', label: 'Normal' },
  { value: '5', label: 'Large' },
  { value: '6', label: 'Huge' },
];
const MAX_IMAGE_BYTES = 200 * 1024;

/** Sanitised HTML safe to store as a signature. */
export function cleanSignatureHtml(markup) {
  return purify.sanitize(markup, SIGNATURE_OPTIONS);
}

/** Sanitised HTML for the editing area, with remote images held back. */
function editingHtml(markup) {
  return heldImagesMarkup(purify.sanitize(markup, { ...SIGNATURE_OPTIONS, RETURN_DOM_FRAGMENT: true }));
}

/** What the editing area holds, as HTML to store. */
function editedHtml(body) {
  return cleanSignatureHtml(restoredImagesMarkup(body, inert));
}

function command(name, value) {
  document.execCommand(name, false, value);
}

/**
 * @param {HTMLElement} container empty element to fill
 * @param {{html: boolean, value: string, label: string}} options
 * @returns {{getValue: () => string, destroy: () => void}}
 */
export function createSignatureEditor(container, options) {
  if (!options.html) {
    render(container, html`<textarea class="text-field" rows="6" aria-label="${options.label}" spellcheck="false">${options.value}</textarea>`);
    const area = container.querySelector('textarea');
    return { getValue: () => area.value, destroy() {} };
  }

  render(
    container,
    html`<div class="rich-editor">
      <div class="rich-tools" role="toolbar" aria-label="Signature formatting">
        <button type="button" class="icon-button" data-cmd="bold" aria-label="Bold" title="Bold"><span data-icon="bold"></span></button>
        <button type="button" class="icon-button" data-cmd="italic" aria-label="Italic" title="Italic"><span data-icon="italic"></span></button>
        <button type="button" class="icon-button" data-cmd="underline" aria-label="Underline" title="Underline"><span data-icon="underline"></span></button>
        <span class="editor-divider"></span>
        <label class="tool-colour" title="Text colour"><span class="sr-only">Text colour</span><input type="color" value="#000000" data-colour></label>
        <select class="text-field tool-size" aria-label="Font size" data-size>${FONT_SIZES.map((size) => html`<option value="${size.value}" ${size.value === '3' ? 'selected' : ''}>${size.label}</option>`)}</select>
        <span class="editor-divider"></span>
        <button type="button" class="icon-button" data-link aria-label="Insert link" title="Insert link"><span data-icon="link"></span></button>
        <button type="button" class="icon-button" data-image aria-label="Insert image" title="Insert image"><span data-icon="image"></span></button>
        <input type="file" accept="${signatureImagesEnabled() ? PICTURE_TYPES.join(',') : 'image/png,image/jpeg,image/gif'}" hidden data-image-file>
        <button type="button" class="btn ghost small tool-source" data-source aria-pressed="false">HTML source</button>
      </div>
      <div class="rich-body" contenteditable="true" role="textbox" aria-multiline="true" aria-label="${options.label}" data-body></div>
      <textarea class="text-field rich-source" rows="8" spellcheck="false" aria-label="${options.label} (HTML source)" data-source-area hidden></textarea>
      <p class="field-error" role="alert" data-editor-error hidden></p>
    </div>`,
  );
  iconize(container);
  const body = container.querySelector('[data-body]');
  const source = container.querySelector('[data-source-area]');
  const errorLine = container.querySelector('[data-editor-error]');
  const toggle = container.querySelector('[data-source]');
  body.innerHTML = editingHtml(options.value);

  const showError = (message) => {
    errorLine.textContent = message;
    errorLine.hidden = message === '';
  };
  const onClick = (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const button = target?.closest('[data-cmd], [data-link], [data-image], [data-source]');
    if (!button) return;
    event.preventDefault();
    showError('');
    if (button.dataset.cmd) {
      body.focus();
      command(button.dataset.cmd);
    } else if (button.hasAttribute('data-link')) {
      const url = window.prompt('Link address (https://...)');
      if (url && /^(https?:|mailto:)/i.test(url.trim())) {
        body.focus();
        command('createLink', url.trim());
      } else if (url) showError('Links must start with http://, https:// or mailto:.');
    } else if (button.hasAttribute('data-image')) {
      container.querySelector('[data-image-file]').click();
    } else if (button.hasAttribute('data-source')) {
      const showing = source.hidden;
      if (showing) source.value = editedHtml(body);
      else body.innerHTML = editingHtml(source.value);
      source.hidden = !showing;
      body.hidden = showing;
      toggle.setAttribute('aria-pressed', String(showing));
    }
  };
  const onChange = (event) => {
    const target = event.target;
    if (target.matches('[data-colour]')) {
      body.focus();
      command('foreColor', target.value);
    } else if (target.matches('[data-size]')) {
      body.focus();
      command('fontSize', target.value);
    } else if (target.matches('[data-image-file]')) {
      const [file] = target.files;
      target.value = '';
      if (!file) return;
      if (signatureImagesEnabled()) {
        // Hosted by this site, so every mail program can show it (a data: picture is refused by Gmail and others).
        uploadSignatureImage(file, 'logo').then(
          (image) => {
            body.focus();
            command('insertImage', `${signatureOrigin()}${image.path}`);
          },
          (error) => showError(error instanceof Error ? error.message : 'The picture could not be added.'),
        );
        return;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        showError('Images in a signature must be smaller than 200 KB.');
        return;
      }
      const reader = new FileReader();
      reader.addEventListener('load', () => {
        body.focus();
        command('insertImage', String(reader.result));
      });
      reader.readAsDataURL(file);
    }
  };
  container.addEventListener('click', onClick);
  container.addEventListener('change', onChange);
  return {
    getValue: () => (source.hidden ? editedHtml(body) : cleanSignatureHtml(source.value)),
    /** Replaces the whole signature (the designer's result). */
    setValue(markup) {
      body.innerHTML = editingHtml(markup);
      source.value = '';
      source.hidden = true;
      body.hidden = false;
      toggle.setAttribute('aria-pressed', 'false');
    },
    destroy() {
      container.removeEventListener('click', onClick);
      container.removeEventListener('change', onChange);
    },
  };
}
