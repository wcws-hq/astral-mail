/**
 * Composer (#/compose). Flow, as in SOGo's own composer: ask the server for a draft (new, reply, reply all, forward or an
 * existing Drafts message), read its editable form, edit locally, then save (POST <draft>/save), attach files (multipart
 * POST to the same URL) and send (POST <draft>/send).
 */
import { getAlerts } from '../../core/alerts.js';
import { $, html, on, render } from '../../core/dom.js';
import { formatBytes, makeFormatter } from '../../core/format.js';
import { iconize } from '../../core/icons.js';
import { getPreferences } from '../../core/prefs.js';
import { href, navigate } from '../../core/router.js';
import { getSession } from '../../core/session.js';
import { confirmDialog, errorMessage, openModal, showError, showLoading, toast, withPending } from '../../core/ui.js';
import { deleteItems } from './actions.js';
import { PRIORITIES, PRIORITY_NORMAL, collectIdentities, fingerprint, mailtoPrefill, pickIdentity, savePayload, swapSignature, validateForSend } from './compose-model.js';
import { createEditor, normalizeHtml } from './editor.js';
import { effectiveTimeZone, scheduleRequest, shortSendTime } from './compose-schedule.js';
import { findByType } from './folders.js';
import { mountRecipientField } from './recipients.js';
import { openScheduleDialog } from './schedule-dialog.js';
import { createScheduled, refreshScheduled, scheduleCredential, scheduleMaxHours, scheduledSendEnabled } from './scheduled-store.js';
import { sendNudgeOffer, showSendNudge, turnOffNudge } from './send-nudge-prompt.js';
import { folderSegments } from './route.js';
import { discardDraft, editDraftMessage, readDraft, removeDraftAttachment, saveDraft, sendDraft, startFromMessage, startNewDraft, uploadDraftAttachment } from './service.js';
import { accountById, accounts, ensureLoaded, trees } from './store.js';
import { mountSnippets } from './compose-snippets.js';
import { mountSignaturePicker } from './compose-signature.js';
import { UNDO_CHOICES, holdSend, readUndoSeconds, undoHint, undoLabel, writeUndoSeconds } from './undo-send.js';
import { followUpHint, parseFollowUpDays, prependNudge } from './followup-model.js';
import { beginFollowUp, followUpOptions } from './followup-send.js';

const KINDS = { reply: 'Reply', replyall: 'Reply', forward: 'Forward' };
const MINUTE_MS = 60_000;
const INPUT_DEBOUNCE_MS = 400;

/** Once SOGo has really accepted a message (after any undo delay): the sent tone, the notice and a refresh of the lists. */
function announceSent() {
  getAlerts()?.playEvent('sent');
  toast('Message sent');
  window.dispatchEvent(new CustomEvent('mail:changed'));
}

function kindOf(query) {
  const action = query.get('action');
  return Object.hasOwn(KINDS, action ?? '') ? action : query.get('draft') === '1' ? 'draft' : 'new';
}

/**
 * Mounts the composer.
 * @param {HTMLElement} container
 * @param {object} ctx
 * @returns {Promise<() => void>} cleanup
 */
