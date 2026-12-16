/**
 * "Subscribe to a shared calendar / address book" dialog. Derived from js/Common/sgSubscribe.directive.js and
 * UI/Templates/ContactsUI/UIxContactsUserFolders.wox: search a user, expand them, pick one of their folders.
 */
import { debounce, html, on, render } from '../../core/dom.js';
import { avatarColor, initials } from '../../core/format.js';
import { iconize } from '../../core/icons.js';
import { errorMessage, openModal, toast } from '../../core/ui.js';
import { MIN_USER_SEARCH_LENGTH, listUserFolders, searchUsers } from './users.js';

const SEARCH_DELAY_MS = 300;
const NOUNS = { contact: 'address book', calendar: 'calendar' };

/**
 * Opens the subscribe dialog.
 * @param {{kind: 'contact'|'calendar', onSelect: (folder: {name: string, displayName: string, owner: string, type: string}) => Promise<void>}} options
 *   onSelect performs the subscription; when it throws, the error is shown and the dialog stays open.
 */
export function openSubscribeDialog({ kind, onSelect }) {
  const noun = NOUNS[kind];
  const body = document.createElement('div');
  body.className = 'subscribe-dialog';
  let people = [];
  let openUid = null;
  const folders = new Map();

  const paint = () => {
    const list = body.querySelector('[data-people]');
    render(
      list,
      html`${people.map((person) => {
        const open = openUid === person.uid;
        const items = folders.get(person.uid);
        return html`<li class="acl-user ${open ? 'open' : ''}">
          <button type="button" class="acl-user-head" data-person="${person.uid}" aria-expanded="${open}">
            <span class="avatar ${avatarColor(person.uid)}">${initials(person.cn || person.uid)}</span>
            <span class="acl-user-name"><b>${person.cn || person.uid}</b><small>${person.c_email ?? ''}</small></span>
            <span class="acl-chevron" data-icon="chevron-down"></span>
          </button>
          ${
            open
              ? html`<div class="acl-rights">${
                  items === undefined
                    ? html`<div class="state-inline" role="status"><span class="spinner"></span> Loading</div>`
                    : items.length === 0
                      ? html`<p class="acl-hint">This person has not shared any ${noun} with you.</p>`
                      : items.map(
                          (folder, index) => html`<div class="subscribe-folder"><span>${folder.displayName}</span><button type="button" class="btn small" data-folder="${person.uid}:${index}">Subscribe</button></div>`,
                        )
                }</div>`
              : ''
          }
        </li>`;
      })}`,
    );
    iconize(list);
  };

  render(
    body,
    html`<label class="field-label" for="subscribeSearch">Search for a person</label>
      <input id="subscribeSearch" class="text-field" type="search" placeholder="Name or email" autocomplete="off" data-subscribe-search>
      <p class="acl-hint" data-status></p>
      <ul class="acl-users" data-people></ul>`,
  );
  const search = body.querySelector('[data-subscribe-search]');
  const status = body.querySelector('[data-status]');

  const lookup = debounce(async () => {
    const term = search.value.trim();
    openUid = null;
    if (term.length < MIN_USER_SEARCH_LENGTH) {
      people = [];
      status.textContent = term ? `Type at least ${MIN_USER_SEARCH_LENGTH} characters.` : '';
      paint();
      return;
    }
    status.textContent = 'Searching...';
    try {
      people = await searchUsers(term);
      status.textContent = people.length === 0 ? 'No matching people.' : '';
    } catch (error) {
      people = [];
      status.textContent = errorMessage(error);
    }
    paint();
  }, SEARCH_DELAY_MS);
  search.addEventListener('input', lookup);
  search.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') event.preventDefault();
  });

  on(body, 'click', '[data-person]', async (_event, button) => {
    const uid = button.dataset.person;
    openUid = openUid === uid ? null : uid;
    paint();
    if (openUid && !folders.has(uid)) {
      try {
        folders.set(uid, await listUserFolders(uid, kind));
      } catch (error) {
        openUid = null;
        toast(errorMessage(error), 'error');
      }
      paint();
    }
  });

  const dialog = openModal({
    title: `Subscribe to a shared ${noun}`,
    body,
    actions: [{ label: 'Close' }],
  });

  on(body, 'click', '[data-folder]', async (_event, button) => {
    const [uid, index] = button.dataset.folder.split(':');
    const folder = folders.get(uid)?.[Number(index)];
    if (!folder) return;
    button.disabled = true;
    try {
      await onSelect(folder);
      toast(`Subscribed to ${folder.displayName}`);
      dialog.close();
    } catch (error) {
      toast(errorMessage(error), 'error');
      button.disabled = false;
    }
  });
}
