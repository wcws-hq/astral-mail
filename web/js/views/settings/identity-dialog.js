/**
 * Dialog to add or change one identity (UIxAccountEditor.wox, identity card). When the server does not allow custom
 * From addresses (SOGoMailCustomFromEnabled off) only the name is read-only and the email must be one of the
 * user's own addresses, as in AccountDialogController.customFromIsReadonly().
 *
 * A new From address has to be proved first (identity-verify.js): Save stays off until the person has typed the code
 * that was emailed to it. Addresses the mailbox already owns, and addresses of an identity that is only being edited, need no proof.
 */
import { html } from '../../core/dom.js';
import { openModal } from '../../core/ui.js';
import { validateIdentities } from './model/accounts.js';
import { createIdentityVerifier } from './identity-verify.js';
import { createSignatureEditor } from './signature-editor.js';
import { openSignatureDesigner } from '../signature/designer.js';

/**
 * @param {{identity: object, isNew: boolean, customFrom: boolean, allowedEmails: string[], htmlSignature: boolean, verify: {available: boolean} | null}} options
 *   `verify`: null when addresses are not checked here (an external account sends through its own server); `available` says whether this server can email codes.
 * @returns {Promise<object|null>} the edited identity, or null when cancelled
 */
export function editIdentity({ identity, isNew, customFrom, allowedEmails, htmlSignature, verify }) {
  return new Promise((resolve) => {
    let editor = null;
    let verifier = null;
    let settled = false;
    const finish = (value) => {
      if (!settled) {
        settled = true;
        editor?.destroy();
        verifier?.destroy();
        resolve(value);
      }
    };
    const emailField = customFrom
      ? html`<input class="text-field" id="identity-email" name="email" type="email" autocomplete="off" list="identity-emails" value="${identity.email}"><datalist id="identity-emails">${allowedEmails.map((address) => html`<option value="${address}"></option>`)}</datalist>`
      : html`<select class="text-field" id="identity-email" name="email">${[...new Set([identity.email, ...allowedEmails].filter(Boolean))].map((address) => html`<option value="${address}" ${address === identity.email ? 'selected' : ''}>${address}</option>`)}</select>`;
    const dialog = openModal({
      title: isNew ? 'New identity' : 'Edit identity',
      size: 'wide',
      body: html`
        <div class="field"><label class="field-label" for="identity-name">Full name</label>
          <input class="text-field" id="identity-name" name="fullName" type="text" autocomplete="off" value="${identity.fullName}" ${customFrom ? '' : 'disabled'}></div>
        <div class="field"><label class="field-label" for="identity-email">Email</label>${emailField}</div>
        <div class="verify" data-verify hidden></div>
        ${customFrom ? html`<div class="field"><label class="field-label" for="identity-reply">Reply-to email</label>
          <input class="text-field" id="identity-reply" name="replyTo" type="email" autocomplete="off" value="${identity.replyTo}"><small class="field-hint">Optional. Replies go here instead of the From address.</small></div>` : ''}
        <div class="field"><span class="field-label" id="identity-signature-label">Signature</span><div data-signature></div>
          ${htmlSignature ? html`<div class="sig-design-row"><button type="button" class="btn small" data-design-signature><span data-icon="sparkles" class="sm"></span>Design a signature</button><small class="field-hint">Choose a template, add your logo and photo, and it is laid out for you.</small></div>` : ''}</div>`,
      actions: [
        { label: 'Cancel', onClick: () => finish(null) },
        {
          label: isNew ? 'Add identity' : 'Save identity',
          kind: 'primary',
          async onClick(_event, current) {
            try {
              await verifier?.confirmBeforeSave();
            } catch (error) {
              // The dialog turns the button back on once this returns; look again after that.
              window.setTimeout(syncSave, 0);
              throw error;
            }
            const data = new FormData(current.form);
            const next = {
              ...identity,
              fullName: customFrom ? String(data.get('fullName') ?? '') : identity.fullName,
              email: String(data.get('email') ?? ''),
              replyTo: customFrom ? String(data.get('replyTo') ?? '') : identity.replyTo,
              signature: editor.getValue(),
            };
            const errors = validateIdentities([next], { customFrom, allowedEmails, prefix: 'identity' });
            const first = Object.values(errors)[0];
            if (first) throw new Error(first);
            finish(next);
            return true;
          },
        },
      ],
      onClose: () => finish(null),
    });
    const saveButton = dialog.form.querySelector('.form-actions .primary');
    const emailValue = () => String(new FormData(dialog.form).get('email') ?? '');
    /** Save is off while the address in the field still has to be proved. */
    function syncSave() {
      const allowed = verifier?.allowsSave() ?? true;
      saveButton.disabled = !allowed;
      saveButton.title = allowed ? '' : 'Verify the address first';
    }
    if (verify) {
      verifier = createIdentityVerifier(dialog.form.querySelector('[data-verify]'), {
        enabled: verify.available,
        customFrom,
        original: identity.email,
        allowedEmails,
        getEmail: emailValue,
        onChange: syncSave,
      });
      dialog.form.querySelector('#identity-email').addEventListener('input', () => verifier.followEmail());
      syncSave();
    }
    editor = createSignatureEditor(dialog.form.querySelector('[data-signature]'), { html: htmlSignature, value: identity.signature, label: 'Signature' });
    dialog.form.querySelector('[data-design-signature]')?.addEventListener('click', () => {
      const data = new FormData(dialog.form);
      const seed = { person: String(data.get('fullName') ?? identity.fullName), email: String(data.get('email') ?? identity.email) };
      void openSignatureDesigner({ seed, onUse: (markup) => editor.setValue(markup) });
    });
  });
}
