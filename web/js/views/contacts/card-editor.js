/**
 * The contact editor dialog. It offers every field SOGo's card editor has (UI/Templates/ContactsUI/UIxContactEditorTemplate.wox):
 * display name, first and last name, nickname, organization with extra units, title, role, categories, emails, screen name,
 * birthday, phones, URLs, postal addresses, custom values 1 to 4, notes, and removal of an S/MIME certificate.
 */
import { ApiError } from '../../core/api.js';
import { $, html, on, render } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { confirmDialog, openModal, toast } from '../../core/ui.js';
import {
  ADDRESS_TYPES,
  CUSTOM_FIELD_KEYS,
  EMAIL_TYPES,
  PHONE_TYPES,
  URL_TYPES,
  addCategory,
  buildCardPayload,
  categoryChoices,
  emptyAddress,
  setFieldValue,
  typeLabel,
  validateCard,
} from './card-form.js';
import { newCardId, saveCard } from './requests.js';

const HTTP_CONFLICT = 409;
const CUSTOM_LABELS = { 1: 'Custom value 1', 2: 'Custom value 2', 3: 'Custom value 3', 4: 'Custom value 4' };

function typeSelect(path, types, current, label) {
  const options = current === '' || types.includes(current) ? types : [...types, current];
  return html`<select class="text-field type-select" data-path="${path}" aria-label="${label}">${options.map((type) => html`<option value="${type}" ${type === current ? html`selected` : ''}>${typeLabel(type) || 'Type'}</option>`)}${current === '' ? html`<option value="" selected>Type</option>` : ''}</select>`;
}

function textField(errors, { path, label, value, type = 'text', placeholder = '', autocomplete = 'off', inputmode = '' }) {
  const id = `edit-${path.replaceAll('.', '-')}`;
  const error = errors[path];
  return html`<div><label class="field-label" for="${id}">${label}</label>
    <input id="${id}" class="text-field" type="${type}" data-path="${path}" value="${value}" placeholder="${placeholder}" autocomplete="${autocomplete}" ${inputmode ? html`inputmode="${inputmode}"` : ''} ${error ? html`aria-invalid="true" aria-describedby="${id}-error"` : ''}>
    ${error ? html`<span class="field-error" id="${id}-error">${error}</span>` : ''}</div>`;
}

function typedRows(list, key, { types, label, type, inputmode, errors }) {
  return list.map((entry, index) => {
    const path = `${key}.${index}.value`;
    const error = errors[`${key}.${index}`];
    return html`<div class="typed-row">
      ${typeSelect(`${key}.${index}.type`, types, entry.type, `${label} type`)}
      <input class="text-field" type="${type}" ${inputmode ? html`inputmode="${inputmode}"` : ''} data-path="${path}" value="${entry.value}" aria-label="${label}" autocomplete="off" ${error ? html`aria-invalid="true"` : ''}>
      <button type="button" class="icon-button" data-remove="${key}.${index}" aria-label="Remove ${label.toLowerCase()}"><span data-icon="x"></span></button>
      ${error ? html`<span class="field-error">${error}</span>` : ''}
    </div>`;
  });
}

function addressRow(address, index) {
  const at = (field) => `addresses.${index}.${field}`;
  const input = (field, label) => html`<div><label class="field-label" for="edit-addresses-${index}-${field}">${label}</label><input id="edit-addresses-${index}-${field}" class="text-field" type="text" data-path="${at(field)}" value="${address[field]}" autocomplete="off"></div>`;
  return html`<div class="address-block">
    <div class="address-head">${typeSelect(at('type'), ADDRESS_TYPES, address.type, 'Address type')}<button type="button" class="icon-button" data-remove="addresses.${index}" aria-label="Remove address"><span data-icon="x"></span></button></div>
    <div class="field-row">${input('street', 'Street')}${input('street2', 'Street (continued)')}</div>
    <div class="field-row">${input('postoffice', 'Post office box')}${input('locality', 'City')}</div>
    <div class="field-row">${input('region', 'Region')}${input('postalcode', 'Postal code')}${input('country', 'Country')}</div>
  </div>`;
}

function addButton(kind, label) {
  return html`<button type="button" class="btn small ghost" data-add="${kind}"><span data-icon="plus"></span> ${label}</button>`;
}

