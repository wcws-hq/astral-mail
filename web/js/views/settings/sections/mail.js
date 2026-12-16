/** Mail preferences: list and reading options, composing and signature placement. Labels have their own page (labels.js). */
import { html } from '../../../core/dom.js';
import { errorMessage, toast } from '../../../core/ui.js';
import { folderTrail } from '../../mail/folders.js';
import { checkHiddenFolders, rememberHiddenCount, showHiddenFolders } from '../../mail/hidden-folders.js';
import { setSubscribed } from '../../mail/service.js';
import { accounts, ensureLoaded, reloadAccount } from '../../mail/store.js';
import { controls } from '../controls.js';
import { applyMail, buildMailModel, validateMail } from '../model/mail.js';

const REMOTE_IMAGE_DEFAULTS = { fontSize: '14' };

const HIDDEN_EXPLANATION = 'SOGo hides folders that are not subscribed. Outlook and some mail migrations create folders that way.';

/**
 * The Folders card: what the sidebar leaves out. Computed when the page opens (one full folder list per account) and not
 * saved with the page: switching a folder on subscribes it at once, like Show or hide folders in the sidebar.
 * @param {{store: object}} env
 */
export function createMail(env) {
  const { info } = env.store;
  const options = (key) => info.options[key] ?? [];
  const build = () => buildMailModel(env.store.prefs.defaults);
  /** `groups` has one entry per account: the folders the check found and which of them were switched on since. */
  const hidden = { status: 'loading', error: '', groups: [] };

  const pending = (group) => group.nodes.filter((node) => !group.shown.has(node.path));
  const remember = (group) => rememberHiddenCount(group.account.id, pending(group).length);

  const hiddenRow = (group, node) => html`<li title="${folderTrail(node)}"><label class="settings-row"><span class="manage-name"><span class="manage-text"><b>${node.name}</b><small class="manage-parent">${folderTrail(node)}</small></span></span><input class="switch" type="checkbox" data-hidden-folder="${group.account.id}" data-path="${node.path}" ${group.shown.has(node.path) ? 'checked' : ''} aria-label="Show ${node.name} in the folder list"></label></li>`;

  const hiddenGroup = (group, several) => html`<div class="hidden-folders-account">
    ${several ? html`<h4 class="hidden-folders-name">${group.account.name}</h4>` : ''}
    ${group.nodes.length === 0
      ? html`<p class="field-hint">No hidden folders. Every folder in this mailbox is in the folder list.</p>`
      : html`<div class="hidden-folders-head"><b>${pending(group).length === 0 ? 'All folders are shown' : `${pending(group).length} ${pending(group).length === 1 ? 'folder is' : 'folders are'} hidden`}</b><button type="button" class="btn small primary" data-show-all-hidden="${group.account.id}" ${pending(group).length === 0 ? 'disabled' : ''}>Show all</button></div>
        <ul class="manage-list">${group.nodes.map((node) => hiddenRow(group, node))}</ul>`}
  </div>`;

  const hiddenMarkup = () => {
    if (hidden.status === 'loading') return html`<div class="state-block"><span class="spinner"></span><p>Checking folders...</p></div>`;
    if (hidden.status === 'error') return html`<p class="field-hint" role="alert">The folder list could not be checked. ${hidden.error}</p>`;
    return html`${hidden.groups.map((group) => hiddenGroup(group, hidden.groups.length > 1))}`;
  };

  const check = async (host) => {
    hidden.status = 'loading';
    try {
      await ensureLoaded();
      const groups = [];
      for (const account of accounts()) groups.push({ account, nodes: await checkHiddenFolders(account.id), shown: new Set() });
      hidden.groups = groups;
      hidden.status = 'ready';
    } catch (error) {
      hidden.error = errorMessage(error);
      hidden.status = 'error';
    }
    if (host.panel.isConnected) host.renderPart('hiddenFolders');
  };

  const section = {
    model: build(),
    reset() {
      section.model = build();
    },
    parts: { hiddenFolders: hiddenMarkup },
    mounted(host) {
      host.on('click', '[data-show-all-hidden]', async (_event, button) => {
        const group = hidden.groups.find((entry) => entry.account.id === button.dataset.showAllHidden);
        if (!group) return;
        button.disabled = true;
        const wanted = pending(group);
        const changed = await showHiddenFolders(group.account.id, wanted);
        for (const node of changed) group.shown.add(node.path);
        remember(group);
        host.renderPart('hiddenFolders');
        const failed = wanted.length - changed.length;
        toast(failed === 0 ? `${changed.length} ${changed.length === 1 ? 'folder is' : 'folders are'} now shown` : `${changed.length} folders are now shown. ${failed} could not be changed.`, failed === 0 ? undefined : 'error');
      });
      host.on('change', '[data-hidden-folder]', async (_event, input) => {
        const group = hidden.groups.find((entry) => entry.account.id === input.dataset.hiddenFolder);
        if (!group) return;
        input.disabled = true;
        try {
          await setSubscribed({ accountId: group.account.id, path: input.dataset.path }, input.checked);
          if (input.checked) group.shown.add(input.dataset.path);
          else group.shown.delete(input.dataset.path);
          remember(group);
          await reloadAccount(group.account.id);
        } catch (error) {
          input.checked = !input.checked;
          toast(errorMessage(error), 'error');
        }
        host.renderPart('hiddenFolders');
      });
      void check(host);
    },
    validate: () => validateMail(section.model),
    apply: (defaults) => applyMail(defaults, section.model, info.features),
    onChange(path, value, host) {
      if (path === 'fontSizeEnabled' && value === true && section.model.fontSize === '') {
        const sizes = options('SOGoMailComposeFontSize');
        section.model.fontSize = (sizes.find((size) => size.value === REMOTE_IMAGE_DEFAULTS.fontSize) ?? sizes[0])?.value ?? '';
        host.rerender();
      }
    },
    render() {
      const c = controls(section.model);
      return html`
        <div class="settings-subgroup first">
          <h3 class="subgroup-title">Mailboxes and list</h3>
          ${c.toggle('subscribedOnly', { label: 'Show subscribed mailboxes only' })}
          ${info.features.eas ? c.toggle('synchronizeOnlyDefaultFolders', { label: 'Synchronize only default mail folders (ActiveSync)', description: 'Phones and tablets using ActiveSync only get the standard folders.' }) : ''}
          ${c.toggle('fetchAllUnseenCount', { label: 'Fetch count of unseen messages for all mailboxes', description: 'Shows unread counts for every folder. Slower on large mailboxes.' })}
          ${c.toggle('sortByThreads', { label: 'Sort messages by threads' })}
          ${c.toggle('displayFullEmail', { label: 'Show recipients or sender full email in mailboxes' })}
        </div>
        <div class="settings-subgroup">
          <h3 class="subgroup-title">Folders</h3>
          <p class="field-hint">${HIDDEN_EXPLANATION}</p>
          <div data-part="hiddenFolders">${hiddenMarkup()}</div>
        </div>
        <div class="settings-subgroup">
          <h3 class="subgroup-title">Reading</h3>
          ${c.toggle('hideInlineAttachments', { label: 'Hide attachments for inline images' })}
          ${c.toggle('attachmentsAbove', { label: 'Show attachments above the message' })}
          ${c.select('remoteInlineImages', options('SOGoMailDisplayRemoteInlineImages'), { label: 'Display remote inline images', hint: 'Remote images can tell a sender that you opened a message.' })}
          ${c.toggle('autoMarkRead.enabled', { label: 'Automatically mark messages as read' })}
          <div class="indented" data-show="autoMarkRead.enabled">
            ${c.radios('autoMarkRead.mode', [{ value: 'immediate', label: 'Immediately on display' }, { value: 'delay', label: 'After displaying for' }], { label: 'When to mark as read', name: 'autoMarkRead.mode' })}
            ${c.text('autoMarkRead.delay', { label: 'Seconds', type: 'number', min: 1, show: 'autoMarkRead.mode=delay', className: 'narrow' })}
          </div>
        </div>
        <div class="settings-subgroup">
          <h3 class="subgroup-title">Composing</h3>
          ${c.toggle('composeWindowEnabled', { label: 'Always show mail composer', description: 'Open new messages in the same place every time.' })}
          ${c.select('composeWindow', options('SOGoMailComposeWindow'), { label: 'Always open mail composer', enable: 'composeWindowEnabled' })}
          ${c.toggle('addOutgoingAddresses', { label: 'When sending mail, add unknown recipients to my address book' })}
          ${c.select('selectedAddressBook', options('SOGoSelectedAddressBook'), { label: 'Address book for new recipients', enable: 'addOutgoingAddresses' })}
          <div class="form-grid two">
            ${c.select('messageForwarding', options('SOGoMailMessageForwarding'), { label: 'Forward messages' })}
            ${c.select('composeMessageType', options('SOGoMailComposeMessageType'), { label: 'Compose messages in' })}
          </div>
          <div class="form-grid two">
            ${c.select('replyPlacement', options('SOGoMailReplyPlacement'), { label: 'When replying to a message' })}
            ${c.select('signaturePlacement', options('SOGoMailSignaturePlacement'), { label: 'And place my signature' })}
          </div>
          <div class="check-row">
            ${c.check('useSignatureOnNew', { label: 'Insert signature on new message' })}
            ${c.check('useSignatureOnReply', { label: 'Insert signature on reply' })}
            ${c.check('useSignatureOnForward', { label: 'Insert signature on forward' })}
          </div>
          <div data-show="composeMessageType=html">
            ${c.toggle('fontSizeEnabled', { label: 'Default font size for HTML messages' })}
            ${c.select('fontSize', options('SOGoMailComposeFontSize'), { label: 'Font size', enable: 'fontSizeEnabled' })}
          </div>
          ${c.text('autoSaveMinutes', { label: 'Auto save every (minutes)', type: 'number', min: 0, hint: 'Drafts are saved on this interval. 0 turns it off.', className: 'narrow' })}
        </div>`;
    },
  };

  return section;
}
