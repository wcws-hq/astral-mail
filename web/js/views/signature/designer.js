/**
 * Signature designer: a dialog where the person fills in their details, adds a logo, a profile photo or a banner (chosen
 * from a file or dropped on the row), picks a colour and chooses one of the templates; every template is shown filled in,
 * live. A design is saved with the person's settings (store.js) and can then be chosen in the composer or put in an
 * identity's signature.
 */
import { $, $$, html, on, render } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { openModal } from '../../core/ui.js';
import { cleanSignatureHtml } from '../settings/signature-editor.js';
import { PICTURE_TYPES, uploadSignatureImage } from './image-upload.js';
import { reachableByRecipients, signatureOrigin } from './origin.js';
import { loadDesigns, saveDesigns, signatureImagesEnabled } from './store.js';
import { ACCENTS, MAX_LABEL_LENGTH, SOCIALS, TEMPLATES, TEXT_LIMITS, buildSignature, designProblem, emptyDesign, normalizeDesign, upsertDesign } from './templates.js';

const PREVIEW_DELAY_MS = 120;
const PICTURES = [
  { kind: 'logo', label: 'Logo', hint: 'A PNG with a transparent background looks best.' },
  { kind: 'photo', label: 'Profile photo', hint: 'Cropped to a square around the middle.' },
  { kind: 'banner', label: 'Banner', hint: 'Shown under your details, up to 540 px wide.' },
];
const DETAILS = [
  { field: 'person', label: 'Full name', autocomplete: 'name' },
  { field: 'title', label: 'Job title' },
  { field: 'company', label: 'Company' },
  { field: 'website', label: 'Website', placeholder: 'example.com', type: 'text' },
  { field: 'phone', label: 'Phone', type: 'tel' },
  { field: 'email', label: 'Email', type: 'email' },
  { field: 'address', label: 'Address' },
];
const EXTRAS = [
  { field: 'greeting', label: 'Sign-off', placeholder: 'Kind regards,' },
  { field: 'buttonLabel', label: 'Button text', placeholder: 'Book a meeting' },
  { field: 'buttonUrl', label: 'Button link', placeholder: 'https://example.com/meet' },
  { field: 'bannerLink', label: 'Banner link', placeholder: 'https://example.com' },
];

/** The previews load pictures from this page's own address, which this server always answers. The signature that is handed on carries the public one (origin.js). */
const previewOrigin = () => window.location.origin;
const hasFiles = (event) => event.dataTransfer?.types?.includes('Files') === true;

function inputMarkup({ field, label, type = 'text', placeholder = '', autocomplete = 'off' }, value) {
  const id = `sig-${field}`;
  return html`<div class="field"><label class="field-label" for="${id}">${label}</label><input class="text-field" id="${id}" type="${type}" data-field="${field}" maxlength="${TEXT_LIMITS[field] ?? 300}" autocomplete="${autocomplete}" placeholder="${placeholder}" value="${value ?? ''}"></div>`;
}

/**
 * Opens the designer.
 * @param {{design?: object, seed?: {person?: string, email?: string}, onUse?: (markup: string) => void}} options
 *   `design` edits a saved design; otherwise a new one starts from `seed`. With `onUse` the dialog offers "Use this signature".
 * @returns {Promise<object|null>} the design that was saved, or null when the dialog was closed without saving
 */
