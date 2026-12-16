/** Folder management: menu, create, rename, move, delete, empty, compact, clean, subscriptions and sharing. */
import { $, $$, debounce, html, on, raw, render } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { href, navigate, parseHash } from '../../core/router.js';
import { getPreferences } from '../../core/prefs.js';
import { confirmDialog, errorMessage, openModal, toast } from '../../core/ui.js';
import { FILTER_MIN_FOLDERS, acceptsChildren, ancestorsOf, displayName, flattenTree, folderTrail, isEditable, matchRange, parentChoices, buildFolderTree } from './folders.js';
import { findHiddenFolders, rememberHiddenCount } from './hidden-folders.js';
import { colorFollowsDelete, colorFollowsMove, colorFollowsRename, colorIdOf, openColorPicker, setColor, swatchGroup, swatchKeys } from './folder-color-ui.js';
import { openMenu } from './menu.js';
import { subscribedOnly } from '../settings/model/sharing.js';
import { MAIL_RIGHTS, cleanBody, cleanCutoff, rightsBody } from './query.js';
import { folderFilterField, folderOptions, wireFolderFilter } from './pickers.js';
import { folderSegments, parseMailRoute } from './route.js';
import {
  addAclUser,
  cleanFolder,
  createFolder,
  deleteFolder,
  emptyFolder,
  expungeFolder,
  folderAcls,
  folderUserRights,
  listFolders,
  markFolderRead,
  moveFolder,
  removeAclUser,
  renameFolder,
  saveAclRights,
  searchUsers,
  setSubscribed,
  subscribeAclUsers,
} from './service.js';
import { accountById, reloadAccount, refreshUnseen, revealFolder, setQuota, trees } from './store.js';

/** Manage folders indents by depth up to this level. */
const MANAGE_MAX_DEPTH = 8;
const SEARCH_DELAY_MS = 250;
const MIN_USER_SEARCH = 2;
const CLEAN_CHOICES = [
  { months: 3, label: 'Older than 3 months' },
  { months: 6, label: 'Older than 6 months' },
  { months: 9, label: 'Older than 9 months' },
  { months: 12, label: 'Older than 1 year' },
];
const FORBIDDEN_NAME = /[/\\]|^\s*$/;

const refOf = (node) => ({ accountId: node.accountId, path: node.path });

function inFolder(node) {
  const route = parseHash();
  if (route.area !== 'mail') return false;
  const target = parseMailRoute(route.path, (accountId, path) => flattenTree(trees().get(accountId) ?? [], true).some((entry) => entry.path === path));
  return target.kind !== 'starred' && target.kind !== 'unknown' && target.accountId === node.accountId && (target.path === node.path || target.path.startsWith(`${node.path}/`));
}

function leaveFolder(node) {
  if (inFolder(node)) navigate(href('mail', 'INBOX'));
}

function nameProblem(name) {
  return FORBIDDEN_NAME.test(name) ? 'Folder names cannot be empty or contain slashes.' : '';
}

/** Dialog asking for a folder name; resolves through `onSubmit(name)`. */
function nameDialog({ title, label, value = '', confirm, onSubmit }) {
  openModal({
    title,
    body: html`<label class="field-label" for="folderNameInput">${label}</label><input id="folderNameInput" class="text-field" name="name" value="${value}" maxlength="200" autocomplete="off" required>`,
    actions: [
      { label: 'Cancel' },
      {
        label: confirm,
        kind: 'primary',
        onClick: async (event, dialog) => {
          const name = String($('input[name="name"]', dialog.form).value).trim();
          const problem = nameProblem(name);
          if (problem) throw new Error(problem);
          await onSubmit(name);
        },
      },
    ],
  });
}

/** Creates a folder below `parent` ({accountId, path}); an empty path means the account root. */
export function promptNewFolder(parent, ctx) {
  nameDialog({
    title: parent.path ? 'New subfolder' : 'New folder',
    label: 'Folder name',
    confirm: 'Create folder',
    onSubmit: async (name) => {
      await createFolder(parent, name);
      if (parent.path) revealFolder(parent.accountId, parent.path, true);
      await reloadAccount(parent.accountId);
      ctx.toast('Folder created');
    },
  });
}

function promptRename(node, ctx) {
  nameDialog({
    title: 'Rename folder',
    label: 'Folder name',
    value: node.name,
    confirm: 'Rename',
    onSubmit: async (name) => {
      if (name === node.name) return;
      const wasInside = inFolder(node);
      const result = await renameFolder(refOf(node), name);
      colorFollowsRename(node, name);
      await reloadAccount(node.accountId);
      ctx.toast('Folder renamed');
      if (wasInside && result?.path) navigate(href('mail', ...folderSegments(node.accountId, result.path)));
    },
  });
}

