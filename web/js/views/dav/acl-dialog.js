/**
 * Sharing dialog for calendars and address books (SOGo's "Sharing..." / access rights editor).
 * Requests derived from js/Common/Acl.service.js, js/Common/User.service.js and
 * js/Common/AclController.js: acls, addUserInAcls, removeUserFromAcls, userRights,
 * saveUserRights and subscribeUsers, all under the folder's own URL.
 */
import { sogo } from '../../core/api.js';
import { debounce, html, on, render } from '../../core/dom.js';
import { avatarColor, initials } from '../../core/format.js';
import { iconize } from '../../core/icons.js';
import { confirmDialog, errorMessage, openModal, showError, showLoading, toast } from '../../core/ui.js';
import {
  ANONYMOUS_UID,
  CALENDAR_CLASSES,
  LEVEL_LABELS,
  buildSaveBody,
  confirmationMessage,
  hasNoRight,
  isGroupUser,
  isSpecialUser,
  levelsFor,
  normalizeAclUsers,
  normalizeRights,
  normalizeUser,
  rightsAreDirty,
  toggleAllRights,
  visibleFlags,
} from './acl-model.js';
import { MIN_USER_SEARCH_LENGTH, searchUsers } from './users.js';

const SEARCH_DELAY_MS = 300;

/**
 * Opens the sharing dialog for one folder.
 * @param {{kind: 'contact'|'calendar', title: string, folderPath: string[], owner?: string}} options
 *   folderPath is the folder's URL path, e.g. ['Calendar', 'personal'].
 * @returns {Promise<void>} resolves when the dialog closes
 */