export function openSignatureDesigner({ design, seed, onUse }) {
  return new Promise((resolve) => {
    const pictures = signatureImagesEnabled();
    // The form's own copy: what was typed, before it is cleaned. It becomes a design through normalizeDesign().
    const draft = structuredClone(design ?? emptyDesign(seed));
    let timer = 0;
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(value);
    };
    const current = () => normalizeDesign(draft) ?? draft;

    const picturesMarkup = () => {
      if (!pictures) {
        return html`<p class="field-hint">Pictures cannot be saved on this server yet. The server needs SIGNATURE_IMAGE_PATH set to a folder on its data volume (see "Signature images" in docs/reference.md). Your details, colours and the network icons work without it.</p>`;
      }
      return html`<p class="field-hint">Choose a PNG, JPEG, WebP or GIF, or drop one on its row. It is shrunk here and kept on this server at a public address, so the people you write to can see it.</p>
        ${reachableByRecipients(signatureOrigin()) ? '' : html`<div class="notice warn" role="note"><span>Your signature will load its pictures from ${signatureOrigin()}. That is not a public https address, so other people's mail programs may not show them. Open Astral Mail at its public https address, or set PUBLIC_URL on the server.</span></div>`}
        ${PICTURES.map(({ kind, label, hint }) => {
          const image = draft.images[kind];
          return html`<div class="sig-picture" data-picture="${kind}">
            <span class="sig-thumb">${image ? html`<img src="${image.path}" alt="" width="40" height="40">` : html`<span data-icon="image"></span>`}</span>
            <div class="sig-picture-text"><b>${label}</b><small>${hint}</small><small class="field-error" role="alert" data-picture-error="${kind}" hidden></small></div>
            <div class="sig-picture-actions"><button type="button" class="btn small" data-upload="${kind}">${image ? 'Replace' : 'Upload'}</button>${image ? html`<button type="button" class="btn small" data-remove="${kind}" aria-label="Remove ${label.toLowerCase()}">Remove</button>` : ''}<input type="file" accept="${PICTURE_TYPES.join(',')}" hidden data-file="${kind}"></div>
          </div>`;
        })}`;
    };

    const accentMarkup = () => html`<div class="sig-accents" role="radiogroup" aria-label="Accent colour">${ACCENTS.map((colour) => html`<label class="sig-accent" title="${colour}"><input type="radio" name="sig-accent" value="${colour}" ${draft.accent === colour ? 'checked' : ''}><span style="background:${colour}"></span></label>`)}<label class="sig-accent sig-accent-custom" title="Pick a colour"><input type="color" data-accent-custom value="${draft.accent}"><span data-icon="plus"></span></label></div>`;

    const body = html`<div class="sig-designer">
      <div class="sig-form">
        <fieldset class="sig-group"><legend>Your details</legend>${DETAILS.map((spec) => inputMarkup(spec, draft[spec.field]))}</fieldset>
        <fieldset class="sig-group"><legend>Pictures</legend><div data-pictures>${picturesMarkup()}</div></fieldset>
        <fieldset class="sig-group"><legend>Networks</legend><p class="field-hint">Paste the address of each profile. Only those you fill in are shown.</p>${SOCIALS.map((network) => html`<div class="field"><label class="field-label" for="sig-social-${network.id}">${network.label}</label><input class="text-field" id="sig-social-${network.id}" type="text" data-social="${network.id}" maxlength="300" autocomplete="off" placeholder="https://" value="${draft.social[network.id] ?? ''}"></div>`)}</fieldset>
        <fieldset class="sig-group"><legend>Extras</legend>${EXTRAS.map((spec) => inputMarkup(spec, draft[spec.field]))}
          <div class="field"><label class="field-label" for="sig-disclaimer">Disclaimer</label><textarea class="text-field" id="sig-disclaimer" rows="3" data-field="disclaimer" maxlength="${TEXT_LIMITS.disclaimer}">${draft.disclaimer}</textarea></div></fieldset>
        <fieldset class="sig-group"><legend>Colour and name</legend><div data-accents>${accentMarkup()}</div>
          <div class="field"><label class="field-label" for="sig-label">Name of this design</label><input class="text-field" id="sig-label" type="text" data-field="label" maxlength="${MAX_LABEL_LENGTH}" autocomplete="off" value="${draft.label}"></div></fieldset>
      </div>
      <div class="sig-side">
        <div class="sig-preview" data-preview aria-label="Preview of your signature"></div>
        <div class="sig-gallery" role="radiogroup" aria-label="Template">${TEMPLATES.map((template) => html`<label class="sig-card"><input type="radio" name="sig-template" value="${template.id}" ${draft.template === template.id ? 'checked' : ''}><span class="sig-card-preview" data-card="${template.id}" aria-hidden="true"></span><b>${template.label}</b><small>${template.note}</small></label>`)}</div>
        <p class="field-hint">Mail programs that block pictures show your name and details as text, and the pictures' descriptions in their place.</p>
      </div>
    </div>`;

    /** Saves the design, or throws what is wrong with it (the dialog shows the message). */
    const save = () => {
      const result = current();
      const saved = loadDesigns();
      const problem = designProblem(result, saved);
      if (problem) throw new Error(problem);
      saveDesigns(upsertDesign(saved, result));
      return result;
    };
    const actions = [{ label: 'Cancel', onClick: () => finish(null) }];
    if (onUse) {
      actions.push({ label: 'Save design', onClick: () => finish(save()) });
      actions.push({
        label: 'Use this signature',
        kind: 'primary',
        onClick() {
          const result = save();
          onUse(cleanSignatureHtml(buildSignature(result, signatureOrigin())));
          finish(result);
        },
      });
    } else {
      actions.push({ label: 'Save design', kind: 'primary', onClick: () => finish(save()) });
    }
    const modal = openModal({
      title: design ? 'Edit signature design' : 'Design a signature',
      size: 'wide',
      body,
      actions,
      onClose: () => finish(null),
    });
    const host = $('.sig-designer', modal.root);
    iconize(host);

    const drawPreview = () => {
      const signature = current();
      const markup = cleanSignatureHtml(buildSignature(signature, previewOrigin()));
      $('[data-preview]', host).innerHTML = markup;
      for (const card of $$('[data-card]', host)) card.innerHTML = cleanSignatureHtml(buildSignature({ ...signature, template: card.dataset.card }, previewOrigin()));
    };
    const schedulePreview = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(drawPreview, PREVIEW_DELAY_MS);
    };
    drawPreview();

    const showPictureError = (kind, message) => {
      const line = $(`[data-picture-error="${kind}"]`, host);
      if (!line) return;
      line.textContent = message;
      line.hidden = message === '';
    };
    const redrawPictures = () => {
      render($('[data-pictures]', host), picturesMarkup());
      iconize($('[data-pictures]', host));
      drawPreview();
    };

    on(host, 'input', '[data-field]', (_event, input) => {
      draft[input.dataset.field] = input.value;
      schedulePreview();
    });
    on(host, 'input', '[data-social]', (_event, input) => {
      draft.social[input.dataset.social] = input.value;
      schedulePreview();
    });
    on(host, 'change', 'input[name="sig-template"]', (_event, input) => {
      draft.template = input.value;
      drawPreview();
    });
    const setAccent = (colour) => {
      draft.accent = colour;
      drawPreview();
    };
    on(host, 'change', 'input[name="sig-accent"]', (_event, input) => {
      setAccent(input.value);
      $('[data-accent-custom]', host).value = input.value;
    });
    on(host, 'input', '[data-accent-custom]', (_event, input) => {
      for (const radio of $$('input[name="sig-accent"]', host)) radio.checked = radio.value === input.value;
      setAccent(input.value);
    });
    on(host, 'click', '[data-upload]', (_event, button) => $(`[data-file="${button.dataset.upload}"]`, host).click());
    on(host, 'click', '[data-remove]', (_event, button) => {
      delete draft.images[button.dataset.remove];
      redrawPictures();
    });
    /** Shrinks and uploads a picture for `kind` and shows it, or shows why it could not be used. */
    let busy = false;
    const addPicture = async (kind, file) => {
      if (busy) return;
      busy = true;
      const actions = $(`[data-picture="${kind}"] .sig-picture-actions`, host);
      actions?.setAttribute('aria-busy', 'true');
      for (const button of $$('[data-upload], [data-remove]', host)) button.disabled = true;
      showPictureError(kind, '');
      try {
        draft.images[kind] = await uploadSignatureImage(file, kind);
        busy = false;
        redrawPictures();
      } catch (error) {
        busy = false;
        for (const button of $$('[data-upload], [data-remove]', host)) button.disabled = false;
        actions?.removeAttribute('aria-busy');
        showPictureError(kind, error instanceof Error ? error.message : 'The picture could not be uploaded.');
      }
    };
    on(host, 'change', '[data-file]', (_event, input) => {
      const [file] = input.files;
      const { file: kind } = input.dataset;
      input.value = '';
      if (file) void addPicture(kind, file);
    });
    on(host, 'dragover', '[data-picture]', (event, row) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      row.classList.add('is-dragging');
    });
    on(host, 'dragleave', '[data-picture]', (event, row) => {
      if (!row.contains(event.relatedTarget)) row.classList.remove('is-dragging');
    });
    on(host, 'drop', '[data-picture]', (event, row) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      row.classList.remove('is-dragging');
      const [file] = event.dataTransfer.files;
      if (file) void addPicture(row.dataset.picture, file);
    });
    // A file dropped anywhere else in the dialog must not make the browser open it and leave the page.
    for (const type of ['dragover', 'drop']) {
      modal.root.addEventListener(type, (event) => {
        if (hasFiles(event)) event.preventDefault();
      });
    }

    $('[data-field="person"]', host)?.focus();
  });
}