export async function mountCompose(container, ctx) {
  const query = ctx.route.query;
  const kind = kindOf(query);
  const defaults = getPreferences().defaults;
  const attachmentLimit = getSession().maxUploadBytes;
  const accountId = query.get('account') ?? '0';
  const origin = query.get('folder') ? { accountId, path: query.get('folder'), uid: Number(query.get('uid')) } : null;
  const state = {
    draft: null,
    model: null,
    identities: [],
    attachments: [],
    uploads: 0,
    savedPrint: '',
    savedUid: null,
    savedAt: '',
    busy: false,
    closed: false,
    forceDefault: false,
    nudged: false,
    followUpDays: 0,
    /** HTML of the design chosen with the Signature button, or null while the sender's own signature is in use. */
    activeSignature: null,
  };
  let editor = null;
  const fields = {};
  const offs = [];
  let autosave = 0;
  let debounceTimer = 0;
  let leaving = false;
  let closeNudge = () => undefined;

  showLoading(container, kind === 'new' ? 'Opening a new message' : 'Preparing your message');

  try {
    await ensureLoaded();
    await openDraft();
  } catch (error) {
    showError(container, error, () => navigate(`${href('compose')}${window.location.hash.includes('?') ? window.location.hash.slice(window.location.hash.indexOf('?')) : ''}`));
    return () => undefined;
  }

  async function openDraft() {
    const account = accountById(accountId) ?? accounts()[0];
    if (!account) throw new Error('No mail account is available.');
    state.identities = collectIdentities(accounts());
    state.forceDefault = Boolean(account.forceDefaultIdentity);
    const wantHtml = String(defaults.SOGoMailComposeMessageType) !== 'text';
    const prefill = mailtoPrefill(query, wantHtml);
    let draft;
    if (kind === 'reply' || kind === 'replyall' || kind === 'forward') {
      if (!origin) throw new Error('The message to answer was not specified.');
      draft = await startFromMessage(origin, origin.uid, kind);
    } else if (kind === 'draft') {
      if (!origin) throw new Error('The draft was not specified.');
      const started = await editDraftMessage(origin, origin.uid);
      draft = { accountId: origin.accountId, mailboxPath: origin.path, draftId: started.draftId };
    } else {
      const request = {};
      if (prefill.to.length > 0) request.mailto = JSON.stringify(prefill.to);
      if (prefill.subject) request.subject = prefill.subject;
      draft = await startNewDraft(account.id, request);
    }
    const data = await readDraft(draft);
    state.draft = { accountId: String(draft.accountId), mailboxPath: String(draft.mailboxPath), draftId: String(draft.draftId) };
    const identity = pickIdentity(state.identities, data.from, state.draft.accountId);
    const isHtml = Boolean(data.isHTML);
    const quoted = prefill.text && kind === 'new' ? `${prefill.text}${String(data.text ?? '')}` : String(data.text ?? '');
    const text = kind === 'reply' && query.get('nudge') === '1' ? prependNudge(quoted, isHtml) : quoted;
    state.model = {
      from: identity ? identity.full : String(data.from ?? ''),
      replyTo: identity?.replyTo || String(data.replyTo ?? ''),
      to: Array.isArray(data.to) ? data.to.map(String) : prefill.to,
      cc: Array.isArray(data.cc) && data.cc.length > 0 ? data.cc.map(String) : prefill.cc,
      bcc: Array.isArray(data.bcc) && data.bcc.length > 0 ? data.bcc.map(String) : prefill.bcc,
      subject: String(data.subject ?? prefill.subject),
      priority: PRIORITY_NORMAL,
      receipt: false,
      isHTML: isHtml,
      text,
      attachments: [],
    };
    state.attachments = (Array.isArray(data.attachmentAttrs) ? data.attachmentAttrs : []).map(toAttachment);
    state.model.attachments = state.attachments;
    state.currentIdentity = identity;
  }

  function toAttachment(attrs) {
    return { id: `${attrs.filename}-${Math.random().toString(36).slice(2)}`, filename: String(attrs.filename), size: Number(attrs.size) || 0, status: 'done', progress: 1 };
  }

  const model = state.model;
  const draftsFolder = () => findByType(trees().get(state.draft.accountId) ?? [], 'draft');
  const titleText = kind === 'new' ? 'New message' : kind === 'draft' ? 'Edit draft' : KINDS[kind] === 'Forward' ? 'Forward message' : 'Reply';
  const undoSeconds = readUndoSeconds();

  const sync = () => {
    model.text = editor ? editor.getContent() : model.text;
    return fingerprint(model);
  };
  const isDirty = () => !state.closed && sync() !== state.savedPrint;

  render(container, html`<div class="compose-view">
    <div class="page-heading"><div><div class="heading-title"><h1>Compose</h1></div></div><button type="button" class="btn ghost" id="closeCompose"><span data-icon="x"></span> Close</button></div>
    <div class="compose-layout">
      <div class="surface-card compose-card" id="composeCard">
        <div class="compose-top"><b>${titleText}</b><div class="toolbar-actions"><span class="save-state" id="saveState" role="status"></span><button class="icon-button" type="button" id="discardCompose" title="Discard message" aria-label="Discard message"><span data-icon="trash"></span></button></div></div>
        <form id="composeForm" novalidate>
          <div class="compose-form">
            <div class="compose-field" id="fromRow"><label for="composeFrom">From</label>${fromControl()}</div>
            <div class="compose-field recipient-row"><div class="recipient-host" id="toHost"></div><span class="compose-field-actions"><button type="button" class="compose-field-action" id="toggleCc" aria-expanded="${model.cc.length > 0}">Cc</button><button type="button" class="compose-field-action" id="toggleBcc" aria-expanded="${model.bcc.length > 0}">Bcc</button></span></div>
            <div class="compose-field recipient-row" id="ccField" ${model.cc.length > 0 ? '' : 'hidden'}><div class="recipient-host" id="ccHost"></div></div>
            <div class="compose-field recipient-row" id="bccField" ${model.bcc.length > 0 ? '' : 'hidden'}><div class="recipient-host" id="bccHost"></div></div>
            <div class="compose-field"><label for="composeSubject">Subject</label><input id="composeSubject" type="text" placeholder="What's this about?" autocomplete="off" value="${model.subject}"></div>
            <div id="editorHost"></div>
            <div id="attachedPills" class="attachment-pills" aria-live="polite"></div>
          </div>
          <div class="send-nudge-host" id="sendNudgeHost" role="status"></div>
          <div class="compose-foot"><div class="compose-foot-left"><button class="icon-button outlined" id="attachButton" type="button" title="Attach file" aria-label="Attach file"><span data-icon="paperclip"></span></button><button class="btn" id="snippetsButton" type="button" aria-haspopup="menu" aria-expanded="false"><span data-icon="file-text"></span> Snippets</button>${model.isHTML ? html`<button class="btn" id="signatureButton" type="button" aria-haspopup="menu" aria-expanded="false"><span data-icon="pen-line"></span> Signature</button>` : ''}<input id="composeAttachments" type="file" multiple class="visually-hidden" tabindex="-1"><span class="field-hint attach-hint">Files up to ${formatBytes(attachmentLimit)}</span></div>
            <div class="compose-foot-right"><button class="btn" type="button" id="saveDraft">Save draft</button>${scheduledSendEnabled() ? html`<button class="btn" type="button" id="scheduleButton"><span data-icon="clock"></span> Schedule send</button>` : ''}<button class="btn primary" type="submit" id="sendButton">Send message <span data-icon="send"></span></button></div></div>
        </form>
      </div>
      <aside class="compose-side">
        <div class="surface-card insight-card"><h3>Message options</h3>
          <label class="field-label" for="composePriority">Priority</label>
          <select id="composePriority" class="text-field">${PRIORITIES.map((item) => html`<option value="${item.level}" ${item.level === model.priority ? 'selected' : ''}>${item.label}</option>`)}</select>
          <label class="field-label" for="composeUndo">Undo send</label>
          <select id="composeUndo" class="text-field" aria-describedby="undoHint">${UNDO_CHOICES.map((seconds) => html`<option value="${seconds}" ${seconds === undoSeconds ? 'selected' : ''}>${undoLabel(seconds)}</option>`)}</select>
          <span class="field-hint" id="undoHint">${undoHint(undoSeconds)}</span>
          ${followUpOptions(state.followUpDays)}
          <label class="settings-row"><span><b>Ask for a read receipt</b><p>You are told when the recipient opens the message, if their mail program allows it.</p></span><input class="switch" type="checkbox" id="composeReceipt" ${model.receipt ? 'checked' : ''}></label>
        </div>
        <div class="privacy-note"><span data-icon="shield" class="sm"></span> Sent through your mail server</div>
      </aside>
    </div></div>`);
  iconize(container);
  // The send later prompt needs to know whether scheduled send works; the status normally arrives with the sidebar.
  if (scheduledSendEnabled() && scheduleCredential() === null) void refreshScheduled().catch(() => undefined);

  function fromControl() {
    const options = state.identities.filter((identity) => identity.accountId === state.draft.accountId);
    const list = options.length > 0 ? options : state.identities;
    if (list.length <= 1) return html`<input id="composeFrom" type="text" value="${model.from}" readonly>`;
    return html`<select id="composeFrom" class="from-select" ${state.forceDefault ? 'disabled' : ''}>${list.map((identity) => html`<option value="${identity.full}" ${identity.full === model.from ? 'selected' : ''}>${identity.full}</option>`)}</select>`;
  }

  for (const name of ['to', 'cc', 'bcc']) {
    fields[name] = mountRecipientField($(`#${name}Host`, container), {
      id: `compose${name[0].toUpperCase()}${name.slice(1)}`,
      label: name === 'to' ? 'To' : name === 'cc' ? 'Cc' : 'Bcc',
      getList: () => model[name],
      setList: (list) => {
        model[name] = list;
        updateSaveState();
      },
      placeholder: name === 'to' ? 'name@example.com' : '',
    });
  }

  editor = createEditor($('#editorHost', container), { isHtml: model.isHTML, fontSize: Number(defaults.SOGoMailComposeFontSize) || 0, onChange: () => schedule() });
  editor.setContent(model.text);
  model.text = editor.getContent();
  const unmountSnippets = mountSnippets({
    button: $('#snippetsButton', container),
    getEditor: () => editor,
    getSubject: () => model.subject,
    setSubject: (value) => {
      model.subject = value;
      $('#composeSubject', container).value = value;
      updateSaveState();
    },
  });
  const unmountSignature = model.isHTML
    ? mountSignaturePicker({
        button: $('#signatureButton', container),
        getSeed: () => ({ person: state.currentIdentity?.fullName ?? '', email: state.currentIdentity?.email ?? '' }),
        onPick: pickSignature,
      })
    : () => undefined;
  state.savedPrint = fingerprint(model);
  drawAttachments();
  if (kind === 'new' && model.to.length === 0) fields.to.focus();
  else editor.placeCaret(kind === 'forward' || defaults.SOGoMailReplyPlacement === 'above');

  function schedule() {
    window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(updateSaveState, INPUT_DEBOUNCE_MS);
  }

  function updateSaveState() {
    const label = $('#saveState', container);
    if (!label) return;
    if (state.busy) label.textContent = 'Saving...';
    else if (isDirty()) label.textContent = state.savedAt ? `Unsaved changes (last saved ${state.savedAt})` : 'Unsaved changes';
    else label.textContent = state.savedAt ? `Saved ${state.savedAt}` : '';
  }

  function drawAttachments() {
    render($('#attachedPills', container), html`${state.attachments.map((item) => html`<span class="attachment-pill${item.status === 'error' ? ' failed' : ''}"><span data-icon="paperclip" class="xs"></span><span class="pill-name" title="${item.filename}">${item.filename}</span><small>${item.status === 'uploading' ? `${Math.round(item.progress * 100)}%` : formatBytes(item.size)}</small>${item.status === 'uploading' ? html`<span class="pill-progress" style="--p:${Math.round(item.progress * 100)}%"></span>` : ''}<button type="button" data-remove-attachment="${item.id}" aria-label="Remove ${item.filename}"><span data-icon="x" class="xs"></span></button></span>`)}`);
    iconize($('#attachedPills', container));
    $('#sendButton', container).disabled = state.uploads > 0;
    const scheduleButton = $('#scheduleButton', container);
    if (scheduleButton) scheduleButton.disabled = state.uploads > 0;
  }

  function nowLabel() {
    return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date());
  }

  /** Saves the draft. Returns true when it was stored. */
  async function persist({ quiet = false } = {}) {
    for (const name of ['to', 'cc', 'bcc']) if (!fields[name].commit()) return false;
    state.busy = true;
    updateSaveState();
    try {
      sync();
      const response = await saveDraft(state.draft, savePayload(model));
      if (response?.uid !== undefined) state.savedUid = Number(response.uid);
      state.savedPrint = fingerprint(model);
      state.savedAt = nowLabel();
      if (!quiet) toast('Draft saved');
      return true;
    } catch (error) {
      toast(errorMessage(error), 'error');
      return false;
    } finally {
      state.busy = false;
      updateSaveState();
    }
  }

  function leave(path) {
    leaving = true;
    state.closed = true;
    const target = origin && kind !== 'draft' ? href('mail', ...folderSegments(origin.accountId, origin.path)) : href('mail', ...(path ?? ['INBOX']));
    navigate(target);
  }

  /** Checks the message the way Send does. Returns false, after telling the person, when it should not go out. */
  async function readyToSend(verb, subjectConfirmed = false) {
    for (const name of ['to', 'cc', 'bcc']) if (!fields[name].commit()) return false;
    sync();
    const problem = validateForSend(model);
    if (problem) {
      toast(problem, 'error');
      return false;
    }
    if (model.subject.trim() === '' && !subjectConfirmed) return confirmDialog({ title: `${verb} without a subject?`, message: 'This message has no subject.', confirmLabel: `${verb} anyway` });
    return true;
  }

  /**
   * Holds the message for the undo delay and then sends it. The draft is saved first, so Undo can reopen it from Drafts and
   * a failed send, or a lost page, leaves the message safe there. Nothing is posted to SOGo's send action until the delay ends.
   */
  function holdMessage(seconds, tracker) {
    const held = { draft: { ...state.draft }, payload: savePayload(model) };
    const drafts = draftsFolder();
    const folderPath = drafts?.path ?? 'Drafts';
    const reopen = state.savedUid === null
      ? href('mail', ...folderSegments(held.draft.accountId, folderPath))
      : `${href('compose')}?draft=1&account=${encodeURIComponent(held.draft.accountId)}&folder=${encodeURIComponent(folderPath)}&uid=${state.savedUid}`;
    holdSend({
      seconds,
      send: async () => {
        await tracker?.prepare();
        const response = await sendDraft(held.draft, held.payload);
        if (response?.status && response.status !== 'success') throw new Error(response.message || 'The message could not be sent.');
        void tracker?.register();
        return response;
      },
      onSent: announceSent,
      onFailed: (error) => {
        toast(`${errorMessage(error)} Your message is saved in Drafts.`, 'error');
        window.dispatchEvent(new CustomEvent('mail:changed'));
      },
      onUndo: () => {
        navigate(reopen);
        toast('Sending cancelled');
      },
    });
  }

  /**
   * When sending in the person's quiet hours, offers to schedule for the next working morning instead. Asked once per draft,
   * and never blocks: pressing Send again, or "Send now", sends. Returns true while the offer is showing.
   */
  function offerSendLater() {
    if (state.nudged) return false;
    const offer = sendNudgeOffer(defaults);
    if (offer === null) return false;
    state.nudged = true;
    closeNudge = showSendNudge($('#sendNudgeHost', container), offer, {
      onSchedule: () => void scheduleSend({ suggestion: offer, subjectConfirmed: true }),
      onSend: () => void send($('#sendButton', container), { subjectConfirmed: true }),
      onTurnOff: () => {
        turnOffNudge();
        toast('Send later suggestions are off. You can turn them on again in Settings.');
      },
    });
    return true;
  }

  async function send(button, { subjectConfirmed = false } = {}) {
    closeNudge();
    if (!(await readyToSend('Send', subjectConfirmed)) || offerSendLater()) return;
    const seconds = readUndoSeconds();
    const tracker = beginFollowUp({ days: state.followUpDays, subject: model.subject, lists: [model.to, model.cc, model.bcc] });
    await withPending(button, async () => {
      try {
        if (seconds === 0) {
          await tracker?.prepare();
          const response = await sendDraft(state.draft, savePayload(model));
          if (response?.status && response.status !== 'success') throw new Error(response.message || 'The message could not be sent.');
          void tracker?.register();
          state.closed = true;
          announceSent();
          leave(['INBOX']);
          return;
        }
        if (!(await persist({ quiet: true }))) return;
        holdMessage(seconds, tracker);
        state.closed = true;
        window.dispatchEvent(new CustomEvent('mail:changed'));
        leave(['INBOX']);
      } catch (error) {
        toast(errorMessage(error), 'error');
      }
    });
  }

  /** Opens the schedule dialog; once a time is chosen the draft is saved and the backend keeps the send request for that time. */
  async function scheduleSend({ suggestion, subjectConfirmed = false } = {}) {
    if (state.uploads > 0 || !(await readyToSend('Schedule', subjectConfirmed))) return;
    closeNudge();
    const formatter = makeFormatter(suggestion ? { ...defaults, SOGoTimeZone: suggestion.timeZone } : defaults);
    const timeZone = effectiveTimeZone(formatter.timeZone);
    openScheduleDialog({
      defaults,
      maxHours: scheduleMaxHours(),
      suggestedAt: suggestion?.at,
      timeZone: suggestion?.timeZone,
      onSchedule: async (sendAt) => {
        if (!(await persist({ quiet: true }))) return false;
        const drafts = draftsFolder();
        await createScheduled(scheduleRequest(state.draft, model, sendAt, { folder: drafts?.path ?? 'Drafts', uid: state.savedUid }));
        state.closed = true;
        toast(`Scheduled for ${shortSendTime(sendAt, formatter, timeZone)}`);
        window.dispatchEvent(new CustomEvent('mail:changed'));
        leave(['INBOX']);
        return true;
      },
    });
  }

  async function discard() {
    const ok = await confirmDialog({ title: 'Discard this message?', message: 'The draft will be deleted.', confirmLabel: 'Discard', danger: true });
    if (!ok) return;
    try {
      const folder = draftsFolder();
      if (state.savedUid !== null && folder) await deleteItems([{ folder, uid: state.savedUid }]);
      await discardDraft(state.draft).catch(() => undefined);
      state.closed = true;
      window.dispatchEvent(new CustomEvent('mail:changed'));
      leave(['INBOX']);
    } catch (error) {
      toast(errorMessage(error), 'error');
    }
  }

  function upload(file) {
    if (file.size > attachmentLimit) {
      toast(`${file.name} is larger than ${formatBytes(attachmentLimit)}.`, 'error');
      return;
    }
    const item = { id: `${file.name}-${Math.random().toString(36).slice(2)}`, filename: file.name, size: file.size, status: 'uploading', progress: 0 };
    state.attachments.push(item);
    state.uploads += 1;
    drawAttachments();
    uploadDraftAttachment(state.draft, file, (fraction) => {
      item.progress = fraction;
      drawAttachments();
    }).then((response) => {
      const stored = response?.lastAttachmentAttrs?.[0];
      if (response?.uid !== undefined) state.savedUid = Number(response.uid);
      item.status = 'done';
      item.progress = 1;
      if (stored) {
        item.filename = String(stored.filename);
        item.size = Number(stored.size) || item.size;
      }
    }, (error) => {
      state.attachments.splice(state.attachments.indexOf(item), 1);
      toast(`${file.name}: ${errorMessage(error)}`, 'error');
    }).finally(() => {
      state.uploads -= 1;
      drawAttachments();
      updateSaveState();
    });
  }

  /**
   * Switches the signature of this message (the Signature button): 'identity' puts back the one set for the sender,
   * 'none' takes it out, anything else is the HTML of a design. Replaces the signature that is in the text now.
   */
  function pickSignature(choice) {
    const identity = state.currentIdentity;
    const next = choice === 'identity' ? (identity?.signature ?? '') : choice === 'none' ? '' : choice;
    const normalize = (signature) => ({ signature: normalizeHtml(signature) });
    sync();
    // The button is the person's own request, so it applies whatever the "use a signature on ..." preferences say.
    const always = { ...defaults, SOGoMailUseSignatureOnNew: 1, SOGoMailUseSignatureOnReply: 1, SOGoMailUseSignatureOnForward: 1 };
    const text = swapSignature(model.text, normalize(state.activeSignature ?? identity?.signature ?? ''), normalize(next), { html: true, kind: kind === 'draft' ? 'new' : kind, defaults: always });
    state.activeSignature = choice === 'identity' ? null : next;
    if (text !== model.text) {
      editor.setContent(text);
      model.text = editor.getContent();
    }
    updateSaveState();
  }

  function switchIdentity(full) {
    const next = state.identities.find((identity) => identity.full === full);
    if (!next) return;
    const normalize = (identity) => (identity ? { ...identity, signature: model.isHTML ? normalizeHtml(identity.signature) : identity.signature } : identity);
    sync();
    const previousIdentity = state.currentIdentity ? { ...state.currentIdentity, signature: state.activeSignature ?? state.currentIdentity.signature } : state.currentIdentity;
    const text = swapSignature(model.text, normalize(previousIdentity), normalize(next), { html: model.isHTML, kind: kind === 'draft' ? 'none' : kind, defaults });
    state.activeSignature = null;
    state.currentIdentity = next;
    model.from = next.full;
    model.replyTo = next.replyTo;
    if (text !== model.text) {
      editor.setContent(text);
      model.text = editor.getContent();
    }
    updateSaveState();
  }

  offs.push(
    on(container, 'change', '#composeFrom', (event, select) => switchIdentity(select.value)),
    on(container, 'input', '#composeSubject', (event, input) => {
      model.subject = input.value;
      schedule();
    }),
    on(container, 'change', '#composePriority', (event, select) => {
      model.priority = Number(select.value);
      updateSaveState();
    }),
    on(container, 'change', '#composeReceipt', (event, input) => {
      model.receipt = input.checked;
      updateSaveState();
    }),
    on(container, 'change', '#composeUndo', (event, select) => {
      const seconds = Number(select.value);
      writeUndoSeconds(seconds);
      $('#undoHint', container).textContent = undoHint(seconds);
    }),
    on(container, 'change', '#composeFollowUp', (event, select) => {
      state.followUpDays = parseFollowUpDays(select.value);
      $('#followUpHint', container).textContent = followUpHint(state.followUpDays);
    }),
    on(container, 'click', '#toggleCc', (event, button) => {
      $('#ccField', container).hidden = !$('#ccField', container).hidden;
      button.setAttribute('aria-expanded', String(!$('#ccField', container).hidden));
      if (!$('#ccField', container).hidden) fields.cc.focus();
    }),
    on(container, 'click', '#toggleBcc', (event, button) => {
      $('#bccField', container).hidden = !$('#bccField', container).hidden;
      button.setAttribute('aria-expanded', String(!$('#bccField', container).hidden));
      if (!$('#bccField', container).hidden) fields.bcc.focus();
    }),
    on(container, 'click', '#attachButton', () => $('#composeAttachments', container).click()),
    on(container, 'change', '#composeAttachments', (event, input) => {
      for (const file of input.files ?? []) upload(file);
      input.value = '';
    }),
    on(container, 'click', '[data-remove-attachment]', async (event, button) => {
      const item = state.attachments.find((entry) => entry.id === button.dataset.removeAttachment);
      if (!item) return;
      if (item.status === 'done') {
        try {
          await removeDraftAttachment(state.draft, item.filename);
        } catch (error) {
          toast(errorMessage(error), 'error');
          return;
        }
      }
      state.attachments.splice(state.attachments.indexOf(item), 1);
      drawAttachments();
      updateSaveState();
    }),
    on(container, 'click', '#saveDraft', (event, button) => void withPending(button, () => persist())),
    on(container, 'click', '#discardCompose', () => void discard()),
    on(container, 'click', '#closeCompose', () => void requestLeave(() => leave())),
    on(container, 'click', '#scheduleButton', () => void scheduleSend()),
    on(container, 'submit', '#composeForm', (event, form) => {
      event.preventDefault();
      void send($('#sendButton', form));
    }),
    on(container, 'dragover', '#composeCard', (event) => event.preventDefault()),
    on(container, 'drop', '#composeCard', (event) => {
      event.preventDefault();
      for (const file of event.dataTransfer?.files ?? []) upload(file);
    }),
  );

  /** Asks what to do with unsaved changes before leaving by a link or the Close button. */
  async function requestLeave(proceed) {
    if (!isDirty()) {
      proceed();
      return;
    }
    openModal({
      title: 'Leave this message?',
      body: html`<p class="modal-message">You have changes that are not saved.</p>`,
      actions: [
        { label: 'Keep editing' },
        { label: 'Discard changes', kind: 'danger', onClick: () => { state.closed = true; proceed(); } },
        { label: 'Save draft and leave', kind: 'primary', onClick: async () => { if (!(await persist({ quiet: true }))) return false; proceed(); return true; } },
      ],
    });
  }

  const onLinkClick = (event) => {
    const link = event.target instanceof Element ? event.target.closest('a[href^="#/"]') : null;
    if (!link || link.getAttribute('href') === window.location.hash || !isDirty()) return;
    event.preventDefault();
    const target = link.getAttribute('href');
    void requestLeave(() => {
      leaving = true;
      navigate(target);
    });
  };
  const onBeforeUnload = (event) => {
    if (isDirty()) {
      event.preventDefault();
      event.returnValue = '';
    }
  };
  document.addEventListener('click', onLinkClick, true);
  window.addEventListener('beforeunload', onBeforeUnload);

  const autosaveMinutes = Number.parseInt(String(defaults.SOGoMailAutoSave), 10);
  if (Number.isFinite(autosaveMinutes) && autosaveMinutes > 0) {
    autosave = window.setInterval(() => {
      if (!state.busy && isDirty() && model.to.length + model.subject.length + model.text.length > 0) void persist({ quiet: true });
    }, autosaveMinutes * MINUTE_MS);
  }
  updateSaveState();
  ctx.shell.setTitle(titleText);

  return () => {
    document.removeEventListener('click', onLinkClick, true);
    window.removeEventListener('beforeunload', onBeforeUnload);
    window.clearInterval(autosave);
    window.clearTimeout(debounceTimer);
    for (const off of offs) off();
    for (const field of Object.values(fields)) field.destroy();
    unmountSnippets();
    unmountSignature();
    editor?.destroy();
    if (!leaving && !state.closed && isDirty()) {
      void saveDraft(state.draft, savePayload(model)).then(() => {
        toast('Draft saved');
        window.dispatchEvent(new CustomEvent('mail:changed'));
      }, () => undefined);
    }
  };
}
