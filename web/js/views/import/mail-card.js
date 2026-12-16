/**
 * The mail card of Settings > Import: choose where the mail is now, say how to sign in there, check the connection, pick the
 * folders and options, start. The form keeps its values when a check fails; anything that changes the connection after a
 * successful check throws that check away, so Start always acts on a check of exactly what is typed.
 */
import { request } from '../../core/api.js';
import { $, html, on, render } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { errorMessage, toast } from '../../core/ui.js';
import { monogram } from './job-card.js';
import { startImport } from './job-store.js';
import { formatNumber } from './job-model.js';
import { AGE_CHOICES, connectionBody, defaultCopy, emptyFields, missingField, portAfterSecurity, sameConnection, selectionText, startBody } from './mail-model.js';

const PRESETS_URL = '/api/import/mail/presets';
const CHECK_URL = '/api/import/mail/check';

const FIELD_IDS = { username: 'importMailUser', password: 'importMailPassword', host: 'importMailHost', port: 'importMailPort', security: 'importMailSecurity' };
/** Lists longer than this scroll inside their own box; shorter ones show every row. */
const LONG_LIST = 12;

function providerButton(preset, selected) {
  return html`<button type="button" class="import-provider" data-import-provider="${preset.id}" aria-pressed="${selected}" ${preset.available ? '' : html`disabled aria-describedby="importUnavailable-${preset.id}"`}>
    ${monogram(preset.id, preset.name)}
    <span class="import-provider-name">${preset.name}</span>
    ${preset.available ? '' : html`<small>Not available</small>`}
  </button>`;
}

/** The full reason a provider cannot be used, shown once under the choices and tied to its disabled tile. */
function unavailableMarkup(preset) {
  return html`<p class="import-note import-unavailable" id="importUnavailable-${preset.id}"><b>${preset.name}:</b> ${preset.unavailableReason}</p>`;
}

/** Says what a continued import does, with the way back to a normal one. */
function sinceMarkup(since) {
  const date = new Date(since.startedAt).toLocaleDateString(undefined, { dateStyle: 'medium' });
  return html`<div class="import-note import-since" data-import-since>
    <p><b>Only new mail.</b> Mail that arrived since your earlier import began (${date}) is looked at; older mail is not, so older mail you deleted here is not brought back. Anything already in your mailbox is skipped, so nothing is copied twice. Folders you skipped before are not caught up.</p>
    <button type="button" class="btn small ghost" data-import-since-clear>Copy everything instead</button>
  </div>`;
}

function guideMarkup(preset) {
  const links = preset.links.filter((link) => link.url.startsWith('https://'));
  return html`
    ${preset.steps.length > 0 ? html`<h4 class="import-step">At ${preset.name}</h4><ol class="import-steps">${preset.steps.map((step) => html`<li>${step}</li>`)}</ol>` : ''}
    ${preset.notes.length > 0 ? html`<ul class="import-notes-list">${preset.notes.map((note) => html`<li>${note}</li>`)}</ul>` : ''}
    ${links.length > 0 ? html`<p class="import-links">${links.map((link) => html`<a class="inline-link" href="${link.url}" target="_blank" rel="noopener noreferrer">${link.label}<span data-icon="external-link"></span></a>`)}</p>` : ''}`;
}