export function openAclDialog({ kind, title, folderPath, owner }) {
  return new Promise((resolve) => {
    const body = document.createElement('div');
    body.className = 'acl-dialog';
    let users = [];
    let expandedUid = null;
    let busy = false;

    const request = (action, query) => sogo.get([...folderPath, action], query, { owner });

    const paint = () => {
      const list = body.querySelector('[data-acl-list]');
      if (!list) return;
      render(list, usersMarkup());
      iconize(list);
    };

    function userMarkup(user) {
      const open = expandedUid === user.uid;
      const special = isSpecialUser(user);
      return html`<li class="acl-user ${open ? 'open' : ''}">
        <button type="button" class="acl-user-head" data-acl-toggle="${user.uid}" aria-expanded="${open}">
          <span class="avatar ${special || isGroupUser(user) ? 'charcoal' : avatarColor(user.uid)}">${special || isGroupUser(user) ? html`<span data-icon="${user.uid === ANONYMOUS_UID ? 'globe' : 'users'}"></span>` : initials(user.cn)}</span>
          <span class="acl-user-name"><b>${user.cn}</b><small>${user.c_email || (special ? 'Special access' : user.uid)}${user.inactive ? ' (no longer in the directory)' : ''}</small></span>
          <span class="acl-chevron" data-icon="chevron-down"></span>
        </button>
        ${open && !user.inactive ? rightsMarkup(user) : ''}
      </li>`;
    }

    function rightsMarkup(user) {
      if (!user.rights) {
        return html`<div class="acl-rights"><div class="state-inline" role="status"><span class="spinner"></span> Loading rights</div></div>`;
      }
      const special = isSpecialUser(user);
      const flags = visibleFlags(kind, user.uid);
      return html`<div class="acl-rights">
        ${
          kind === 'calendar'
            ? html`<div class="field-row">${CALENDAR_CLASSES.map(
                (type) => html`<div>
                  <label class="field-label" for="acl-${type}">${type} events and tasks</label>
                  <select class="text-field" id="acl-${type}" data-acl-level="${type}">
                    ${levelsFor(user.uid).map((level) => html`<option value="${level}" ${user.rights[type] === level ? 'selected' : ''}>${LEVEL_LABELS[level]}</option>`)}
                  </select>
                </div>`,
              )}</div>`
            : ''
        }
        ${flags.map(
          (flag) => html`<label class="inline-check"><input type="checkbox" data-acl-flag="${flag.key}" ${user.rights[flag.key] ? 'checked' : ''}> ${flag.label}</label>`,
        )}
        ${
          !special
            ? html`<label class="inline-check"><input type="checkbox" data-acl-subscribe ${user.isSubscribed ? 'checked' : ''} ${user.wasSubscribed || hasNoRight(user.rights) ? 'disabled' : ''}> Subscribe this person to the ${kind === 'calendar' ? 'calendar' : 'address book'}</label>`
            : ''
        }
        <div class="acl-rights-actions">
          ${special ? '' : html`<button type="button" class="btn small" data-acl-all>Select all rights</button>`}
          ${special ? '' : html`<button type="button" class="btn small danger" data-acl-remove><span data-icon="trash"></span> Remove access</button>`}
        </div>
      </div>`;
    }

    function usersMarkup() {
      if (users.length === 0) {
        return html`<li class="acl-empty">Nobody has access yet. Search above to share with someone.</li>`;
      }
      return html`${users.map(userMarkup)}`;
    }

    const find = (uid) => users.find((user) => user.uid === uid);

    async function loadRights(user) {
      try {
        const raw = await request('userRights', { uid: user.uid });
        user.rights = normalizeRights(kind, raw);
        user.original = { ...user.rights };
      } catch (error) {
        expandedUid = null;
        toast(errorMessage(error), 'error');
      }
      paint();
    }

    async function addUser(found) {
      const entry = normalizeUser(found);
      if (find(entry.uid)) {
        expandedUid = entry.uid;
        if (!find(entry.uid).rights) await loadRights(find(entry.uid));
        else paint();
        return;
      }
      await request('addUserInAcls', { uid: entry.uid });
      users.push(entry);
      expandedUid = entry.uid;
      paint();
      await loadRights(entry);
    }

    async function removeUser(user) {
      await request('removeUserFromAcls', { uid: user.uid });
      users = users.filter((item) => item.uid !== user.uid);
      expandedUid = null;
      paint();
    }

    function wire() {
      const suggestions = body.querySelector('[data-acl-suggestions]');
      const search = body.querySelector('[data-acl-search]');
      let found = [];
      const lookup = debounce(async () => {
        const term = search.value.trim();
        if (term.length < MIN_USER_SEARCH_LENGTH) {
          render(suggestions, html`<p class="acl-hint">${term ? `Type at least ${MIN_USER_SEARCH_LENGTH} characters.` : ''}</p>`);
          return;
        }
        render(suggestions, html`<p class="acl-hint">Searching...</p>`);
        try {
          found = (await searchUsers(term)).filter((item) => !find(item.uid));
          render(
            suggestions,
            found.length === 0
              ? html`<p class="acl-hint">No matching people.</p>`
              : html`<ul class="acl-suggest-list" role="listbox" aria-label="Matching people">${found.map(
                  (item, index) => html`<li><button type="button" role="option" data-acl-pick="${index}"><b>${item.cn || item.uid}</b><small>${item.c_email ?? ''}</small></button></li>`,
                )}</ul>`,
          );
        } catch (error) {
          render(suggestions, html`<p class="acl-hint error" role="alert">${errorMessage(error)}</p>`);
        }
      }, SEARCH_DELAY_MS);

      search.addEventListener('input', lookup);
      search.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') event.preventDefault();
      });
      on(body, 'click', '[data-acl-pick]', async (event, button) => {
        event.preventDefault();
        const picked = found[Number(button.dataset.aclPick)];
        if (!picked || busy) return;
        busy = true;
        try {
          await addUser(picked);
          search.value = '';
          render(suggestions, '');
        } catch (error) {
          toast(errorMessage(error), 'error');
        } finally {
          busy = false;
        }
      });
      on(body, 'click', '[data-acl-toggle]', async (_event, button) => {
        const user = find(button.dataset.aclToggle);
        if (!user) return;
        expandedUid = expandedUid === user.uid ? null : user.uid;
        paint();
        if (expandedUid && !user.inactive && !user.rights) await loadRights(user);
      });
      on(body, 'change', '[data-acl-level]', (_event, select) => {
        const user = find(expandedUid);
        if (user?.rights) user.rights[select.dataset.aclLevel] = select.value;
        paint();
      });
      on(body, 'change', '[data-acl-flag]', (_event, box) => {
        const user = find(expandedUid);
        if (user?.rights) user.rights[box.dataset.aclFlag] = box.checked ? 1 : 0;
        paint();
      });
      on(body, 'change', '[data-acl-subscribe]', (_event, box) => {
        const user = find(expandedUid);
        if (user) user.isSubscribed = box.checked;
      });
      on(body, 'click', '[data-acl-all]', () => {
        const user = find(expandedUid);
        if (user?.rights) user.rights = toggleAllRights(kind, user.rights, user.uid);
        paint();
      });
      on(body, 'click', '[data-acl-remove]', async (_event, button) => {
        const user = find(expandedUid);
        if (!user || busy) return;
        busy = true;
        button.disabled = true;
        try {
          await removeUser(user);
        } catch (error) {
          toast(errorMessage(error), 'error');
          button.disabled = false;
        } finally {
          busy = false;
        }
      });
    }

    async function save() {
      const changed = users.filter((user) => user.rights && rightsAreDirty(user.rights, user.original));
      for (const user of changed) {
        const warning = confirmationMessage(kind, title, user);
        if (warning && !(await confirmDialog({ title: 'Give access?', message: warning, confirmLabel: 'Give access', danger: true }))) {
          return false;
        }
      }
      if (changed.length > 0) await sogo.post([...folderPath, 'saveUserRights'], buildSaveBody(changed), { owner });
      const toSubscribe = users.filter((user) => !user.wasSubscribed && user.isSubscribed);
      if (toSubscribe.length > 0) await request('subscribeUsers', { uids: toSubscribe.map((user) => user.uid).join(',') });
      toast('Sharing saved');
      return true;
    }

    function load() {
      showLoading(body, 'Loading access rights');
      request('acls').then(
        (response) => {
          users = normalizeAclUsers(response);
          render(
            body,
            html`<div>
              <label class="field-label" for="aclSearch">Add a person</label>
              <input id="aclSearch" class="text-field" type="search" placeholder="Search by name or email" autocomplete="off" data-acl-search>
              <div data-acl-suggestions aria-live="polite"></div>
            </div>
            <ul class="acl-users" data-acl-list></ul>`,
          );
          wire();
          paint();
          body.querySelector('[data-acl-search]').focus();
        },
        (error) => {
          showError(body, error, load);
        },
      );
    }

    openModal({
      title: `Sharing: ${title}`,
      body,
      size: 'wide',
      actions: [
        { label: 'Cancel' },
        { label: 'Save', kind: 'primary', onClick: () => save() },
      ],
      onClose: resolve,
    });
    load();
  });
}
