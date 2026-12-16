/** Snippets in the composer: the button and popover that insert one, and the dialog that manages them. */
import { $, html, on, render } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { openModal } from '../../core/ui.js';
import { sanitizeHtml } from './editor.js';
import { mountPopoverButton } from './popover.js';
import { MAX_BODY_BYTES, MAX_NAME_LENGTH, MAX_SNIPPETS, MAX_SUBJECT_LENGTH, insertionFor, loadSnippets, removeSnippet, saveSnippets, snippetPreview, upsertSnippet, validateSnippet } from './snippets.js';

/**
 * Opens the snippet manager: a list with edit and delete, and a form for one snippet, both inside one dialog.
 */
function openSnippetManager() {
  let snippets = loadSnippets();
  let editing = null;
  let confirming = '';
  let error = '';
  const dialog = openModal({ title: 'Manage snippets', size: 'wide', body: html`<div id="snippetHost"></div>`, actions: [{ label: 'Close' }] });
  const host = $('#snippetHost', dialog.root);

  function drawList() {
    render(host, html`<div class="snippet-manager">
      <div class="snippet-manager-head"><p class="field-hint">${snippets.length} of ${MAX_SNIPPETS} snippets. They are saved with your account and follow you to other devices.</p><button type="button" class="btn small primary" data-snippet-new ${snippets.length >= MAX_SNIPPETS ? 'disabled' : ''}>New snippet</button></div>
      ${snippets.length === 0
        ? html`<div class="snippet-empty"><b>No snippets yet</b><p>Save the replies you write again and again, then insert them from the composer.</p></div>`
        : html`<ul class="snippet-list">${snippets.map((snippet) => html`<li class="snippet-item"><div class="snippet-text"><b>${snippet.name}</b><span>${snippetPreview(snippet)}</span></div><div class="snippet-actions">
          <button type="button" class="btn small" data-snippet-edit="${snippet.id}" aria-label="Edit ${snippet.name}">Edit</button>
          ${confirming === snippet.id
            ? html`<button type="button" class="btn small danger" data-snippet-delete="${snippet.id}" aria-label="Confirm deleting ${snippet.name}">Delete it</button>`
            : html`<button type="button" class="btn small" data-snippet-ask="${snippet.id}" aria-label="Delete ${snippet.name}">Delete</button>`}
        </div></li>`)}</ul>`}
    </div>`);
    const focusTarget = confirming ? $(`[data-snippet-delete="${confirming}"]`, host) : null;
    focusTarget?.focus();
  }

  function drawForm() {
    const item = editing;
    render(host, html`<div class="snippet-form">
      <div class="field-row">
        <div><label class="field-label" for="snippetName">Name</label><input id="snippetName" class="text-field" type="text" maxlength="${MAX_NAME_LENGTH}" value="${item.name}" autocomplete="off" required></div>
        <div><label class="field-label" for="snippetSubject">Subject (optional)</label><input id="snippetSubject" class="text-field" type="text" maxlength="${MAX_SUBJECT_LENGTH}" value="${item.subject}" autocomplete="off"><span class="field-hint">Fills an empty subject when the snippet is inserted.</span></div>
      </div>
      <div><label class="field-label" for="snippetBody">Text</label><textarea id="snippetBody" class="text-field snippet-body" rows="9" spellcheck="true">${item.body}</textarea><span class="field-hint">Up to ${MAX_BODY_BYTES / 1024} KB.</span></div>
      <label class="inline-check"><input type="checkbox" id="snippetHtml" ${item.html ? 'checked' : ''}> The text is HTML (it is cleaned the same way as your messages)</label>
      <p class="snippet-error" id="snippetError" role="alert" ${error ? '' : 'hidden'}>${error}</p>
      <div class="snippet-form-actions"><button type="button" class="btn" data-snippet-cancel>Back to the list</button><button type="button" class="btn primary" data-snippet-save>Save snippet</button></div>
    </div>`);
    $('#snippetName', host).focus();
  }

  function draw() {
    if (editing) drawForm();
    else drawList();
    iconize(host);
  }

  function readForm() {
    return {
      id: editing.id,
      name: $('#snippetName', host).value,
      subject: $('#snippetSubject', host).value,
      body: $('#snippetBody', host).value,
      html: $('#snippetHtml', host).checked,
    };
  }

  function commit(next) {
    snippets = next;
    saveSnippets(next);
  }

  function save() {
    const input = readForm();
    const result = validateSnippet(input, snippets, { sanitize: sanitizeHtml });
    if (result.error) {
      error = result.error;
      editing = input;
      draw();
      $('#snippetError', host)?.scrollIntoView({ block: 'nearest' });
      return;
    }
    error = '';
    editing = null;
    commit(upsertSnippet(snippets, result.snippet));
    draw();
  }

  dialog.form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (editing) save();
  });
  on(host, 'click', '[data-snippet-new]', () => {
    editing = { id: undefined, name: '', subject: '', body: '', html: false };
    error = '';
    draw();
  });
  on(host, 'click', '[data-snippet-edit]', (event, button) => {
    editing = snippets.find((entry) => entry.id === button.dataset.snippetEdit) ?? null;
    error = '';
    if (editing) draw();
  });
  on(host, 'click', '[data-snippet-ask]', (event, button) => {
    confirming = button.dataset.snippetAsk;
    draw();
  });
  on(host, 'click', '[data-snippet-delete]', (event, button) => {
    confirming = '';
    commit(removeSnippet(snippets, button.dataset.snippetDelete));
    draw();
  });
  on(host, 'click', '[data-snippet-cancel]', () => {
    editing = null;
    error = '';
    draw();
  });
  on(host, 'click', '[data-snippet-save]', save);
  draw();
}

/**
 * Wires the composer's Snippets button.
 * @param {{button: HTMLButtonElement, getEditor: () => {isHtml: boolean, insertContent: (content: string) => void}, getSubject: () => string, setSubject: (value: string) => void}} options
 * @returns {() => void} cleanup
 */
export function mountSnippets({ button, getEditor, getSubject, setSubject }) {
  let snippets = [];

  function insert(snippet) {
    const editor = getEditor();
    editor.insertContent(insertionFor(snippet, editor.isHtml));
    if (snippet.subject && getSubject().trim() === '') setSubject(snippet.subject);
  }

  return mountPopoverButton({
    button,
    id: 'snippetPopover',
    label: 'Snippets',
    className: 'snippet-popover',
    markup() {
      snippets = loadSnippets();
      return html`${snippets.length === 0
        ? html`<p class="snippet-popover-empty">No snippets yet. Save a reply you use often and insert it here.</p>`
        : snippets.map((snippet) => html`<button type="button" role="menuitem" class="snippet-choice" data-insert="${snippet.id}"><b>${snippet.name}</b><span>${snippetPreview(snippet)}</span></button>`)}
        <div class="menu-divider" role="separator"></div>
        <button type="button" role="menuitem" class="snippet-manage" data-manage-snippets><span data-icon="sliders"></span><span>Manage snippets</span></button>`;
    },
    onChoose(target) {
      const id = target.dataset.insert;
      if (id) {
        const snippet = snippets.find((entry) => entry.id === id);
        if (snippet) insert(snippet);
      } else if (target.matches('[data-manage-snippets]')) {
        openSnippetManager();
      }
    },
  });
}
