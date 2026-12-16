/**
 * "Create filter from this message" dialog. It saves through the same path as Settings > Filters: the new filter is
 * appended to defaults.SOGoSieveFilters and the complete defaults and settings go to POST Preferences/save, which makes
 * SOGo regenerate the Sieve script (UIxPreferences.m saveAction, SOGoSieveManager.m). Server flags and Sieve
 * capabilities come from the Settings store (settings/store.js), so a server without Sieve filters offers nothing.
 */
import { sogo } from '../../core/api.js';
import { $, html, on, render } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { savePreferences } from '../../core/prefs.js';
import { href } from '../../core/router.js';
import { errorMessage, openModal, toast } from '../../core/ui.js';
import { applyFilters, buildFiltersModel, flattenMailboxes, methodChoices } from '../settings/model/filters.js';
import { buildSavePayload, describeSaveError } from '../settings/model/save.js';
import { loadStore } from '../settings/store.js';
import { parseLabels } from './messages.js';
import { buildFilter, emptyForm, formProblem, seedForm, settleForm, summarize } from './quick-filter.js';

let supported = null;
let loading = null;

/** True or false once known, null while unknown. Menus use it to hide the entry on servers without Sieve filters. */
export const sieveSupport = () => supported;

/** Finds out (once) whether the server enables Sieve filters for this account. */
export function checkSieveSupport() {
  loading ??= loadStore().then(
    (store) => {
      supported = Boolean(store.info.features.sieve);
      return store;
    },
    () => {
      loading = null;
      return null;
    },
  );
  return loading.then((store) => (store ? supported : null));
}

export const filtersHref = () => href('settings', 'filters');

function paint(host, form, parts, names) {
  for (const control of host.querySelectorAll('[data-field]')) {
    const key = control.dataset.field;
    if (control.type === 'checkbox') control.checked = Boolean(form[key]);
    else if (control.value !== form[key]) control.value = form[key];
    if (form.discard && ['move', 'markRead', 'star', 'label', 'forward'].includes(key)) control.disabled = true;
    else control.disabled = false;
  }
  const folderName = names.folders.get(form.move) ?? '';
  const labelName = names.labels.get(form.label) ?? '';
  parts.summary.textContent = summarize(form, { folderName, labelName });
}

/**
 * @param {{from?: string, subject?: string}} message
 * @param {{only?: 'from'|'subject', label?: string}} [options] `only` starts with just the sender or just the subject filled
 * in; `label` (an empty string for none yet) opens the dialog as "Label incoming mail" with that label chosen
 */
