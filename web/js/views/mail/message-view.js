/** One opened message: header, flags and labels, body frame, invitation, read receipt prompt, attachments and actions. */
import { $, html, on, render } from '../../core/dom.js';
import { avatarColor, initials, relativeAge } from '../../core/format.js';
import { iconize } from '../../core/icons.js';
import { currentLayout, subscribeLayout } from '../../core/layout-store.js';
import { getPreferences } from '../../core/prefs.js';
import { messageTypography } from '../../core/text-prefs.js';
import { confirmDialog, errorMessage, openModal, showError, showLoading, toast } from '../../core/ui.js';
import { copyItems, deleteItems, junkItems, moveItems, setRead, setStarred } from './actions.js';
import { loadInterFace, renderBodies } from './body-renderer.js';
import { checkSieveSupport, openQuickFilter, sieveSupport } from './filter-from-message.js';
import { findArchive, findByType, junkFolder } from './folders.js';
import { addressLabel, parseHeaderRows } from './messages.js';
import { openMenu } from './menu.js';
import { labelChips } from './label-chips.js';
import { messageLabels, withLabel } from './label-model.js';
import { openLabelPanel } from './label-panel.js';
import { createCards, markupHint } from './cards/container.js';
import { attachmentCards, attachmentSummary, countLabel } from './attachment-cards.js';
import { describeAttachments, viewerItems } from './attachment-model.js';
import { openAttachmentViewer } from './attachment-viewer.js';
import { collectParts, headerAddresses, imipBody, imipSegments } from './parts.js';
import { pickFolder } from './pickers.js';
import { openSnooze } from './snooze-ui.js';
import { isSnoozable } from './snooze-model.js';
import { announcePin, isPinnedMessage, onPinnedChange, togglePin } from './pinned-store.js';
import { frameDocument, remoteAllowedByPreference } from './sanitize.js';
import { attachmentsZipUrl, exportMessageUrl, imipAction, loadHeaders, markRead, sendMdn, viewMessage, viewSource } from './service.js';
import { adjustUnseen, labels as allLabels, trees } from './store.js';
import { cleanLinksEnabled, recordTrackers, setCleanLinks, trackerBanner } from './trackers-ui.js';
import { createScan } from './trackers.js';
import { createUnsubscribe } from './unsubscribe.js';
import { looksLikeBulkMail } from './unsubscribe-model.js';
import { fitFrame } from './frame-fit.js';

// The print window shares this site's origin, so it gets its own policy on top of sanitising: no scripts, no network.
const PRINT_CSP = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'">';

function addressChip(address) {
  const text = addressLabel(address);
  return html`<span class="addr" title="${address.email}">${text}${address.name && address.email ? html` <small>&lt;${address.email}&gt;</small>` : ''}</span>`;
}

function addressLine(label, list) {
  if (list.length === 0) return '';
  return html`<div class="msg-line"><span class="msg-line-label">${label}</span><span class="msg-line-value">${list.map((address, index) => html`${index > 0 ? ', ' : ''}${addressChip(address)}`)}</span></div>`;
}

/**
 * Opens a message into `host`.
 * @param {HTMLElement} host
 * @param {{folder: object, uid: number, mode: 'preview'|'page', ctx: object, header?: object, onChange?: (change: object) => void}} options
 * @returns {{redraw: () => void, destroy: () => void}} `redraw` draws the message again after its flags changed elsewhere
 */