function formMarkup(form, ui, errors, choices) {
  const field = (spec) => textField(errors, spec);
  return html`<div class="editor-grid">
    ${field({ path: 'fullName', label: 'Display name', value: form.fullName, placeholder: 'e.g. Taylor Lee' })}
    <div class="field-row">
      ${field({ path: 'givenName', label: 'First name', value: form.givenName, autocomplete: 'given-name' })}
      ${field({ path: 'surname', label: 'Last name', value: form.surname, autocomplete: 'family-name' })}
      ${field({ path: 'nickname', label: 'Nickname', value: form.nickname, autocomplete: 'nickname' })}
    </div>
    <div class="field-row">
      ${field({ path: 'org', label: 'Organization', value: form.org, autocomplete: 'organization' })}
      ${field({ path: 'title', label: 'Title', value: form.title, autocomplete: 'organization-title' })}
      ${field({ path: 'role', label: 'Role', value: form.role })}
    </div>
    <section class="editor-section"><div class="editor-heading">Organization units</div>
      ${form.orgUnits.map((unit, index) => html`<div class="typed-row unit-row"><input class="text-field" type="text" data-path="orgUnits.${index}" value="${unit}" aria-label="Organization unit" autocomplete="off"><button type="button" class="icon-button" data-remove="orgUnits.${index}" aria-label="Remove organization unit"><span data-icon="x"></span></button></div>`)}
      ${addButton('unit', 'Add organization unit')}</section>
    <section class="editor-section"><div class="editor-heading">Categories</div>
      <div class="chip-row" role="group" aria-label="Categories">${choices.map((name) => {
        const on = form.categories.some((entry) => entry.toLowerCase() === name.toLowerCase());
        return html`<button type="button" class="filter-chip ${on ? 'active' : ''}" data-toggle-category="${name}" aria-pressed="${on}">${name}</button>`;
      })}</div>
      <div class="typed-row new-category"><input class="text-field" type="text" id="newCategory" aria-label="New category" placeholder="Add another category" autocomplete="off"><button type="button" class="btn small" data-add="category">Add</button></div></section>
    <section class="editor-section"><div class="editor-heading">Email</div>
      ${typedRows(form.emails, 'emails', { types: EMAIL_TYPES, label: 'Email address', type: 'email', inputmode: 'email', errors })}${addButton('email', 'Add email address')}</section>
    <section class="editor-section"><div class="editor-heading">Phone</div>
      ${typedRows(form.phones, 'phones', { types: PHONE_TYPES, label: 'Phone number', type: 'tel', inputmode: 'tel', errors })}${addButton('phone', 'Add phone number')}</section>
    <section class="editor-section"><div class="editor-heading">Web</div>
      ${typedRows(form.urls, 'urls', { types: URL_TYPES, label: 'URL', type: 'text', inputmode: 'url', errors })}${addButton('url', 'Add URL')}</section>
    <section class="editor-section"><div class="editor-heading">Addresses</div>
      ${form.addresses.map(addressRow)}${addButton('address', 'Add address')}</section>
    <section class="editor-section"><div class="editor-heading">More</div>
      <div class="field-row">
        ${form.screenName !== '' || ui.screenName ? field({ path: 'screenName', label: 'Screen name', value: form.screenName }) : addButton('screenname', 'Add screen name')}
        ${field({ path: 'birthday', label: 'Birthday', value: form.birthday, type: 'date', autocomplete: 'bday' })}
      </div>
      <div class="field-row">${CUSTOM_FIELD_KEYS.filter((key) => form.customFields[key] !== '' || ui.custom.includes(key)).map((key) => field({ path: `customFields.${key}`, label: CUSTOM_LABELS[key], value: form.customFields[key] }))}</div>
      ${CUSTOM_FIELD_KEYS.some((key) => form.customFields[key] === '' && !ui.custom.includes(key)) ? addButton('custom', 'Add custom value') : ''}
    </section>
    <section class="editor-section"><div class="editor-heading">Notes</div>
      ${form.notes.map((note, index) => html`<textarea class="text-field" data-path="notes.${index}" aria-label="Note" rows="3">${note}</textarea>`)}</section>
    ${form.hasCertificate ? html`<section class="editor-section"><div class="editor-heading">Security</div><div class="typed-row"><span class="inline-note">An S/MIME certificate is installed for this contact.</span><button type="button" class="btn small danger" data-add="uninstall">Uninstall</button></div></section>` : ''}
  </div>`;
}

/**
 * Opens the editor.
 * @param {{book: object, card: object, isNew: boolean, preferenceCategories: string[], onSaved: (result: {pid: string, id: string}) => void}} options
 *   `card` is a parsed card (parseCard) or a blank one (emptyCard); it is copied, not modified.
 */
