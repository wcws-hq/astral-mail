/**
 * Accounts and identities: the main account (identities, receipts, S/MIME) and external IMAP accounts. Delegation lives in
 * Sharing and delegation. Endpoints (UIxMailAccountActions.m, Account.service.js): GET Mail/<n>/certificate, removeCertificate;
 * POST multipart Mail/<n>/importCertificate with fields `file` and `password`.
 */
import { sogo } from '../../../core/api.js';
import { clone } from '../model/util.js';
import { html, raw } from '../../../core/dom.js';
import { confirmDialog, errorMessage, toast, withPending } from '../../../core/ui.js';
import { initials } from '../../../core/format.js';
import { controls, notice } from '../controls.js';
import { editIdentity } from '../identity-dialog.js';
import { openSignatureDesigner } from '../../signature/designer.js';
import { loadDesigns, saveDesigns, signatureImagesEnabled } from '../../signature/store.js';
import { TEMPLATES, buildSignature, removeDesign } from '../../signature/templates.js';
import { cleanSignatureHtml } from '../signature-editor.js';
import { emptyPictures, loadPictures, picturesMarkup, removePicture } from '../signature-pictures.js';
import { getSession } from '../../../core/session.js';
import {
  accountTooLarge, applyExternalAccounts, applyMainAccount, buildExternalAccounts, buildMainAccountModel, defaultPort, ENCRYPTIONS, newExternalAccount,
  RECEIPT_ACTIONS, toggleDefaultIdentity, validateExternalAccount, validateIdentities,
} from '../model/accounts.js';

const RECEIPT_LABELS = { ignore: 'Never send', send: 'Always send', ask: 'Ask me' };
const RECEIPT_CHOICES = RECEIPT_ACTIONS.map((value) => ({ value, label: RECEIPT_LABELS[value] }));
const ENCRYPTION_LABELS = { none: 'None', ssl: 'SSL', tls: 'TLS' };
const ENCRYPTION_CHOICES = ENCRYPTIONS.map((value) => ({ value, label: ENCRYPTION_LABELS[value] }));
const TOO_BIG = 'Data too big. Please contact technical support.';
const CERT_FILE = /\.(p12|pfx)$/i;
const CERT_MIME = 'application/x-pkcs12';
const SIGNATURE_PREVIEW_CHARS = 90;

function signatureText(markup) {
  if (!markup) return '';
  const text = new DOMParser().parseFromString(markup.replace(/<\s*(?:br|\/p|\/div|\/li)\b[^>]*>/gi, ' '), 'text/html').body.textContent ?? '';
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > SIGNATURE_PREVIEW_CHARS ? `${flat.slice(0, SIGNATURE_PREVIEW_CHARS)}...` : flat;
}

function describeIssue(error, fallback) {
  return errorMessage(error, fallback);
}