export function mountMessage(host, { folder, uid, mode, ctx, header, onChange }) {
  const page = mode === 'page';
  const state = { view: null, header: header ?? null, parts: null, entries: [], allowRemote: remoteAllowedByPreference(getPreferences().defaults), blocked: 0, trackers: createScan().result(), showTrackers: false, cleanLinks: cleanLinksEnabled(), markup: '', paper: false, fontFace: '', srcdoc: '', showDetails: false, timer: 0, receiptDone: false, flash: new Set() };
  let alive = true;
  let viewer = null;
  const offs = [];
  const ownUid = ctx.session.username;

  const notify = (change) => onChange?.({ ...change, folder, uid });
  const item = () => [{ folder, uid, read: state.header?.read ?? true }];
  const guard = async (task, success) => {
    try {
      await task();
      if (success) toast(success);
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  };

  /**
   * The message document for the reader's current text options (font, size, spacing, contrast) and theme. HTML mail is
   * always drawn on white; plain text has no colors of its own, so it is light on dark in the dark theme and dark on
   * white in the light one.
   */
  const frameFor = () => {
    const { highContrast } = currentLayout();
    const paper = state.paper || document.documentElement.dataset.theme === 'light';
    return frameDocument(state.markup, { allowRemote: state.allowRemote, paper, text: messageTypography(currentLayout()), fontFace: state.fontFace, highContrast });
  };
  /** Loads the message document again when the text options or the theme changed what it looks like. */
  const restyleFrame = () => {
    if (!state.srcdoc) return;
    const next = frameFor();
    if (next === state.srcdoc) return;
    state.srcdoc = next;
    const frame = $('.mail-frame', host);
    if (frame) frame.srcdoc = next;
  };

  async function renderFrame() {
    const bodies = state.parts.bodies;
    if (bodies.length === 0) {
      state.srcdoc = '';
      state.blocked = 0;
      state.trackers = createScan().result();
      return;
    }
    const [{ markup, paper, blocked, trackers }, fontFace] = await Promise.all([renderBodies(bodies, { allowRemote: state.allowRemote, ownUid, cleanLinks: state.cleanLinks }), loadInterFace()]);
    Object.assign(state, { markup, paper, fontFace, blocked, trackers });
    state.srcdoc = frameFor();
  }

  /** Redraws only the tracker banner and its details, so the message frame does not reload. */
  function refreshTrackers() {
    const wrap = $('.tracker-wrap', host);
    if (!wrap) return;
    const focused = wrap.contains(document.activeElement) ? document.activeElement.dataset.act : null;
    wrap.outerHTML = String(trackerBanner(state.trackers, { loaded: state.allowRemote, open: state.showTrackers, cleanLinks: state.cleanLinks }));
    iconize(host);
    if (focused) $(`.tracker-wrap [data-act="${focused}"]`, host)?.focus();
    if (state.showTrackers) $('.tracker-popover', host)?.scrollIntoView({ block: 'nearest' });
  }

  const unsub = createUnsubscribe({
    folder,
    uid,
    ctx,
    sender: () => (state.view ? headerAddresses(state.view).from[0] : undefined) ?? { name: '', email: '' },
    redraw: () => {
      if (alive && state.view) draw();
    },
    onRemoved: () => notify({ type: 'removed' }),
  });

  const cards = createCards({ folder, uid, ctx, invitations: () => state.parts?.invitations ?? [], allowRemote: () => state.allowRemote, imip: imipRun, hint: () => markupHint(state.parts?.bodies ?? []) });

  const pinTitle = (pinned) => (pinned ? 'Unpin' : 'Pin to top');

  /** What the pin snapshot is made from: the list header, or the opened message when the header is missing. */
  const pinSnapshot = () => state.header ?? { subject: state.view?.subject ?? '', from: state.view ? headerAddresses(state.view).from : [] };

  function topActions() {
    const flagged = Boolean(state.header?.flagged);
    const pinned = isPinnedMessage(folder, uid);
    return html`<button type="button" class="icon-button${flagged ? ' is-starred' : ''}" data-act="star" aria-pressed="${flagged}" title="${flagged ? 'Remove star' : 'Add star'}" aria-label="${flagged ? 'Remove star' : 'Add star'}"><span data-icon="star"></span></button>
      <button type="button" class="icon-button${pinned ? ' is-pinned' : ''}" data-act="pin" aria-pressed="${pinned}" title="${pinTitle(pinned)}" aria-label="${pinTitle(pinned)}"><span data-icon="pin"></span></button>
      <button type="button" class="icon-button" data-act="label" title="Labels" aria-label="Labels" aria-haspopup="dialog"><span data-icon="tag"></span></button>
      <button type="button" class="icon-button" data-act="reply" title="Reply" aria-label="Reply"><span data-icon="reply"></span></button>
      <button type="button" class="icon-button" data-act="replyall" title="Reply all" aria-label="Reply all"><span data-icon="reply-all"></span></button>
      <button type="button" class="icon-button" data-act="forward" title="Forward" aria-label="Forward"><span data-icon="forward"></span></button>
      <button type="button" class="icon-button" data-act="archive" title="Archive" aria-label="Archive" ${findArchive(trees().get(folder.accountId) ?? []) ? '' : 'hidden'}><span data-icon="archive"></span></button>
      <button type="button" class="icon-button" data-act="snooze" title="Snooze" aria-label="Snooze" ${isSnoozable(folder) ? '' : 'hidden'}><span data-icon="bell-off"></span></button>
      <button type="button" class="icon-button" data-act="delete" title="Delete" aria-label="Delete"><span data-icon="trash"></span></button>
      <button type="button" class="icon-button" data-act="more" title="More actions" aria-label="More actions" aria-haspopup="menu"><span data-icon="more"></span></button>
      ${page ? '' : html`<a class="icon-button" title="Open full message" aria-label="Open full message" href="${ctx.href('mail', ...fullSegments())}"><span data-icon="arrow-up-right"></span></a>`}`;
  }

  /** The Modern header: the subject with its chips, and print, archive, delete and open in full at the right. */
  function modernHead(subject, tags) {
    const archivable = findArchive(trees().get(folder.accountId) ?? []);
    return html`<div class="md-head"><div class="md-title"><h2 class="md-subject">${subject}</h2>${tags}</div>
      <div class="md-head-actions">
        <button type="button" class="icon-button" data-act="label" title="Labels" aria-label="Labels" aria-haspopup="dialog"><span data-icon="tag"></span></button>
        <button type="button" class="icon-button" data-act="print" title="Print" aria-label="Print"><span data-icon="printer"></span></button>
        <button type="button" class="icon-button" data-act="archive" title="Archive" aria-label="Archive" ${archivable ? '' : 'hidden'}><span data-icon="archive"></span></button>
        <button type="button" class="icon-button" data-act="delete" title="Delete" aria-label="Delete"><span data-icon="trash"></span></button>
        ${page ? '' : html`<a class="icon-button" title="Open full message" aria-label="Open full message" href="${ctx.href('mail', ...fullSegments())}"><span data-icon="arrow-up-right"></span></a>`}
      </div></div>`;
  }

  /** The Modern sender row: avatar, name and address, "to me" with the details toggle, the date with its age, star, reply and more. */
  function modernSender(addresses, sender, view) {
    const me = ownUid.toLowerCase();
    const named = (address) => (address.email.toLowerCase() === me ? 'me' : addressLabel(address));
    const flagged = Boolean(state.header?.flagged);
    const age = relativeAge(Date.parse(view.date ?? ''));
    return html`<div class="md-sender">
      <span class="avatar md-avatar ${avatarColor(sender.email || sender.name)}">${initials(sender.name || sender.email)}</span>
      <div class="md-sender-text">
        <div class="md-from-line">${sender.email ? html`<button type="button" class="contact-chip md-from" data-contact-card="${sender.email}" data-contact-name="${sender.name ?? ''}">${addressLabel(sender) || 'Unknown sender'}</button>` : html`<span class="md-from">${addressLabel(sender) || 'Unknown sender'}</span>`}${sender.name && sender.email ? html` <small class="md-address">&lt;${sender.email}&gt;</small>` : ''}</div>
        <div class="md-to"><span>to ${addresses.to.length > 0 ? addresses.to.slice(0, 3).map((address, index) => html`${index > 0 ? ', ' : ''}${named(address)}`) : 'undisclosed recipients'}${addresses.to.length > 3 ? ` and ${addresses.to.length - 3} more` : ''}</span><button type="button" class="md-toggle" data-act="details" aria-expanded="${state.showDetails}" aria-label="${state.showDetails ? 'Hide details' : 'Show details'}" title="${state.showDetails ? 'Hide details' : 'Show details'}"><span data-icon="chevron-down" class="xs"></span></button>${sender.email ? html`<button type="button" class="link-button filter-like" data-act="filter-sender" ${sieveSupport() === true ? '' : 'hidden'}>Filter messages like this</button>` : ''}</div>
      </div>
      <div class="md-sender-side">
        <time class="md-date">${view.date ?? ''}${age ? ` (${age})` : ''}</time>
        <button type="button" class="icon-button${flagged ? ' is-starred' : ''}" data-act="star" aria-pressed="${flagged}" title="${flagged ? 'Remove star' : 'Add star'}" aria-label="${flagged ? 'Remove star' : 'Add star'}"><span data-icon="star"></span></button>
        <button type="button" class="icon-button" data-act="reply" title="Reply" aria-label="Reply"><span data-icon="reply"></span></button>
        <button type="button" class="icon-button" data-act="more" title="More" aria-label="More actions" aria-haspopup="menu"><span data-icon="more"></span></button>
      </div>
    </div>`;
  }

  const fullSegments = () => [...(folder.accountId === '0' ? [] : [`@${folder.accountId}`]), ...folder.path.split('/'), String(uid)];

  function draw() {
    const view = state.view;
    const addresses = headerAddresses(view);
    const sender = addresses.from[0] ?? { name: '', email: '' };
    const subject = view.subject || '(no subject)';
    const own = state.header ? messageLabels(state.header.labels, allLabels()) : [];
    const fresh = state.flash;
    state.flash = new Set();
    const tags = html`<div class="message-tags">${labelChips(own, { fresh })}${state.parts.attachments.length > 0 ? html`<span class="mail-tag green">${state.parts.attachments.length} ${state.parts.attachments.length === 1 ? 'attachment' : 'attachments'}</span>` : ''}${state.header?.priority.level !== undefined && state.header.priority.level < 3 ? html`<span class="mail-tag orange">High priority</span>` : ''}${view.isDraft ? html`<span class="mail-tag">Draft</span>` : ''}</div>`;
    const zip = state.parts.attachments.length > 1 ? html`<a class="btn small" href="${attachmentsZipUrl(folder, uid)}" download><span data-icon="download"></span> Download all as zip</a>` : '';
    const details = state.showDetails ? html`<div class="msg-details">${addressLine('From', addresses.from)}${addressLine('To', addresses.to)}${addressLine('Cc', addresses.cc)}${addressLine('Bcc', addresses.bcc)}${addressLine('Reply-To', addresses.replyTo)}<div class="msg-line"><span class="msg-line-label">Date</span><span class="msg-line-value">${view.date ?? ''}</span></div></div>` : '';
    const meta = html`<div class="msg-meta">
      <span class="avatar large ${avatarColor(sender.email || sender.name)}">${initials(sender.name || sender.email)}</span>
      <div class="msg-meta-text">
        <div class="msg-from">${sender.email ? html`<button type="button" class="contact-chip" data-contact-card="${sender.email}" data-contact-name="${sender.name ?? ''}"><b>${addressLabel(sender) || 'Unknown sender'}</b></button>` : html`<b>${addressLabel(sender) || 'Unknown sender'}</b>`}${sender.name && sender.email ? html` <small>&lt;${sender.email}&gt;</small>` : ''}</div>
        <div class="msg-to">to ${addresses.to.length > 0 ? addresses.to.slice(0, 2).map((address, index) => html`${index > 0 ? ', ' : ''}${addressLabel(address)}`) : 'undisclosed recipients'}${addresses.to.length > 2 ? ` and ${addresses.to.length - 2} more` : ''}${sender.email ? html` <button type="button" class="link-button filter-like" data-act="filter-sender" ${sieveSupport() === true ? '' : 'hidden'}>Filter messages like this</button>` : ''}</div>
      </div>
      <div class="msg-date"><time>${view.date ?? ''}</time><button type="button" class="link-button" data-act="details" aria-expanded="${state.showDetails}">${state.showDetails ? 'Hide details' : 'Details'}</button></div>
    </div>
    ${details}`;
    const banners = html`
      ${state.view.shouldAskReceipt && !state.receiptDone ? html`<div class="banner" role="status"><span data-icon="mail-open"></span><span>The sender asked to be told when you read this message.</span><span class="banner-actions"><button type="button" class="btn small primary" data-act="mdn">Send receipt</button><button type="button" class="btn small" data-act="mdn-skip">Not now</button></span></div>` : ''}
      ${state.blocked > 0 && !state.allowRemote ? html`<div class="banner" role="status"><span data-icon="shield"></span><span>Images and other remote content are hidden. Loading them tells the sender that you opened this message, when, and your IP address.</span><span class="banner-actions"><button type="button" class="btn small" data-act="remote">Load remote images</button></span></div>` : ''}
      ${trackerBanner(state.trackers, { loaded: state.allowRemote, open: state.showTrackers, cleanLinks: state.cleanLinks })}
      ${unsub.banner()}
      ${state.parts.signed ? html`<div class="banner ${state.parts.signed.valid ? '' : 'warn'}"><span data-icon="${state.parts.signed.valid ? 'check-circle' : 'alert-triangle'}"></span><span>${state.parts.signed.valid ? 'This message is signed and the signature is valid.' : state.parts.signed.message || 'The signature of this message could not be verified.'}</span></div>` : ''}
      ${state.parts.encrypted ? html`<div class="banner ${state.parts.encrypted.decrypted ? '' : 'warn'}"><span data-icon="lock"></span><span>${state.parts.encrypted.decrypted ? 'This message is encrypted.' : 'This message is encrypted and could not be decrypted. Upload your S/MIME certificate in settings.'}</span></div>` : ''}`;
    const bodyArea = state.srcdoc
      ? html`<iframe class="mail-frame" title="Message content" sandbox="allow-popups allow-popups-to-escape-sandbox allow-same-origin" referrerpolicy="no-referrer"></iframe>`
      : html`<p class="msg-empty">This message has no text content.</p>`;
    const attachmentsFirst = Number(getPreferences().defaults.SOGoMailDisplayAttachmentAbove) === 1;
    const attachmentBlock = state.entries.length > 0
      ? html`<section class="msg-attachments" aria-label="Attachments"><div class="attachments-head"><div class="attachments-title">${countLabel(state.entries.length)}</div>${zip}</div>${attachmentCards(state.entries)}</section>`
      : '';
    const bottom = page
      ? html`<div class="message-actions"><button type="button" class="btn primary" data-act="reply"><span data-icon="reply"></span> Reply</button><button type="button" class="btn" data-act="replyall"><span data-icon="reply-all"></span> Reply all</button><button type="button" class="btn" data-act="forward"><span data-icon="forward"></span> Forward</button></div>`
      : '';
    // With the cards above the body there is nothing to jump to; otherwise a chip row above it keeps them in reach of a long message.
    const summary = state.entries.length > 0 && !attachmentsFirst ? attachmentSummary(state.entries) : '';
    const inner = html`${cards.slot()}${summary}${attachmentsFirst ? attachmentBlock : ''}${bodyArea}${attachmentsFirst ? '' : attachmentBlock}`;
    if (currentLayout().layoutStyle === 'modern') {
      const head = modernHead(subject, tags);
      const senderRow = modernSender(addresses, sender, view);
      const bodyClass = page ? 'message-content msg-body md-body' : 'msg-body md-body';
      const answers = html`<div class="md-reply"><button type="button" class="md-pill" data-act="reply"><span data-icon="reply" class="sm"></span> Reply</button><button type="button" class="md-pill" data-act="replyall"><span data-icon="reply-all" class="sm"></span> Reply all</button><button type="button" class="md-pill" data-act="forward"><span data-icon="forward" class="sm"></span> Forward</button></div>`;
      render(host, page
        ? html`<div class="message-layout md-page"><a href="${ctx.href('mail', ...folderRouteSegments())}" class="back-link"><span data-icon="chevron-left"></span> Back to ${folderTitle()}</a><div class="md-msg msg">${head}${banners}${senderRow}${details}<div class="${bodyClass}">${inner}</div>${answers}</div></div>`
        : html`<div class="md-msg msg"><div class="md-scroll">${head}${banners}${senderRow}${details}<div class="${bodyClass}">${inner}</div></div>${answers}</div>`);
    } else if (page) {
      render(host, html`<div class="message-layout">
        <a href="${ctx.href('mail', ...folderRouteSegments())}" class="back-link"><span data-icon="chevron-left"></span> Back to ${folderTitle()}</a>
        <div class="surface-card message-page-card msg">
          <div class="message-head"><div class="msg-head-main"><div class="preview-label">${folderTitle()}</div><h1 class="message-page-title">${subject}</h1>${tags}</div><div class="toolbar-actions msg-toolbar">${topActions()}</div></div>
          ${meta}${banners}<div class="message-content msg-body">${inner}</div>${bottom}
        </div></div>`);
    } else {
      render(host, html`<div class="preview-topbar"><b>Message preview</b><div class="toolbar-actions msg-toolbar">${topActions()}</div></div>
        <div class="preview-scroll msg"><div class="preview-label">${folderTitle()}</div><h2 class="preview-title">${subject}</h2>${tags}${meta}${banners}<div class="msg-body">${inner}</div></div>`);
    }
    iconize(host);
    const frame = $('.mail-frame', host);
    if (frame) {
      fitFrame(frame);
      frame.srcdoc = state.srcdoc;
    }
    cards.attach(host);
  }

  const folderTitle = () => (folder.type === 'folder' ? folder.name : { inbox: 'Inbox', draft: 'Drafts', sent: 'Sent', junk: 'Spam', trash: 'Trash', templates: 'Templates' }[folder.type] ?? folder.name);
  const folderRouteSegments = () => [...(folder.accountId === '0' ? [] : [`@${folder.accountId}`]), ...folder.path.split('/')];

  function scheduleRead() {
    const delay = Number(getPreferences().defaults.SOGoMailAutoMarkAsReadDelay);
    if (state.view.isRead) {
      // With a delay of 0 SOGo marks the message read while it serves it, so its answer already says read when the list row does not yet.
      if (state.header && !state.header.read) markLocalRead();
      return;
    }
    if (delay === 0) {
      markLocalRead();
    } else if (delay > 0) {
      state.timer = window.setTimeout(() => {
        void markRead(folder, uid).then(() => {
          if (alive) markLocalRead();
        }, () => undefined);
      }, delay * 1000);
    }
  }

  function markLocalRead() {
    if (state.header && !state.header.read) {
      state.header.read = true;
      adjustUnseen(folder.accountId, folder.path, -1);
    }
    state.view.isRead = 1;
    notify({ type: 'read' });
  }

  async function load() {
    void cards.start();
    showLoading(host, 'Opening message');
    try {
      const [view, rows] = await Promise.all([viewMessage(folder, uid), state.header ? Promise.resolve(null) : loadHeaders(folder, [uid]).catch(() => null)]);
      if (!alive) return;
      if (rows) state.header = parseHeaderRows(rows)[0] ?? null;
      state.view = view;
      state.parts = collectParts(view.parts, { attachmentsFirst: Number(getPreferences().defaults.SOGoMailDisplayAttachmentAbove) === 1 });
      state.entries = describeAttachments(state.parts.attachments, ownUid);
      await renderFrame();
      if (!alive) return;
      ctx.shell.setTitle(view.subject || 'Message');
      draw();
      scheduleRead();
      recordTrackers(state.trackers, { folderId: folder.id, uid, senderEmail: headerAddresses(view).from[0]?.email ?? '' });
      if (looksLikeBulkMail(state.parts.bodies, state.trackers)) void unsub.inspect();
    } catch (error) {
      if (alive) showError(host, error, () => void load());
    }
  }

  function reply(kind) {
    ctx.navigate(`${ctx.href('compose')}?action=${kind}&account=${encodeURIComponent(folder.accountId)}&folder=${encodeURIComponent(folder.path)}&uid=${uid}`);
  }

  async function remove() {
    const ok = await deleteItems(item());
    if (ok) {
      toast('Message deleted');
      notify({ type: 'removed' });
    }
  }

  async function moveWith(copy) {
    const target = await pickFolder({ title: copy ? 'Copy to folder' : 'Move to folder', confirm: copy ? 'Copy' : 'Move', accountId: folder.accountId, excludeId: copy ? undefined : folder.id });
    if (!target) return;
    await guard(async () => {
      if (copy) await copyItems(item(), target);
      else await moveItems(item(), target);
    }, copy ? 'Message copied' : 'Message moved');
    if (!copy) notify({ type: 'removed' });
  }

  async function junk() {
    const isJunk = folder.type === 'junk';
    const roots = trees().get(folder.accountId) ?? [];
    const destination = isJunk ? findByType(roots, 'inbox') : junkFolder(roots);
    await guard(() => junkItems(item(), !isJunk, destination), isJunk ? 'Moved to the inbox' : 'Marked as spam');
    notify({ type: 'removed' });
  }

  /** The fields of this message a filter can match on. */
  function filterSeed() {
    const addresses = headerAddresses(state.view);
    return { from: addresses.from[0]?.email ?? '', subject: state.view.subject ?? '' };
  }

  async function showSource() {
    try {
      const text = await viewSource(folder, uid);
      openModal({ title: 'Message source', size: 'wide', body: html`<pre class="source-view">${String(text)}</pre>`, actions: [{ label: 'Close', kind: 'primary' }] });
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  }

  function print() {
    const popup = window.open('', '_blank');
    if (!popup) {
      toast('Allow pop-ups to print this message.', 'error');
      return;
    }
    popup.document.open();
    popup.document.write(`${PRINT_CSP}${state.srcdoc || '<p>This message has no text content.</p>'}`);
    popup.document.close();
    // The window only exists to print: close it when the dialog ends, whether the person printed, saved or cancelled.
    popup.addEventListener('afterprint', () => popup.close());
    popup.focus();
    popup.print();
  }

  function snooze() {
    const sender = headerAddresses(state.view).from[0];
    void openSnooze([{ folder, uid, subject: state.view?.subject ?? '', from: sender ? addressLabel(sender) : '' }], () => notify({ type: 'removed' }));
  }

  /**
   * The label panel for this message, opened from one of its buttons. Applying a label draws the message again, which
   * replaces that button, so the panel follows the button that is on screen (for its place and for focus when it closes).
   */
  function openLabels(button) {
    const live = () => $(`[data-act="${button.dataset.act}"]`, host) ?? button;
    const anchor = { getBoundingClientRect: () => live().getBoundingClientRect(), focus: () => live().focus(), contains: (node) => live().contains(node) };
    openLabelPanel(anchor, {
      items: item(),
      flagsOf: () => [state.header?.labels ?? []],
      onApplied: (labelId, add) => {
        if (state.header) state.header.labels = withLabel(state.header.labels, labelId, add);
        if (add) state.flash.add(labelId);
        draw();
        notify({ type: 'flags' });
      },
      message: state.view ? { sender: filterSeed().from, subject: filterSeed().subject } : undefined,
    });
  }

  function moreMenu(anchor) {
    const isJunk = folder.type === 'junk';
    const pinned = isPinnedMessage(folder, uid);
    openMenu(anchor, [
      ...(currentLayout().layoutStyle === 'modern' ? [
        { label: 'Reply all', icon: 'reply-all', onSelect: () => reply('replyall') },
        { label: 'Forward', icon: 'forward', onSelect: () => reply('forward') },
        { label: pinTitle(pinned), icon: 'pin', onSelect: () => announcePin(togglePin(folder, uid, pinSnapshot())) },
        ...(isSnoozable(folder) ? [{ label: 'Snooze...', icon: 'clock', onSelect: () => snooze() }] : []),
        'divider',
      ] : []),
      { label: state.header?.read === false ? 'Mark as read' : 'Mark as unread', icon: 'mail-open', onSelect: () => guard(async () => {
        const read = state.header?.read === false;
        await setRead(item(), read);
        if (state.header) state.header.read = read;
        notify({ type: 'read' });
      }) },
      { label: 'Labels...', icon: 'tag', onSelect: () => openLabels(anchor) },
      ...(sieveSupport() === true ? [{ label: 'Create filter from this message...', icon: 'filter', onSelect: () => openQuickFilter(filterSeed()) }] : []),
      ...(unsub.eligible() ? [{ label: 'Unsubscribe...', icon: 'bell-off', onSelect: () => unsub.start() }] : []),
      'divider',
      { label: 'Move to...', icon: 'folder', onSelect: () => moveWith(false) },
      { label: 'Copy to...', icon: 'copy', onSelect: () => moveWith(true) },
      { label: isJunk ? 'Not spam' : 'Mark as spam', icon: 'ban', onSelect: () => junk() },
      'divider',
      { label: 'View source', icon: 'file-text', onSelect: () => showSource() },
      { label: 'Print', icon: 'printer', onSelect: () => { print(); } },
      { label: 'Download as .eml', icon: 'download', onSelect: () => { window.location.assign(exportMessageUrl(folder, uid)); } },
    ]);
  }

  const themeWatch = new MutationObserver(restyleFrame);
  themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  offs.push(
    () => themeWatch.disconnect(),
    subscribeLayout((next, previous) => {
      if (next.layoutStyle !== previous.layoutStyle && state.view) draw();
      restyleFrame();
    }),
    onPinnedChange(() => {
      const pinned = isPinnedMessage(folder, uid);
      for (const button of host.querySelectorAll('[data-act="pin"]')) {
        button.classList.toggle('is-pinned', pinned);
        button.setAttribute('aria-pressed', String(pinned));
        button.setAttribute('title', pinTitle(pinned));
        button.setAttribute('aria-label', pinTitle(pinned));
      }
    }),
    on(host, 'click', '[data-act]', (event, button) => {
      const act = button.dataset.act;
      if (act === 'reply' || act === 'replyall' || act === 'forward') void reply(act);
      else if (act === 'pin') announcePin(togglePin(folder, uid, pinSnapshot()));
      else if (act === 'label') openLabels(button);
      else if (act === 'star') {
        const next = !state.header?.flagged;
        const show = (flagged) => {
          if (state.header) state.header.flagged = flagged;
          draw();
          notify({ type: 'flags' });
        };
        show(next);
        // The star is drawn at once; when the server does not take it, it goes back to what it was.
        setStarred(item(), next).catch((error) => {
          show(!next);
          toast(errorMessage(error), 'error');
        });
      } else if (act === 'archive') {
        const archive = findArchive(trees().get(folder.accountId) ?? []);
        if (archive) void guard(() => moveItems(item(), archive), 'Message archived').then(() => notify({ type: 'removed' }));
      } else if (act === 'snooze') snooze();
      else if (act === 'print') print();
      else if (act === 'delete') void guard(remove);
      else if (act === 'more') moreMenu(button);
      else if (act === 'filter-sender') void openQuickFilter(filterSeed(), { only: 'from' });
      else if (act === 'trackers') {
        state.showTrackers = !state.showTrackers;
        refreshTrackers();
      } else if (act === 'clean-links') {
        state.cleanLinks = button.checked;
        setCleanLinks(state.cleanLinks);
        void renderFrame().then(() => {
          const frame = $('.mail-frame', host);
          if (alive && frame) frame.srcdoc = state.srcdoc;
          if (alive) refreshTrackers();
        });
      } else if (act.startsWith('unsub-')) unsub.act(act);
      else if (act === 'details') {
        state.showDetails = !state.showDetails;
        draw();
      } else if (act === 'remote') {
        state.allowRemote = true;
        void renderFrame().then(() => {
          if (alive) draw();
        });
      } else if (act === 'mdn' || act === 'mdn-skip') {
        state.receiptDone = true;
        draw();
        if (act === 'mdn') void guard(() => sendMdn(folder, uid), 'Read receipt sent');
      }
    }),
    on(host, 'click', '[data-att-open]', (event, button) => {
      const { items, start } = viewerItems(state.entries, Number(button.dataset.attOpen));
      if (items.length === 0) return;
      viewer?.close();
      viewer = openAttachmentViewer({
        items,
        start,
        onClose: (entry) => {
          viewer = null;
          if (!alive) return;
          // The message may have been drawn again while the viewer was open, which replaces the button that opened it.
          (button.isConnected ? button : $(`[data-att-open="${entry.index}"]`, host))?.focus();
        },
      });
    }),
  );

  /** Escape or a click outside closes the tracker details. */
  const closeTrackers = (event) => {
    if (!state.showTrackers || (event.type === 'keydown' && event.key !== 'Escape')) return;
    if (event.type === 'click' && event.target instanceof Element && event.target.closest('.tracker-wrap')) return;
    state.showTrackers = false;
    refreshTrackers();
  };
  document.addEventListener('click', closeTrackers);
  host.addEventListener('keydown', closeTrackers);
  offs.push(
    () => document.removeEventListener('click', closeTrackers),
    () => host.removeEventListener('keydown', closeTrackers),
  );

  async function imipRun(invitation, action, delegatedTo) {
    if (action === 'deleteFromCalendar') {
      const ok = await confirmDialog({ title: 'Remove from calendar?', message: 'The cancelled event will be removed from your calendar.', confirmLabel: 'Remove', danger: true });
      if (!ok) return;
    }
    try {
      await imipAction(folder, uid, imipSegments(invitation, action), imipBody(action, delegatedTo));
      toast('Calendar updated');
      await load();
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  }

  void load();
  void checkSieveSupport().then((enabled) => {
    if (alive && enabled) for (const button of host.querySelectorAll('[data-act="filter-sender"]')) button.hidden = false;
  });
  return {
    redraw() {
      if (alive && state.view) draw();
    },
    destroy() {
      alive = false;
      cards.destroy();
      viewer?.close();
      unsub.destroy();
      window.clearTimeout(state.timer);
      for (const off of offs) off();
    },
  };
}