export async function openQuickFilter(message, options = {}) {
  let store;
  let boxes;
  try {
    store = (await loading) ?? (await loadStore());
    await Promise.all([store.refreshPrefs(), store.refreshSieve()]);
    boxes = flattenMailboxes((await sogo.get(['Mail', 0, 'viewAll']))?.mailboxes);
  } catch (error) {
    toast(`Filters could not be loaded. ${errorMessage(error)}`, 'error');
    return;
  }
  const { info } = store;
  const methods = new Set(methodChoices(info.sieveCapabilities, info.features).map((method) => method.value));
  const labels = parseLabels(store.prefs.defaults.SOGoMailLabelsColors);
  const names = { folders: new Map(boxes.map((box) => [box.value, box.label.replaceAll('\u00a0', '').trim()])), labels: new Map(labels.map((label) => [label.id, label.name])) };
  let form = { ...emptyForm(), ...seedForm(message, options) };
  let consent = !store.sieveExternal;
  const field = (name, label, placeholder, type = 'text') => html`<div class="field"><label class="field-label" for="qf-${name}">${label}</label><input class="text-field" id="qf-${name}" type="${type}" data-field="${name}" placeholder="${placeholder}" autocomplete="off"></div>`;
  const check = (name, label) => html`<label class="inline-check"><input type="checkbox" data-field="${name}"> ${label}</label>`;
  const body = html`<div class="quick-filter"><div data-form>
    ${store.sieveExternal ? html`<div class="notice warn" role="note"><div><b>An external Sieve script is active.</b><p>Saving this filter lets SOGo manage your filters and replaces that script.</p></div></div><label class="inline-check"><input type="checkbox" data-consent> I want SOGo to handle my filters</label>` : ''}
    <div class="qf-columns">
    <fieldset class="qf-group"><legend>When a message</legend>
      ${field('from', 'Is from', 'Address or name')}
      ${field('to', 'Is sent to', 'Address or name')}
      ${field('subject', 'Has a subject containing', 'Words in the subject')}
      ${check('attachment', 'Has an attachment')}
    </fieldset>
    <fieldset class="qf-group"><legend>Do this</legend>
      ${methods.has('fileinto') && boxes.length > 0 ? html`<div class="field"><label class="field-label" for="qf-move">Move it to</label><select class="text-field" id="qf-move" data-field="move"><option value="">Leave it where it is</option>${boxes.map((box) => html`<option value="${box.value}">${box.label}</option>`)}</select></div>` : ''}
      ${methods.has('addflag') ? html`${check('markRead', 'Mark it as read')}${check('star', 'Star it')}${labels.length > 0 ? html`<div class="field"><label class="field-label" for="qf-label">Add a label</label><select class="text-field" id="qf-label" data-field="label"><option value="">No label</option>${labels.map((label) => html`<option value="${label.id}">${label.name}</option>`)}</select></div>` : ''}` : ''}
      ${methods.has('redirect') ? field('forward', 'Forward it to', 'Email address', 'email') : ''}
      ${check('discard', 'Delete it')}
      ${check('stop', 'Skip the filters after this one')}
    </fieldset>
    </div>
    <p class="qf-summary" role="status" aria-live="polite" data-summary></p>
    <div class="field"><label class="field-label" for="qf-name">Filter name</label><input class="text-field" id="qf-name" data-field="name" placeholder="Named after the first condition" autocomplete="off" maxlength="80"></div>
    </div>
    <div class="qf-done" data-done hidden></div>
  </div>`;
  const dialog = openModal({
    title: options.label === undefined ? 'Create filter' : 'Label incoming mail',
    size: 'wide',
    body,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Create filter',
        kind: 'primary',
        async onClick() {
          if (!consent) throw new Error('Tick the box to let SOGo handle your filters.');
          const problem = formProblem(form, info);
          if (problem) throw new Error(problem);
          const filter = buildFilter(form);
          const payload = buildSavePayload(store.prefs, (defaults) => {
            const model = buildFiltersModel(defaults);
            model.filters.push(filter);
            applyFilters(defaults, model);
          }, { hasActiveExternalSieveScripts: info.features.mail ? false : undefined });
          try {
            await savePreferences(payload);
          } catch (error) {
            throw new Error(describeSaveError(error), { cause: error });
          }
          toast('Filter created');
          const done = $('[data-done]', dialog.form);
          render(done, html`<p><b>${filter.name}</b> is on. ${summarize(form, { folderName: names.folders.get(form.move) ?? '', labelName: names.labels.get(form.label) ?? '' })}</p><a class="btn small" href="${filtersHref()}" data-close-dialog>Open Filters in Settings</a>`);
          iconize(done);
          $('[data-form]', dialog.form).hidden = true;
          done.hidden = false;
          const buttons = dialog.form.querySelectorAll('.form-actions button');
          buttons[0].textContent = 'Done';
          buttons[1].hidden = true;
          return false;
        },
      },
    ],
  });
  const parts = { summary: $('[data-summary]', dialog.form) };
  const sync = () => paint(dialog.form, form, parts, names);
  const read = (control) => (control.type === 'checkbox' ? control.checked : control.value);
  dialog.form.addEventListener('input', (event) => {
    const control = event.target;
    if (!(control instanceof HTMLInputElement || control instanceof HTMLSelectElement) || !control.dataset.field) return;
    form = { ...form, [control.dataset.field]: read(control) };
    if (control.dataset.field === 'discard') form = settleForm(form);
    sync();
  });
  on(dialog.form, 'change', '[data-consent]', (event, control) => {
    consent = control.checked;
  });
  on(dialog.form, 'click', '[data-close-dialog]', () => dialog.close());
  sync();
  iconize(dialog.form);
  if (options.label !== undefined && form.label === '') $('#qf-label', dialog.form)?.focus();
}
