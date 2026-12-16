/** Recipient field with address chips and contact autocomplete (SOGo address books via allContactSearch). */
import { $, debounce, html, render } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { addRecipients } from './compose-model.js';
import { formatAddress, parseAddress } from './messages.js';
import { MIN_SEARCH_LENGTH } from './query.js';
import { searchContacts } from './service.js';

const SEARCH_DELAY_MS = 200;
const MAX_SUGGESTIONS = 8;
const COMMIT_KEYS = new Set([',', ';']);

/** One suggestion per e-mail address of each matching contact. Exported for tests. */
export function suggestionsFrom(response) {
  const out = [];
  for (const contact of Array.isArray(response?.contacts) ? response.contacts : []) {
    const name = String(contact.c_cn || [contact.c_givenname, contact.c_sn].filter(Boolean).join(' ') || '');
    for (const entry of Array.isArray(contact.emails) ? contact.emails : []) {
      const email = String(entry?.value ?? '').trim();
      if (email) out.push({ name, email, text: formatAddress({ name, email }) });
    }
  }
  return out.slice(0, MAX_SUGGESTIONS);
}

/**
 * Creates the field inside `host`.
 * @param {HTMLElement} host
 * @param {{id: string, label: string, getList: () => string[], setList: (list: string[]) => void, placeholder?: string}} options
 * @returns {{refresh: () => void, focus: () => void, commit: () => boolean}}
 */
export function mountRecipientField(host, { id, label, getList, setList, placeholder = '' }) {
  let suggestions = [];
  let highlighted = -1;
  let controller = null;
  const listId = `${id}Options`;

  render(host, html`<label class="recipient-label" for="${id}">${label}</label>
    <div class="recipient-box"><ul class="recipient-chips" aria-label="${label} recipients"></ul>
      <input id="${id}" class="recipient-input" type="text" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${listId}" placeholder="${placeholder}" spellcheck="false">
    </div>
    <ul id="${listId}" class="recipient-options" role="listbox" hidden></ul>
    <p class="recipient-error" role="alert" hidden></p>`);
  const input = $('input', host);
  const chips = $('.recipient-chips', host);
  const options = $('.recipient-options', host);
  const error = $('.recipient-error', host);

  function drawChips() {
    render(chips, html`${getList().map((entry, index) => {
      const address = parseAddress(entry);
      return html`<li class="recipient-chip" title="${address.email}"><span>${address.name || address.email}</span><button type="button" data-remove="${index}" aria-label="Remove ${address.name || address.email}"><span data-icon="x" class="xs"></span></button></li>`;
    })}`);
    iconize(chips);
  }

  function showError(message) {
    error.hidden = message === '';
    error.textContent = message;
  }

  function closeOptions() {
    suggestions = [];
    highlighted = -1;
    options.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }

  function drawOptions() {
    options.hidden = suggestions.length === 0;
    input.setAttribute('aria-expanded', String(suggestions.length > 0));
    render(options, html`${suggestions.map((item, index) => html`<li role="option" id="${listId}${index}" class="recipient-option${index === highlighted ? ' active' : ''}" aria-selected="${index === highlighted}" data-option="${index}"><b>${item.name || item.email}</b>${item.name ? html`<small>${item.email}</small>` : ''}</li>`)}`);
    if (highlighted >= 0) input.setAttribute('aria-activedescendant', `${listId}${highlighted}`);
  }

  /** Adds whatever is typed. Returns false (and keeps the text) when it is not a valid address. */
  function commit(text = input.value) {
    if (text.trim() === '') return true;
    const result = addRecipients(getList(), text);
    if (result.list.length !== getList().length) {
      setList(result.list);
      drawChips();
    }
    if (result.invalid.length > 0) {
      showError(`"${result.invalid[0]}" is not a valid e-mail address.`);
      input.value = result.invalid.join(', ');
      return false;
    }
    showError('');
    input.value = '';
    closeOptions();
    return true;
  }

  const search = debounce(async () => {
    const text = input.value.trim();
    controller?.abort();
    if (text.length < MIN_SEARCH_LENGTH || text.includes('<')) {
      closeOptions();
      return;
    }
    controller = new AbortController();
    try {
      const response = await searchContacts(text, controller.signal);
      const taken = new Set(getList().map((entry) => parseAddress(entry).email.toLowerCase()));
      suggestions = suggestionsFrom(response).filter((item) => !taken.has(item.email.toLowerCase()));
      highlighted = suggestions.length > 0 ? 0 : -1;
      drawOptions();
    } catch {
      closeOptions();
    }
  }, SEARCH_DELAY_MS);

  function pick(index) {
    const item = suggestions[index];
    if (!item) return;
    commit(item.text);
  }

  input.addEventListener('input', () => {
    showError('');
    if (COMMIT_KEYS.has(input.value.slice(-1))) commit(input.value.slice(0, -1));
    else search();
  });
  input.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' && suggestions.length > 0) {
      event.preventDefault();
      highlighted = (highlighted + 1) % suggestions.length;
      drawOptions();
    } else if (event.key === 'ArrowUp' && suggestions.length > 0) {
      event.preventDefault();
      highlighted = (highlighted - 1 + suggestions.length) % suggestions.length;
      drawOptions();
    } else if (event.key === 'Enter' || (event.key === 'Tab' && input.value.trim() !== '')) {
      if (suggestions.length > 0 && highlighted >= 0 && event.key === 'Enter') {
        event.preventDefault();
        pick(highlighted);
      } else if (input.value.trim() !== '') {
        event.preventDefault();
        commit();
      }
    } else if (event.key === 'Escape') {
      closeOptions();
    } else if (event.key === 'Backspace' && input.value === '' && getList().length > 0) {
      setList(getList().slice(0, -1));
      drawChips();
    }
  });
  input.addEventListener('paste', (event) => {
    const text = event.clipboardData?.getData('text') ?? '';
    if (/[,;\n<]/.test(text)) {
      event.preventDefault();
      commit(text.replace(/\n/g, ','));
    }
  });
  input.addEventListener('blur', () => {
    window.setTimeout(() => {
      closeOptions();
      if (input.value.trim() !== '') commit();
    }, 120);
  });
  options.addEventListener('mousedown', (event) => {
    const option = event.target instanceof Element ? event.target.closest('[data-option]') : null;
    if (option) {
      event.preventDefault();
      pick(Number(option.dataset.option));
    }
  });
  chips.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('[data-remove]') : null;
    if (!button) return;
    const next = getList().filter((entry, index) => index !== Number(button.dataset.remove));
    setList(next);
    drawChips();
    input.focus();
  });
  host.addEventListener('click', (event) => {
    if (event.target === host || event.target.classList?.contains('recipient-box')) input.focus();
  });

  drawChips();
  return {
    refresh: drawChips,
    focus: () => input.focus(),
    commit: () => commit(),
    destroy: () => {
      search.cancel();
      controller?.abort();
    },
  };
}
