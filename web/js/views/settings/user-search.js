/**
 * User search box used by the calendar invitation whitelist and mail delegation.
 * SOGo: GET <user>/usersSearch?search=<text> returns {users: [{uid, cn, c_email, isGroup}]}
 * (UI/MainUI/SOGoUserHomePage.m usersSearchAction); User.service.js $filter.
 */
import { sogo } from '../../core/api.js';
import { debounce, html, render } from '../../core/dom.js';
import { errorMessage } from '../../core/ui.js';

/** SOGo's default minimum search length (SOGoSearchMinimumWordLength). */
const MIN_SEARCH_LENGTH = 2;
const SEARCH_DELAY_MS = 250;

/** @returns {Promise<{uid: string, name: string, email: string, isGroup: boolean}[]>} */
async function searchUsers(query) {
  const response = await sogo.get('usersSearch', { search: query });
  return (response?.users ?? []).map((user) => ({ uid: String(user.uid), name: user.cn ?? '', email: user.c_email ?? '', isGroup: Boolean(user.isGroup) }));
}

/** Markup for the search input and its result list. `name` identifies the box when a section has several. */
export function userSearchBox(name, label, placeholder = 'Search by name or address') {
  return html`<div class="user-search field" data-user-search-box="${name}">
    <label class="field-label" for="user-search-${name}">${label}</label>
    <input class="text-field" id="user-search-${name}" type="search" autocomplete="off" placeholder="${placeholder}" data-user-search="${name}" role="combobox" aria-expanded="false" aria-controls="user-results-${name}">
    <ul class="user-results" id="user-results-${name}" role="listbox" data-user-results="${name}" hidden></ul>
  </div>`;
}

/**
 * Wires every user search box inside the host panel.
 * @param {{on: Function, panel: HTMLElement}} host
 * @param {string} name box name
 * @param {{exclude: () => string[], onPick: (user: object) => void | Promise<void>}} options
 */
export function attachUserSearch(host, name, { exclude, onPick }) {
  const box = () => host.panel.querySelector(`[data-user-search-box="${name}"]`);
  let results = [];
  let sequence = 0;

  const show = (items, message = '') => {
    const list = box()?.querySelector('[data-user-results]');
    const input = box()?.querySelector('input');
    if (!list || !input) return;
    results = items;
    if (items.length === 0 && message === '') {
      list.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      return;
    }
    render(
      list,
      items.length > 0
        ? items.map((user, index) => html`<li role="option"><button type="button" data-user-pick="${index}"><b>${user.name || user.uid}</b><small>${user.email}</small></button></li>`)
        : html`<li class="user-results-empty">${message}</li>`,
    );
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  };

  const run = debounce(async (query) => {
    sequence += 1;
    const current = sequence;
    try {
      const found = (await searchUsers(query)).filter((user) => !exclude().includes(user.uid));
      if (current === sequence) show(found, 'No matching users.');
    } catch (error) {
      if (current === sequence) show([], errorMessage(error, 'The search failed. Try again.'));
    }
  }, SEARCH_DELAY_MS);

  host.on('input', `[data-user-search="${name}"]`, (_event, input) => {
    const query = input.value.trim();
    if (query.length < MIN_SEARCH_LENGTH) {
      sequence += 1;
      run.cancel();
      show([]);
      return;
    }
    run(query);
  });
  host.on('click', `[data-user-results="${name}"] [data-user-pick]`, (_event, button) => {
    const user = results[Number(button.dataset.userPick)];
    const input = box()?.querySelector('input');
    if (input) input.value = '';
    show([]);
    if (user) void onPick(user);
  });
  host.on('keydown', `[data-user-search="${name}"]`, (event) => {
    if (event.key === 'Escape') show([]);
  });
}