function fieldsMarkup(preset, fields) {
  const custom = preset.id === 'custom';
  return html`
    <h4 class="import-step">Sign in to ${preset.name}</h4>
    <div class="import-fields">
      ${custom ? html`<div class="import-custom">
        <div class="field import-host"><label class="field-label" for="${FIELD_IDS.host}">Mail server (IMAP)</label><input class="text-field" id="${FIELD_IDS.host}" data-field="host" type="text" inputmode="url" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="imap.example.com" value="${fields.host}"></div>
        <div class="field"><label class="field-label" for="${FIELD_IDS.security}">Security</label><select class="text-field" id="${FIELD_IDS.security}" data-field="security"><option value="ssl" ${fields.security === 'ssl' ? 'selected' : ''}>SSL/TLS</option><option value="starttls" ${fields.security === 'starttls' ? 'selected' : ''}>STARTTLS</option></select></div>
        <div class="field"><label class="field-label" for="${FIELD_IDS.port}">Port</label><input class="text-field" id="${FIELD_IDS.port}" data-field="port" type="text" inputmode="numeric" autocomplete="off" spellcheck="false" placeholder="993" value="${fields.port}"></div>
      </div>` : ''}
      <div class="field"><label class="field-label" for="${FIELD_IDS.username}">${preset.usernameLabel}</label><input class="text-field" id="${FIELD_IDS.username}" data-field="username" type="text" autocomplete="off" spellcheck="false" autocapitalize="off" value="${fields.username}"></div>
      <div class="field"><label class="field-label" for="${FIELD_IDS.password}">${preset.passwordLabel}</label><input class="text-field" id="${FIELD_IDS.password}" data-field="password" type="password" autocomplete="off" spellcheck="false" autocapitalize="off" value="${fields.password}"></div>
    </div>
    <p class="import-note">This app does not store the password. It is handed to the sync job in mailcow, which needs it to sign in to ${preset.name}.</p>`;
}

function checkMarkup(state) {
  const { check } = state;
  return html`
    <div class="list-actions start import-check">
      <button type="button" class="btn small ${check.status === 'ok' ? '' : 'primary'}" data-import-check ${check.status === 'busy' ? 'disabled aria-busy="true"' : ''}>${check.status === 'busy' ? 'Checking...' : check.status === 'ok' ? 'Check again' : 'Check connection'}</button>
    </div>
    <p class="import-result ${check.status === 'error' ? 'is-error' : check.status === 'ok' ? 'is-ok' : ''}" role="${check.status === 'error' ? 'alert' : 'status'}" data-import-result>${
      check.status === 'error' ? check.message : check.status === 'ok' ? `Connected. Found ${formatNumber(state.totalMessages)} ${state.totalMessages === 1 ? 'message' : 'messages'} in ${formatNumber(state.folders.length)} ${state.folders.length === 1 ? 'folder' : 'folders'}.` : check.status === 'busy' ? 'Signing in and counting your mail. This can take a moment.' : ''
    }</p>`;
}

function folderRow(folder, checked) {
  return html`<li><label class="import-folder">
    <input type="checkbox" data-import-folder value="${folder.path}" ${checked ? 'checked' : ''}>
    <span class="import-folder-main"><span class="import-folder-name">${folder.name}</span>${folder.skip && folder.skipReason ? html`<small>${folder.skipReason}</small>` : ''}</span>
    <span class="import-folder-count">${formatNumber(folder.messages)}</span>
  </label></li>`;
}

function optionsMarkup(state) {
  if (state.check.status !== 'ok') return html``;
  const none = state.copy.size === 0;
  return html`
    <h4 class="import-step">Choose what to copy</h4>
    <ul class="import-folders ${state.folders.length > LONG_LIST ? 'is-long' : ''}">${state.folders.map((folder) => folderRow(folder, state.copy.has(folder.path)))}</ul>
    ${state.folders.length > LONG_LIST ? html`<p class="import-note">${formatNumber(state.folders.length)} folders. Scroll the list to see all of them.</p>` : ''}
    <p class="import-selected" data-import-selected>${selectionText(state.folders, state.copy, state.since !== null)}</p>
    <h4 class="import-step">Options</h4>
    ${state.since === null
      ? html`<div class="field import-age"><label class="field-label" for="importMaxAge">Only copy mail from the last</label>
      <select class="text-field" id="importMaxAge">${AGE_CHOICES.map((choice) => html`<option value="${choice.value}" ${state.maxAge === choice.value ? 'selected' : ''}>${choice.label}</option>`)}</select></div>`
      : ''}
    <div class="settings-row import-remove"><div><b><label for="importRemoveWhenDone">Remove the saved connection when the import finishes</label></b><p>mailcow keeps the password for the other account inside the sync job until that job is deleted. This app never stores it. With this on, the job is deleted as soon as the copy ends.</p></div><input type="checkbox" class="switch" id="importRemoveWhenDone" ${state.removeWhenDone ? 'checked' : ''}></div>
    <p class="import-result is-error" role="alert" data-import-start-error>${state.startError}</p>
    <div class="list-actions start"><button type="button" class="btn primary" data-import-start ${none || state.starting ? 'disabled' : ''} ${state.starting ? 'aria-busy="true"' : ''}>${state.starting ? 'Starting...' : 'Start import'}</button></div>`;
}