/** @param {{store: object, ctx: object}} env */
export function createAccounts(env) {
  const { info } = env.store;
  const htmlSignature = () => env.store.prefs.defaults.SOGoMailComposeMessageType === 'html';
  const maxSize = () => env.store.prefs.defaults.CDefaultsSize;
  const build = () => ({ main: buildMainAccountModel(env.store.prefs.defaults), externals: buildExternalAccounts(env.store.prefs.defaults), draft: null });
  const initial = build();
  const state = { certificate: { loading: false, details: null, error: '' }, hasCertificate: Boolean(initial.main.security && hasStoredCertificate()), pictures: emptyPictures() };

  function hasStoredCertificate() {
    const security = (env.store.prefs.defaults.AuxiliaryMailAccounts ?? [])[0]?.security;
    return Boolean(security?.hasCertificate);
  }
  const identityRules = { customFrom: info.mailCustomFromEnabled, allowedEmails: info.defaultEmailAddresses };
  const identitiesFor = (scope) => (scope === 'main' ? section.model.main.identities : section.model.draft.account.identities);
  const forceFor = (scope) => (scope === 'main' ? section.model.main : section.model.draft.account);
  /** Only the mailbox's own identities are proved: an external account sends through its own server, which has its own say about who may send. */
  const verifyFor = (scope) => (scope === 'main' ? { available: getSession()?.identityVerification === true } : null);

  const section = {
    model: initial,
    reset() {
      section.model = build();
    },
    validate() {
      const { main, draft } = section.model;
      if (draft) {
        const errors = {};
        for (const [key, message] of Object.entries(validateExternalAccount(draft.account, info.mailCustomFromEnabled, info.defaultEmailAddresses))) {
          errors[key.startsWith('account.identities') ? 'draft.identities' : `draft.account.${key}`] = message;
        }
        return errors;
      }
      const errors = {};
      const identityErrors = validateIdentities(main.identities, { ...identityRules, prefix: 'main' });
      if (Object.keys(identityErrors).length > 0) errors['main.identities'] = identityErrors['main.identities'] ?? 'One of your identities is incomplete. Edit it to fix this.';
      if (section.model.externals.some((account) => accountTooLarge(account, maxSize()))) errors.externals = TOO_BIG;
      return errors;
    },
    apply(defaults) {
      applyMainAccount(defaults, section.model.main);
      applyExternalAccounts(defaults, section.model.externals);
    },
    afterRender(host) {
      host.panel.classList.toggle('is-editing', Boolean(section.model.draft));
    },
    onChange(path, _value, host) {
      if (path === 'draft.account.encryption' || path === 'draft.account.smtpEncryption') {
        const account = section.model.draft.account;
        const imap = path === 'draft.account.encryption';
        const input = host.panel.querySelector(`[data-bind="draft.account.${imap ? 'port' : 'smtpPort'}"]`);
        if (input) input.placeholder = String(defaultPort(imap ? 'imap' : 'smtp', imap ? account.encryption : account.smtpEncryption));
      }
    },
    parts: {
      pictures: () => picturesMarkup(state.pictures),
      'identities-main': () => identitiesMarkup('main'),
      'identities-draft': () => identitiesMarkup('draft'),
      designs: () => designsMarkup(),
      externals: () => externalsMarkup(),
      smime: () => smimeMarkup(),
    },
    actions: {
      newIdentity: (button, _event, host) => addIdentity(button.dataset.scope, host),
      newDesign: async (_button, _event, host) => {
        const first = section.model.main.identities[0];
        if (await openSignatureDesigner({ seed: { person: first?.fullName ?? '', email: first?.email ?? '' } })) host.renderPart('designs');
        refreshPictures(host);
      },
      editDesign: async (button, _event, host) => {
        const design = loadDesigns().find((entry) => entry.id === button.dataset.id);
        if (design && (await openSignatureDesigner({ design }))) host.renderPart('designs');
        refreshPictures(host);
      },
      deletePicture: async (button, _event, host) => {
        if (!(await removePicture(state.pictures, button.dataset.name))) return;
        host.renderPart('pictures');
        host.renderPart('designs');
      },
      deleteDesign: async (button, _event, host) => {
        const design = loadDesigns().find((entry) => entry.id === button.dataset.id);
        if (!design) return;
        const confirmed = await confirmDialog({ title: 'Delete this design?', message: `${design.label} will be removed. Signatures you already put in an identity or sent stay as they are.`, confirmLabel: 'Delete design', danger: true });
        if (!confirmed) return;
        saveDesigns(removeDesign(loadDesigns(), design.id));
        host.renderPart('designs');
        host.renderPart('pictures');
      },
      editIdentity: (button, _event, host) => changeIdentity(button.dataset.scope, Number(button.dataset.index), host),
      defaultIdentity(button, _event, host) {
        toggleDefaultIdentity(identitiesFor(button.dataset.scope), Number(button.dataset.index));
        if (!identitiesFor(button.dataset.scope).some((identity) => identity.isDefault)) forceFor(button.dataset.scope).forceDefaultIdentity = false;
        host.renderPart(`identities-${button.dataset.scope}`);
      },
      deleteIdentity(button, _event, host) {
        identitiesFor(button.dataset.scope).splice(Number(button.dataset.index), 1);
        if (!identitiesFor(button.dataset.scope).some((identity) => identity.isDefault)) forceFor(button.dataset.scope).forceDefaultIdentity = false;
        host.renderPart(`identities-${button.dataset.scope}`);
      },
      newAccount(_button, _event, host) {
        section.model.draft = { index: -1, account: newExternalAccount() };
        host.rerender();
        host.panel.querySelector('[data-bind="draft.account.name"]')?.focus();
      },
      editAccount(button, _event, host) {
        const index = Number(button.dataset.index);
        section.model.draft = { index, account: clone(section.model.externals[index]) };
        host.rerender();
      },
      deleteAccount: async (button, _event, host) => {
        const account = section.model.externals[Number(button.dataset.index)];
        const confirmed = await confirmDialog({ title: 'Remove this account?', message: `${account.name} will be removed when you save. Its messages stay on its own server.`, confirmLabel: 'Remove account', danger: true });
        if (!confirmed) return;
        section.model.externals.splice(Number(button.dataset.index), 1);
        host.renderPart('externals');
      },
      cancelAccount(_button, _event, host) {
        section.model.draft = null;
        host.rerender();
      },
      finishAccount(_button, _event, host) {
        const { draft } = section.model;
        host.showErrors();
        const errors = validateExternalAccount(draft.account, info.mailCustomFromEnabled, info.defaultEmailAddresses);
        if (Object.keys(errors).length > 0) {
          toast('Some fields need attention.', 'error');
          return;
        }
        if (accountTooLarge(draft.account, maxSize())) {
          toast(TOO_BIG, 'error');
          return;
        }
        if (draft.index < 0) section.model.externals.push(draft.account);
        else section.model.externals[draft.index] = draft.account;
        section.model.draft = null;
        host.rerender();
      },
      removeCertificate: async (_button, _event, host) => {
        const confirmed = await confirmDialog({ title: 'Remove the S/MIME certificate?', message: 'You will not be able to sign or encrypt messages until you install a new one.', confirmLabel: 'Remove certificate', danger: true });
        if (!confirmed) return;
        await sogo.get(['Mail', 0, 'removeCertificate'], undefined, { expect: 'text' });
        state.hasCertificate = false;
        state.certificate = { loading: false, details: null, error: '' };
        await env.store.refreshPrefs();
        host.renderPart('smime');
        toast('Certificate removed.');
      },
      importCertificate: async (button, _event, host) => {
        const root = button.closest('[data-smime]');
        const file = root.querySelector('input[type="file"]').files[0];
        const password = root.querySelector('input[type="password"]').value;
        if (!file || !CERT_FILE.test(file.name)) throw new Error('Choose a PKCS#12 (.p12 or .pfx) certificate file.');
        if (!password) throw new Error('Enter the certificate import password.');
        const body = new FormData();
        body.append('file', new File([file], file.name, { type: CERT_MIME }));
        body.append('password', password);
        await withPending(button, async () => {
          try {
            state.certificate = { loading: false, details: await sogo.upload(['Mail', 0, 'importCertificate'], body), error: '' };
          } catch (error) {
            throw new Error(error?.status === 507 ? 'The certificate could not be read. Check the file and the password.' : describeIssue(error, 'The certificate could not be installed.'), { cause: error });
          }
          state.hasCertificate = true;
          await env.store.refreshPrefs();
          host.renderPart('smime');
          toast('Certificate installed.');
        });
      },
    },
    mounted(host) {
      void loadCertificate(host);
      refreshPictures(host);
    },
    render() {
      return section.model.draft ? editorMarkup() : listMarkup();
    },
  };

  /** Reads what the person has uploaded for signatures again, for when the designer may have added a picture. */
  function refreshPictures(host) {
    if (signatureImagesEnabled()) void loadPictures(state.pictures, () => host.renderPart('pictures'));
  }

  async function loadCertificate(host) {
    if (!state.hasCertificate || state.certificate.details) return;
    state.certificate = { loading: true, details: null, error: '' };
    host.renderPart('smime');
    try {
      state.certificate = { loading: false, details: await sogo.get(['Mail', 0, 'certificate']), error: '' };
    } catch (error) {
      state.certificate = { loading: false, details: null, error: describeIssue(error, 'The certificate could not be read.') };
    }
    host.renderPart('smime');
  }

  async function addIdentity(scope, host) {
    const identities = identitiesFor(scope);
    const draft = { fullName: identities[0]?.fullName ?? '', email: '', replyTo: '', signature: '', isDefault: false };
    const result = await editIdentity({ identity: draft, isNew: true, htmlSignature: htmlSignature(), verify: verifyFor(scope), ...identityRules });
    if (result) {
      identities.push(result);
      host.renderPart(`identities-${scope}`);
    }
  }

  async function changeIdentity(scope, index, host) {
    const identities = identitiesFor(scope);
    const result = await editIdentity({ identity: identities[index], isNew: false, htmlSignature: htmlSignature(), verify: verifyFor(scope), ...identityRules });
    if (result) {
      identities[index] = result;
      host.renderPart(`identities-${scope}`);
    }
  }

  function designsMarkup() {
    const designs = loadDesigns();
    return html`${designs.length === 0 ? html`<p class="empty-note">No designs yet.</p>` : html`<ul class="row-list">${designs.map((design) => html`<li class="row-item sig-design-item">
        <span class="sig-design-thumb" aria-hidden="true">${raw(cleanSignatureHtml(buildSignature(design, window.location.origin)))}</span>
        <div class="row-main"><b>${design.label}</b><small>${TEMPLATES.find((template) => template.id === design.template)?.label ?? ''}${design.person ? html` &middot; ${design.person}` : ''}</small></div>
        <div class="row-actions">
          <button type="button" class="icon-button" aria-label="Edit ${design.label}" data-action="editDesign" data-id="${design.id}"><span data-icon="edit"></span></button>
          <button type="button" class="icon-button" aria-label="Delete ${design.label}" data-action="deleteDesign" data-id="${design.id}"><span data-icon="trash"></span></button>
        </div></li>`)}</ul>`}
      <div class="list-actions"><button type="button" class="btn small soft" data-action="newDesign"><span data-icon="plus" class="sm"></span>New design</button></div>`;
  }

  function identitiesMarkup(scope) {
    const c = controls(section.model);
    const identities = identitiesFor(scope);
    const prefix = scope === 'main' ? 'main' : 'draft';
    return html`
      ${identities.length === 0 ? html`<p class="empty-note">No identities yet.</p>` : html`<ul class="row-list">${identities.map((identity, index) => html`<li class="row-item">
        <span class="avatar ${identity.isDefault ? 'purple' : 'charcoal'}" aria-hidden="true">${initials(identity.fullName || identity.email)}</span>
        <div class="row-main"><b>${identity.fullName || 'Unnamed'} ${identity.isDefault ? html`<span class="mail-tag">Default</span>` : ''}</b><small>${identity.email}${identity.replyTo ? html` &middot; replies to ${identity.replyTo}` : ''}</small>${identity.signature ? html`<small class="row-preview">${signatureText(identity.signature)}</small>` : ''}</div>
        <div class="row-actions">
          <button type="button" class="icon-button" aria-label="${identity.isDefault ? 'Remove default status from' : 'Make default:'} ${identity.email}" aria-pressed="${identity.isDefault ? 'true' : 'false'}" title="Default identity" data-action="defaultIdentity" data-scope="${scope}" data-index="${index}"><span data-icon="star"></span></button>
          <button type="button" class="icon-button" aria-label="Edit ${identity.email}" data-action="editIdentity" data-scope="${scope}" data-index="${index}"><span data-icon="edit"></span></button>
          <button type="button" class="icon-button" aria-label="Delete ${identity.email}" data-action="deleteIdentity" data-scope="${scope}" data-index="${index}"><span data-icon="trash"></span></button>
        </div></li>`)}</ul>`}
      <span class="field-error" role="alert" data-error-for="${prefix}.identities" hidden></span>
      ${identities.some((identity) => identity.isDefault) ? c.check(scope === 'main' ? 'main.forceDefaultIdentity' : 'draft.account.forceDefaultIdentity', { label: 'Always use the default identity when replying to messages' }) : ''}
      <div class="list-actions"><button type="button" class="btn small soft" data-action="newIdentity" data-scope="${scope}"><span data-icon="plus" class="sm"></span>New identity</button></div>`;
  }

  function receiptsMarkup(base) {
    const c = controls(section.model);
    return html`<div class="settings-subgroup">
      <h3 class="subgroup-title">Return receipts</h3>
      ${c.toggle(`${base}.allow`, { label: 'Allow return receipts for some messages', description: 'When a sender asks to know you read their message. Off means never send one.' })}
      <div class="form-grid three" data-show="${base}.allow">
        ${c.select(`${base}.receiptNonRecipientAction`, RECEIPT_CHOICES, { label: "If I'm not in the To or Cc of the message" })}
        ${c.select(`${base}.receiptOutsideDomainAction`, RECEIPT_CHOICES, { label: 'If the sender is outside my domain' })}
        ${c.select(`${base}.receiptAnyAction`, RECEIPT_CHOICES, { label: 'In all other cases' })}
      </div>
    </div>`;
  }

  function smimeMarkup() {
    const c = controls(section.model);
    const { certificate } = state;
    const lines = (pairs) => (pairs ?? []).map(([label, value]) => html`<div class="kv"><span>${label}</span><b>${value}</b></div>`);
    if (state.hasCertificate) {
      return html`<div data-smime>
        ${certificate.loading ? html`<p class="empty-note">Reading certificate...</p>` : ''}
        ${certificate.error ? html`<p class="field-error">${certificate.error}</p>` : ''}
        ${certificate.details ? html`<div class="cert-grid"><div><h4>Subject</h4>${(certificate.details.emails ?? []).map((email) => html`<div class="kv"><span>Email</span><b>${email}</b></div>`)}${lines(certificate.details.subject)}</div><div><h4>Issuer</h4>${lines(certificate.details.issuer)}</div></div>` : ''}
        ${c.check('main.security.alwaysSign', { label: 'Digitally sign the message by default' })}
        ${c.check('main.security.alwaysEncrypt', { label: 'Always try to encrypt the message' })}
        <div class="list-actions"><button type="button" class="btn small danger" data-action="removeCertificate">Uninstall certificate</button></div>
      </div>`;
    }
    return html`<div data-smime>
      <p class="section-note">No certificate is installed. Choose a PKCS#12 file (.p12 or .pfx) and enter its password.</p>
      <div class="form-grid two">
        <div class="field"><label class="field-label" for="cert-file">Certificate file</label><input class="text-field" id="cert-file" type="file" accept=".p12,.pfx,application/x-pkcs12"></div>
        <div class="field"><label class="field-label" for="cert-password">Import password</label><input class="text-field" id="cert-password" type="password" autocomplete="new-password"></div>
      </div>
      <div class="list-actions"><button type="button" class="btn small soft" data-action="importCertificate">Install certificate</button></div>
    </div>`;
  }

  function externalsMarkup() {
    const { externals } = section.model;
    if (externals.length === 0) return html`<p class="empty-note">No external accounts.</p>`;
    return html`<ul class="row-list">${externals.map((account, index) => html`<li class="row-item">
      <span class="avatar sage" aria-hidden="true">${initials(account.name)}</span>
      <div class="row-main"><b>${account.name}${account.readOnly ? html` <span class="mail-tag orange">Managed by the administrator</span>` : ''}</b><small>${account.userName} on ${account.serverName}${account.port ? `:${account.port}` : ''}</small></div>
      <div class="row-actions">
        <button type="button" class="icon-button" aria-label="Edit ${account.name}" data-action="editAccount" data-index="${index}"><span data-icon="edit"></span></button>
        <button type="button" class="icon-button" aria-label="Remove ${account.name}" data-action="deleteAccount" data-index="${index}" ${account.readOnly ? 'disabled' : ''}><span data-icon="trash"></span></button>
      </div></li>`)}</ul>`;
  }

  function listMarkup() {
    const { main } = section.model;
    const externalsAvailable = info.features.auxiliaryAccountCreation || section.model.externals.length > 0;
    return html`
      <div class="settings-subgroup first">
        <h3 class="subgroup-title">Identities for ${main.name || 'your account'}</h3>
        <p class="section-note">An identity sets the name, address, reply-to and signature used when you write.${main.readOnlyIdentityCount > 0 ? ` ${main.readOnlyIdentityCount} more addresses of your account are managed by the mail server.` : ''}${info.mailCustomFromEnabled ? '' : ' The mail server does not allow custom From names or reply-to addresses.'}</p>
        <div class="part-stack" data-part="identities-main">${identitiesMarkup('main')}</div>
      </div>
      <div class="settings-subgroup">
        <h3 class="subgroup-title">Signature designs</h3>
        <p class="section-note">Pick a template, add your logo and photo, and your details are laid out for you. Choose a design in the signature of an identity, or for a single message in the composer.</p>
        <div class="part-stack" data-part="designs">${designsMarkup()}</div>
      </div>
      ${signatureImagesEnabled() ? html`<div class="settings-subgroup">
        <h3 class="subgroup-title">Signature pictures</h3>
        <p class="section-note">The logos, photos and banners you uploaded for signatures. They are kept on this server at a public address so the people you write to can see them. Deleting one removes it for good.</p>
        <div class="part-stack" data-part="pictures">${picturesMarkup(state.pictures)}</div>
      </div>` : ''}
      ${receiptsMarkup('main.receipts')}
      ${main.security ? html`<div class="settings-subgroup"><h3 class="subgroup-title">S/MIME certificate</h3><div data-part="smime">${smimeMarkup()}</div></div>` : ''}
      <div class="settings-subgroup">
        <h3 class="subgroup-title">Delegation</h3>
        <p class="section-note">Delegates are people who can send mail as you. They are managed with the folders, calendars and address books you share. <a class="inline-link" href="#/settings/sharing">Open Sharing and delegation</a></p>
      </div>
      ${externalsAvailable ? html`<div class="settings-subgroup">
        <h3 class="subgroup-title">External mail accounts</h3>
        <p class="section-note">Read and send mail from other IMAP accounts inside this webmail.</p>
        <div data-part="externals">${externalsMarkup()}</div>
        <span class="field-error" role="alert" data-error-for="externals" hidden></span>
        ${info.features.auxiliaryAccountCreation ? html`<div class="list-actions"><button type="button" class="btn small soft" data-action="newAccount"><span data-icon="plus" class="sm"></span>New mail account</button></div>` : ''}
      </div>` : notice('info', html`<span>External mail accounts are not enabled on this server.</span>`)}`;
  }

  function editorMarkup() {
    const c = controls(section.model);
    const { account } = section.model.draft;
    const base = 'draft.account';
    const imapPlaceholder = String(defaultPort('imap', account.encryption));
    const smtpPlaceholder = String(defaultPort('smtp', account.smtpEncryption));
    return html`
      <div class="editor-bar"><button type="button" class="btn ghost small" data-action="cancelAccount"><span data-icon="chevron-left" class="sm"></span>Back to accounts</button><h3>${section.model.draft.index < 0 ? 'New mail account' : `Edit ${account.name || 'account'}`}</h3></div>
      ${account.readOnly ? notice('info', html`<span>The administrator manages this account. Changes may be reset.</span>`) : ''}
      ${c.text(`${base}.name`, { label: 'Account name', required: true })}
      <div class="settings-subgroup first">
        <h3 class="subgroup-title">Incoming mail (IMAP)</h3>
        <div class="form-grid two">
          ${c.text(`${base}.serverName`, { label: 'Server name', required: true, placeholder: 'imap.example.com' })}
          ${c.text(`${base}.port`, { label: 'Port', type: 'number', min: 1, max: 65535, placeholder: imapPlaceholder })}
        </div>
        ${c.radios(`${base}.encryption`, ENCRYPTION_CHOICES, { label: 'Encryption' })}
      </div>
      <div class="settings-subgroup">
        <h3 class="subgroup-title">Outgoing mail (SMTP)</h3>
        <div class="form-grid two">
          ${c.text(`${base}.smtpServerName`, { label: 'Outgoing server name', placeholder: 'smtp.example.com' })}
          ${c.text(`${base}.smtpPort`, { label: 'Port', type: 'number', min: 1, max: 65535, placeholder: smtpPlaceholder })}
        </div>
        ${c.radios(`${base}.smtpEncryption`, ENCRYPTION_CHOICES, { label: 'Outgoing encryption' })}
        ${c.toggle(`${base}.smtpAuth`, { label: 'SMTP authentication', description: 'Sign in to the outgoing server with the user name and password below.' })}
      </div>
      <div class="settings-subgroup">
        <h3 class="subgroup-title">Sign-in</h3>
        <div class="form-grid two">
          ${c.text(`${base}.userName`, { label: 'User name', required: true })}
          ${c.text(`${base}.password`, { label: 'Password', type: 'password', autocomplete: 'new-password', hint: account.passwordStored ? 'Leave empty to keep the stored password.' : 'Stored on the mail server.' })}
        </div>
      </div>
      <div class="settings-subgroup">
        <h3 class="subgroup-title">Identities</h3>
        <div class="part-stack" data-part="identities-draft">${identitiesMarkup('draft')}</div>
      </div>
      ${receiptsMarkup(`${base}.receipts`)}
      <div class="list-actions"><button type="button" class="btn primary small" data-action="finishAccount">Done</button></div>`;
  }

  return section;
}