function promptMove(node, ctx) {
  const choices = parentChoices(trees().get(node.accountId) ?? [], node);
  const dialog = openModal({
    title: `Move ${node.name}`,
    body: html`<label class="field-label" for="moveParent">New parent folder</label>
      ${folderFilterField(choices.length)}
      <select id="moveParent" class="text-field" name="parent"></select>
      <span class="field-hint">SOGo can only move a folder below another folder.</span>`,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Move',
        kind: 'primary',
        onClick: async (event, modal) => {
          const parent = String($('select[name="parent"]', modal.form).value);
          if (!parent) throw new Error('Choose a folder to move it into.');
          const wasInside = inFolder(node);
          const result = await moveFolder(refOf(node), parent);
          colorFollowsMove(node, parent, result?.path);
          await reloadAccount(node.accountId);
          ctx.toast('Folder moved');
          if (wasInside && result?.path) navigate(href('mail', ...folderSegments(node.accountId, result.path)));
        },
      },
    ],
  });
  wireFolderFilter(dialog.form, $('select[name="parent"]', dialog.form), folderOptions(choices, (choice) => choice.path));
}

async function confirmFolderDelete(node, ctx) {
  const ok = await confirmDialog({
    title: `Delete ${node.name}?`,
    message: 'The folder and its subfolders move to the trash folder, with all their messages.',
    confirmLabel: 'Delete folder',
    danger: true,
  });
  if (!ok) return;
  try {
    await deleteFolder(refOf(node), false);
    colorFollowsDelete(node);
    leaveFolder(node);
    await reloadAccount(node.accountId);
    ctx.toast('Folder deleted');
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

/** Asks before emptying a trash or junk folder, then empties it. */
export async function confirmEmpty(node, ctx) {
  const ok = await confirmDialog({
    title: `Empty ${displayName(node)}?`,
    message: 'Every message in this folder will be deleted permanently.',
    confirmLabel: 'Empty folder',
    danger: true,
  });
  if (!ok) return;
  try {
    const result = await emptyFolder(refOf(node), node.type);
    if (result?.quotas) setQuota(result.quotas);
    node.unseen = 0;
    await reloadAccount(node.accountId);
    ctx.toast(`${displayName(node)} emptied`);
    window.dispatchEvent(new CustomEvent('mail:changed'));
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

async function run(task, success, ctx) {
  try {
    const result = await task();
    if (result?.quotas) setQuota(result.quotas);
    ctx.toast(success);
    window.dispatchEvent(new CustomEvent('mail:changed'));
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

function openClean(node, ctx) {
  openModal({
    title: `Clean ${displayName(node)}`,
    body: html`<p class="modal-message">Remove old messages from this folder.</p>
      <label class="field-label" for="cleanAge">Messages</label>
      <select id="cleanAge" class="text-field" name="age">${CLEAN_CHOICES.map((choice, index) => html`<option value="${choice.months}" ${index === 0 ? 'selected' : ''}>${choice.label}</option>`)}</select>
      <label class="inline-check"><input type="checkbox" name="subfolders"> Include subfolders</label>
      <label class="inline-check"><input type="checkbox" name="permanent"> Delete permanently instead of moving to the trash</label>
      <label class="inline-check permanent-confirm" hidden><input type="checkbox" name="confirm"> I understand permanent deletion cannot be undone</label>`,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Clean folder',
        kind: 'danger',
        onClick: async (event, dialog) => {
          const form = dialog.form;
          const permanent = $('input[name="permanent"]', form).checked;
          if (permanent && !$('input[name="confirm"]', form).checked) throw new Error('Confirm that you want to delete permanently.');
          const months = Number($('select[name="age"]', form).value);
          const result = await cleanFolder(refOf(node), cleanBody(cleanCutoff(months), $('input[name="subfolders"]', form).checked, permanent));
          const removed = Number(result?.nbMessageDeleted ?? 0);
          ctx.toast(`${removed} ${removed === 1 ? 'message' : 'messages'} removed`);
          await refreshUnseen();
          window.dispatchEvent(new CustomEvent('mail:changed'));
        },
      },
    ],
  }).form.addEventListener('change', (event) => {
    const form = event.currentTarget;
    $('.permanent-confirm', form).hidden = !$('input[name="permanent"]', form).checked;
  });
}

/** Opens the actions menu of a folder. */
export function openFolderMenu(anchor, node, ctx) {
  const ref = refOf(node);
  const special = node.type === 'trash' || node.type === 'junk';
  const items = [
    { label: 'Mark all as read', icon: 'check-circle', onSelect: () => run(async () => { await markFolderRead(ref); node.unseen = 0; await refreshUnseen(); }, 'All messages marked as read', ctx) },
    { label: 'Compact folder', icon: 'minimize', onSelect: () => run(() => expungeFolder(ref), 'Folder compacted', ctx) },
  ];
  if (special) items.push({ label: `Empty ${displayName(node).toLowerCase()}`, icon: 'trash', danger: true, onSelect: () => confirmEmpty(node, ctx) });
  items.push({ label: 'Clean old messages', icon: 'scissors', onSelect: () => openClean(node, ctx) }, 'divider');
  if (acceptsChildren(node)) items.push({ label: 'New subfolder', icon: 'folder-plus', onSelect: () => promptNewFolder(ref, ctx) });
  if (isEditable(node)) {
    items.push({ label: 'Rename', icon: 'edit', onSelect: () => promptRename(node, ctx) }, { label: 'Move to...', icon: 'folder', onSelect: () => promptMove(node, ctx) });
  }
  items.push('divider', { label: 'Folder color...', icon: 'palette', onSelect: () => openColorPicker(node, displayName(node)) }, { label: 'Sharing...', icon: 'share', onSelect: () => openSharing(node) });
  if (isEditable(node)) items.push('divider', { label: 'Delete folder', icon: 'trash', danger: true, onSelect: () => confirmFolderDelete(node, ctx) });
  openMenu(anchor, items);
}

/** One row of the Manage folders list: indented by depth, with the folders above it when the name alone could be any of several. */
function manageRow(node) {
  const parents = ancestorsOf(node).map(displayName).join(' / ');
  const color = colorIdOf(node);
  return html`<li style="--depth:${Math.min(ancestorsOf(node).length, MANAGE_MAX_DEPTH)}" data-search="${`${node.name} ${parents}`}" title="${folderTrail(node)}"><label class="settings-row"><span class="manage-name"><span class="folder-dot${color ? '' : ' empty'}" ${color ? raw(`data-fc="${color}"`) : ''} aria-hidden="true"></span><span class="manage-text"><b>${node.name}</b>${parents ? html`<small class="manage-parent">${parents}</small>` : ''}</span></span><input class="switch" type="checkbox" data-subscribe="${node.path}" ${node.subscribed ? 'checked' : ''} ${node.flags.includes('noselect') ? 'disabled' : ''} aria-label="Show ${node.name}${parents ? ` in ${parents}` : ''}"></label><button type="button" class="icon-button color-toggle" data-color-toggle="${node.path}" aria-expanded="false" aria-label="Color for ${node.name}" title="Folder color"><span data-icon="palette" class="sm"></span></button><div class="manage-swatches" hidden></div></li>`;
}

/** Dialog listing every folder of an account, including those the sidebar leaves out, with a switch to show or hide each (subscribe or unsubscribe). */
export async function openManageFolders(accountId) {
  const account = accountById(accountId);
  const body = document.createElement('div');
  body.className = 'manage-folders';
  render(body, html`<div class="state-block"><span class="spinner"></span><p>Loading folders...</p></div>`);
  openModal({ title: `Folders in ${account?.name ?? 'account'}`, body, actions: [{ label: 'Done', kind: 'primary' }], onClose: () => void reloadAccount(accountId) });
  try {
    const roots = buildFolderTree(accountId, await listFolders(accountId, true));
    const nodes = flattenTree(roots, true);
    // The full list is in hand, so the count the sidebar remembers is refreshed with it and kept current as switches change.
    const hiddenPaths = new Set(findHiddenFolders(trees().get(accountId) ?? [], roots).map((node) => node.path));
    rememberHiddenCount(accountId, hiddenPaths.size);
    const subscribedNote = subscribedOnly(getPreferences())
      ? 'The folder list is set to show only subscribed folders, so a folder that is switched off does not appear there. Switch a folder on to show it.'
      : 'Every folder is shown in the folder list now. A folder that is switched off is hidden if you turn on "Show subscribed mailboxes only" in Settings, Mail.';
    render(body, html`<p class="modal-message">${subscribedNote}</p>
      <div class="manage-tools">${nodes.length > FILTER_MIN_FOLDERS ? html`<input type="search" class="text-field" data-manage-filter placeholder="Filter ${nodes.length} folders" aria-label="Filter folders" autocomplete="off" spellcheck="false">` : ''}<span class="manage-count" role="status" data-manage-count></span></div>
      <ul class="manage-list">${nodes.map(manageRow)}</ul>`);
    const showCount = () => {
      const switches = $$('[data-subscribe]', body);
      const off = switches.filter((entry) => !entry.checked && !entry.disabled).length;
      $('[data-manage-count]', body).textContent = `${switches.length} folders, ${off} switched off`;
    };
    showCount();
    on(body, 'input', '[data-manage-filter]', (event, input) => {
      for (const item of $$('.manage-list > li', body)) item.hidden = input.value.trim() !== '' && matchRange(item.dataset.search ?? '', input.value) === null;
    });
    iconize(body);
    on(body, 'click', '[data-color-toggle]', (event, button) => {
      const holder = button.parentElement.querySelector('.manage-swatches');
      const open = holder.hidden;
      holder.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
      if (!open) return;
      const node = nodes.find((entry) => entry.path === button.dataset.colorToggle);
      render(holder, swatchGroup(colorIdOf(node), `Color for ${node.name}`));
      iconize(holder);
      holder.querySelector('[tabindex="0"]')?.focus();
    });
    on(body, 'click', '[data-color]', (event, swatch) => {
      const item = swatch.closest('li');
      const node = nodes.find((entry) => entry.path === item.querySelector('[data-color-toggle]').dataset.colorToggle);
      setColor(node, swatch.dataset.color);
      const dot = item.querySelector('.folder-dot');
      if (swatch.dataset.color === 'none') {
        delete dot.dataset.fc;
        dot.classList.add('empty');
      } else {
        dot.dataset.fc = swatch.dataset.color;
        dot.classList.remove('empty');
      }
      item.querySelector('.manage-swatches').hidden = true;
      const toggle = item.querySelector('[data-color-toggle]');
      toggle.setAttribute('aria-expanded', 'false');
      toggle.focus();
    });
    body.addEventListener('keydown', (event) => {
      const group = event.target instanceof Element ? event.target.closest('.swatches') : null;
      if (group) swatchKeys(event, group);
    });
    on(body, 'change', '[data-subscribe]', async (event, input) => {
      input.disabled = true;
      try {
        await setSubscribed({ accountId, path: input.dataset.subscribe }, input.checked);
        if (input.checked) hiddenPaths.delete(input.dataset.subscribe);
        else if (subscribedOnly(getPreferences())) hiddenPaths.add(input.dataset.subscribe);
        rememberHiddenCount(accountId, hiddenPaths.size);
      } catch (error) {
        input.checked = !input.checked;
        toast(errorMessage(error), 'error');
      } finally {
        input.disabled = false;
        showCount();
      }
    });
  } catch (error) {
    render(body, html`<div class="state-block error" role="alert"><b>Folders could not be loaded</b><p>${errorMessage(error)}</p></div>`);
  }
}

/** Sharing dialog: who can see this folder and what they may do (UIxAclEditor, UIxMailUserRightsEditor). Resolves when the dialog closes. */
export async function openSharing(node) {
  const ref = refOf(node);
  const state = { users: [], selected: null };
  let finish = () => undefined;
  const closed = new Promise((resolve) => {
    finish = resolve;
  });
  const body = document.createElement('div');
  body.className = 'share-dialog';
  render(body, html`<div class="state-block"><span class="spinner"></span><p>Loading sharing settings...</p></div>`);
  openModal({
    title: `Sharing: ${displayName(node)}`,
    body,
    size: 'wide',
    actions: [
      { label: 'Close' },
      {
        label: 'Save sharing',
        kind: 'primary',
        onClick: async () => {
          const dirty = state.users.filter((user) => user.rights && JSON.stringify(user.rights) !== user.shadow);
          if (dirty.length > 0) await saveAclRights(ref, rightsBody(dirty));
          const subscribe = state.users.filter((user) => user.subscribe && !user.wasSubscribed).map((user) => user.uid);
          if (subscribe.length > 0) await subscribeAclUsers(ref, subscribe);
          toast('Sharing saved');
        },
      },
    ],
    onClose: finish,
  });

  const label = (user) => user.cn || (user.userClass === 'public-access' ? 'Any authenticated user' : user.uid);
  const draw = () => {
    const user = state.users.find((entry) => entry.uid === state.selected);
    render(body, html`<div class="share-layout">
      <div class="share-users">
        <label class="field-label" for="shareSearch">Add a person</label>
        <input id="shareSearch" class="text-field" type="search" placeholder="Search by name or address" autocomplete="off">
        <ul class="share-results" id="shareResults" role="listbox" aria-label="People found"></ul>
        <div class="field-label share-heading">Shared with</div>
        ${state.users.length === 0 ? html`<p class="field-hint">This folder is not shared with anyone.</p>` : ''}
        <ul class="share-list">${state.users.map((entry) => html`<li><button type="button" class="share-user${entry.uid === state.selected ? ' active' : ''}" data-share-user="${entry.uid}"><span class="avatar">${(label(entry)[0] ?? '?').toUpperCase()}</span><span>${label(entry)}</span></button></li>`)}</ul>
      </div>
      <div class="share-rights">${user ? rightsPanel(user) : html`<p class="field-hint">Select a person to choose what they can do.</p>`}</div>
    </div>`);
    iconize(body);
  };
  const rightsPanel = (user) => html`<div class="share-rights-head"><b>${label(user)}</b><button type="button" class="btn small danger" data-remove-user="${user.uid}">Remove</button></div>
    ${user.rights
      ? html`<div class="share-rights-grid">${MAIL_RIGHTS.map(({ key, label: text }) => html`<label class="inline-check"><input type="checkbox" data-right="${key}" ${user.rights[key] ? 'checked' : ''}> ${text}</label>`)}</div>
        <label class="inline-check share-subscribe"><input type="checkbox" data-subscribe-user ${user.subscribe ? 'checked' : ''}> Add the folder to their folder list</label>`
      : html`<div class="state-block"><span class="spinner"></span></div>`}`;

  const select = async (uid) => {
    state.selected = uid;
    draw();
    const user = state.users.find((entry) => entry.uid === uid);
    if (user && !user.rights) {
      try {
        user.rights = await folderUserRights(ref, uid);
        user.shadow = JSON.stringify(user.rights);
      } catch (error) {
        toast(errorMessage(error), 'error');
        user.rights = Object.fromEntries(MAIL_RIGHTS.map(({ key }) => [key, 0]));
        user.shadow = JSON.stringify(user.rights);
      }
      if (state.selected === uid) draw();
    }
  };

  try {
    const response = await folderAcls(ref);
    state.users = (Array.isArray(response?.users) ? response.users : []).map((user) => ({ ...user, rights: null, shadow: '', subscribe: Boolean(user.isSubscribed), wasSubscribed: Boolean(user.isSubscribed) }));
    draw();
  } catch (error) {
    render(body, html`<div class="state-block error" role="alert"><b>Sharing could not be loaded</b><p>${errorMessage(error)}</p></div>`);
    return closed;
  }

  on(body, 'click', '[data-share-user]', (event, button) => void select(button.dataset.shareUser));
  on(body, 'change', '[data-right]', (event, input) => {
    const user = state.users.find((entry) => entry.uid === state.selected);
    if (user?.rights) user.rights[input.dataset.right] = input.checked ? 1 : 0;
  });
  on(body, 'change', '[data-subscribe-user]', (event, input) => {
    const user = state.users.find((entry) => entry.uid === state.selected);
    if (user) user.subscribe = input.checked;
  });
  on(body, 'click', '[data-remove-user]', async (event, button) => {
    try {
      await removeAclUser(ref, button.dataset.removeUser);
      state.users = state.users.filter((user) => user.uid !== button.dataset.removeUser);
      state.selected = null;
      draw();
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  });
  const search = debounce(async (input) => {
    const list = $('#shareResults', body);
    const text = input.value.trim();
    if (text.length < MIN_USER_SEARCH) {
      render(list, '');
      return;
    }
    try {
      const found = await searchUsers(text);
      const users = (Array.isArray(found?.users) ? found.users : []).filter((user) => !state.users.some((entry) => entry.uid === user.uid));
      render(list, html`${users.length === 0 ? html`<li class="field-hint">No one found.</li>` : users.map((user) => html`<li><button type="button" class="share-user" role="option" data-add-user="${user.uid}" data-name="${user.cn ?? ''}"><span class="avatar">${((user.cn || user.uid)[0] ?? '?').toUpperCase()}</span><span>${user.cn || user.uid}<small>${user.c_email ?? ''}</small></span></button></li>`)}`);
    } catch (error) {
      render(list, html`<li class="field-hint">${errorMessage(error)}</li>`);
    }
  }, SEARCH_DELAY_MS);
  on(body, 'input', '#shareSearch', (event, input) => search(input));
  on(body, 'click', '[data-add-user]', async (event, button) => {
    const uid = button.dataset.addUser;
    try {
      await addAclUser(ref, uid);
      state.users.push({ uid, cn: button.dataset.name, userClass: 'normal-user', rights: null, shadow: '', subscribe: false, wasSubscribed: false });
      await select(uid);
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  });
  return closed;
}