export function openCardEditor({ book, card, isNew, preferenceCategories, onSaved }) {
  const form = structuredClone(card);
  if (isNew) {
    if (form.emails.length === 0) form.emails.push({ type: EMAIL_TYPES[0], value: '' });
    if (form.phones.length === 0) form.phones.push({ type: PHONE_TYPES[0], value: '' });
  }
  /** Optional fields the person has revealed with an "Add" button; they only exist in the dialog. */
  const ui = { screenName: false, custom: [] };
  const choices = categoryChoices(preferenceCategories, card);
  let errors = {};
  const body = document.createElement('div');
  body.className = 'card-editor';

  const paint = (focusSelector) => {
    render(body, formMarkup(form, ui, errors, choices));
    iconize(body);
    if (focusSelector) $(focusSelector, body)?.focus();
  };
  paint();

  on(body, 'input', '[data-path]', (_event, element) => {
    setFieldValue(form, element.dataset.path, element.value);
  });
  on(body, 'click', '[data-remove]', (_event, button) => {
    const [key, index] = button.dataset.remove.split('.');
    form[key].splice(Number(index), 1);
    paint();
  });
  on(body, 'click', '[data-toggle-category]', (_event, button) => {
    const name = button.dataset.toggleCategory;
    const has = form.categories.some((entry) => entry.toLowerCase() === name.toLowerCase());
    form.categories = has ? form.categories.filter((entry) => entry.toLowerCase() !== name.toLowerCase()) : addCategory(form.categories, name);
    paint(`[data-toggle-category="${CSS.escape(name)}"]`);
  });

  const addCustomCategory = () => {
    const input = $('#newCategory', body);
    const name = input.value;
    form.categories = addCategory(form.categories, name);
    if (name.trim() !== '' && !choices.some((entry) => entry.toLowerCase() === name.trim().toLowerCase())) choices.push(name.trim());
    paint('#newCategory');
  };
  const adders = {
    category: addCustomCategory,
    email: () => {
      form.emails.push({ type: EMAIL_TYPES[0], value: '' });
      paint(`[data-path="emails.${form.emails.length - 1}.value"]`);
    },
    phone: () => {
      form.phones.push({ type: PHONE_TYPES[0], value: '' });
      paint(`[data-path="phones.${form.phones.length - 1}.value"]`);
    },
    url: () => {
      form.urls.push({ type: URL_TYPES[0], value: '' });
      paint(`[data-path="urls.${form.urls.length - 1}.value"]`);
    },
    address: () => {
      form.addresses.push(emptyAddress());
      paint(`[data-path="addresses.${form.addresses.length - 1}.street"]`);
    },
    unit: () => {
      form.orgUnits.push('');
      paint(`[data-path="orgUnits.${form.orgUnits.length - 1}"]`);
    },
    screenname: () => {
      ui.screenName = true;
      paint('[data-path="screenName"]');
    },
    custom: () => {
      const key = CUSTOM_FIELD_KEYS.find((candidate) => form.customFields[candidate] === '' && !ui.custom.includes(candidate));
      if (!key) return;
      ui.custom.push(key);
      paint(`[data-path="customFields.${key}"]`);
    },
    uninstall: () => {
      form.hasCertificate = false;
      paint();
    },
  };
  on(body, 'click', '[data-add]', (_event, button) => {
    adders[button.dataset.add]?.();
  });
  body.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement && event.target.id === 'newCategory') {
      event.preventDefault();
      addCustomCategory();
    }
  });

  async function save() {
    const checked = validateCard(form);
    errors = checked.errors;
    if (!checked.valid) {
      paint();
      $('[aria-invalid="true"]', body)?.focus();
      return false;
    }
    if (isNew) {
      const reserved = await newCardId(book.id);
      form.id = reserved.id;
      form.pid = reserved.pid;
    }
    const send = (ignoreDuplicate) => saveCard(form.pid, form.id, buildCardPayload(form, { ignoreDuplicate }));
    try {
      onSaved(await send(false));
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== HTTP_CONFLICT) throw error;
      const again = await confirmDialog({
        title: 'A similar contact exists',
        message: 'A contact with the same name and email address is already in this address book. Save this one anyway?',
        confirmLabel: 'Save anyway',
      });
      if (!again) return false;
      onSaved(await send(true));
    }
    toast(isNew ? 'Contact added' : 'Contact saved');
    return undefined;
  }

  openModal({
    title: isNew ? 'Add a contact' : 'Edit contact',
    body,
    size: 'wide',
    actions: [{ label: 'Cancel' }, { label: isNew ? 'Add contact' : 'Save', kind: 'primary', onClick: save }],
  });
}