/**
 * @param {HTMLElement} root
 * @param {{onStarted: () => void}} options
 * @returns {{unmount: () => void, continueFrom: (job: {id: string, provider: string, account: string, startedAt: number}) => void}}
 */
export function mountMailCard(root, { onStarted }) {
  const state = {
    presets: null, loadError: '', preset: null, fields: emptyFields(),
    check: { status: 'idle' }, checked: null, folders: [], totalMessages: 0, copy: new Set(),
    maxAge: '', removeWhenDone: true, starting: false, startError: '', since: null,
  };
  let disposed = false;

  render(root, html`
    <div class="import-card-head"><span class="import-card-icon"><span data-icon="mail"></span></span><div><h3>Mail</h3><p>Copy your mail from another provider into this account. Your messages stay where they are; this makes a copy.</p></div></div>
    <div data-region="presets"></div>
    <div data-region="form"></div>
    <div data-region="check"></div>
    <div data-region="options"></div>`);
  const region = (name) => $(`[data-region="${name}"]`, root);

  const paintPresets = () => {
    if (state.presets === null) {
      render(region('presets'), state.loadError === ''
        ? html`<p class="import-result" role="status">Loading providers...</p>`
        : html`<p class="import-result is-error" role="alert">${state.loadError}</p><div class="list-actions start"><button type="button" class="btn small" data-import-retry>Try again</button></div>`);
      return;
    }
    render(region('presets'), html`<h4 class="import-step">Where is your mail now?</h4><div class="import-providers">${state.presets.map((preset) => providerButton(preset, state.preset?.id === preset.id))}</div>${state.presets.filter((preset) => !preset.available).map(unavailableMarkup)}`);
  };
  const paintForm = () => {
    render(region('form'), state.preset === null ? html`` : html`${state.since === null ? '' : sinceMarkup(state.since)}${guideMarkup(state.preset)}${fieldsMarkup(state.preset, state.fields)}`);
    iconize(region('form'));
  };
  const paintCheck = () => {
    render(region('check'), state.preset === null ? html`` : checkMarkup(state));
  };
  const paintOptions = () => {
    render(region('options'), state.preset === null ? html`` : optionsMarkup(state));
  };
  const paintAll = () => {
    paintPresets();
    paintForm();
    paintCheck();
    paintOptions();
    iconize(root);
  };

  const current = () => (state.preset === null ? null : connectionBody(state.preset, state.fields));
  const discardCheck = () => {
    state.check = { status: 'idle' };
    state.checked = null;
    state.folders = [];
    state.copy = new Set();
    state.startError = '';
  };

  const loadPresets = async () => {
    state.loadError = '';
    paintPresets();
    try {
      const { presets } = await request(PRESETS_URL);
      if (disposed) return;
      state.presets = presets;
    } catch (error) {
      if (disposed) return;
      state.loadError = errorMessage(error);
    }
    paintPresets();
    iconize(root);
  };

  const check = async () => {
    const problem = missingField(state.preset, state.fields);
    if (problem !== null) {
      state.check = { status: 'error', message: problem };
      paintCheck();
      return;
    }
    const body = current();
    state.check = { status: 'busy' };
    paintCheck();
    paintOptions();
    let outcome;
    try {
      const answer = await request(CHECK_URL, { method: 'POST', json: body });
      outcome = { status: 'ok', answer };
    } catch (error) {
      outcome = { status: 'error', message: errorMessage(error) };
    }
    if (disposed) return;
    if (!sameConnection(body, current())) {
      discardCheck();
    } else if (outcome.status === 'ok') {
      discardCheck();
      state.check = { status: 'ok' };
      state.checked = body;
      state.folders = outcome.answer.folders;
      state.totalMessages = outcome.answer.totalMessages;
      state.copy = defaultCopy(state.folders);
    } else {
      state.check = { status: 'error', message: outcome.message };
    }
    paintCheck();
    paintOptions();
  };

  const start = async () => {
    if (!sameConnection(state.checked, current()) || state.copy.size === 0) return;
    state.starting = true;
    state.startError = '';
    paintOptions();
    try {
      await startImport(startBody(state.checked, state.folders, state.copy, state.maxAge, state.removeWhenDone, state.since?.id ?? null));
    } catch (error) {
      if (disposed) return;
      state.starting = false;
      state.startError = errorMessage(error);
      paintOptions();
      return;
    }
    if (disposed) return;
    toast('Import started. You can leave this page; it keeps going.');
    state.starting = false;
    state.preset = null;
    state.fields = emptyFields();
    state.maxAge = '';
    state.since = null;
    state.removeWhenDone = true;
    discardCheck();
    paintAll();
    onStarted();
  };

  const offs = [
    on(root, 'click', '[data-import-provider]', (_event, button) => {
      const preset = state.presets?.find((entry) => entry.id === button.dataset.importProvider);
      if (!preset || !preset.available || state.preset?.id === preset.id) return;
      state.preset = preset;
      state.since = null;
      state.fields = emptyFields();
      discardCheck();
      paintAll();
      $('#importMailUser', root)?.focus();
    }),
    on(root, 'click', '[data-import-since-clear]', () => {
      state.since = null;
      discardCheck();
      paintAll();
    }),
    on(root, 'click', '[data-import-retry]', () => {
      void loadPresets();
    }),
    on(root, 'click', '[data-import-check]', () => {
      void check();
    }),
    on(root, 'click', '[data-import-start]', () => {
      void start();
    }),
    on(root, 'input', '[data-field]', (_event, input) => {
      state.fields[input.dataset.field] = input.value;
      if (state.check.status === 'ok' || state.check.status === 'error') {
        discardCheck();
        paintCheck();
        paintOptions();
      }
    }),
    on(root, 'change', '[data-field="security"]', (_event, select) => {
      state.fields.port = portAfterSecurity(state.fields.port, select.value);
      $('#importMailPort', root).value = state.fields.port;
    }),
    on(root, 'change', '[data-import-folder]', (_event, box) => {
      if (box.checked) state.copy.add(box.value);
      else state.copy.delete(box.value);
      $('[data-import-selected]', root).textContent = selectionText(state.folders, state.copy, state.since !== null);
      $('[data-import-start]', root).disabled = state.copy.size === 0;
    }),
    on(root, 'change', '#importMaxAge', (_event, select) => {
      state.maxAge = select.value;
    }),
    on(root, 'change', '#importRemoveWhenDone', (_event, box) => {
      state.removeWhenDone = box.checked;
    }),
  ];

  /** Opens the form to bring over only the mail that arrived since an earlier, finished import. The password is asked for again: it is never kept. */
  const continueFrom = (job) => {
    const preset = state.presets?.find((entry) => entry.id === job.provider);
    if (!preset?.available) {
      toast('That provider cannot be imported again from here.', 'error');
      return;
    }
    state.preset = preset;
    state.fields = { ...emptyFields(), username: job.account };
    state.since = { id: job.id, startedAt: job.startedAt };
    state.maxAge = '';
    discardCheck();
    paintAll();
    root.scrollIntoView({ block: 'start' });
    $('#importMailPassword', root)?.focus();
  };

  paintAll();
  void loadPresets();
  return {
    unmount: () => {
      disposed = true;
      for (const off of offs) off();
    },
    continueFrom,
  };
}
