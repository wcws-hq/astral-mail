/**
 * The "Verify this address" step of the identity dialog: the server emails a one-time code to the address, the person
 * types it back, and the server answers with a short-lived signed proof. The dialog keeps Save disabled until it holds a
 * proof for the address in the field. Endpoints: POST /api/identity-verification/start, /confirm and /check
 * (server/identity-verify-routes.ts).
 *
 * This is how the page holds a person to the check. SOGo saves the identity straight from the browser, so the server
 * cannot refuse an unverified save, and mailcow decides who may send as which address ("Identity verification" in docs/reference.md).
 */
import { request } from '../../core/api.js';
import { $, html, on, render } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { errorMessage } from '../../core/ui.js';
import { codeProblem, CODE_LENGTH, needsVerification, normalizeAddress, proofFits, unverifiedByServer } from './model/identity-verify.js';

const ROUTE = '/api/identity-verification';
const SECOND_MS = 1000;
const SCHEDULED_SEND_SETTINGS = '#/settings/scheduled-send';

const post = (route, json) => request(`${ROUTE}/${route}`, { method: 'POST', json });

/**
 * Puts the step into `root` (an empty element of the dialog) and follows the address field.
 * @param {HTMLElement} root where the step is drawn
 * @param {{enabled: boolean, customFrom: boolean, original: string, allowedEmails: string[], getEmail: () => string, onChange: () => void}} options
 *   `enabled`: the server can email codes. `original`: the address the identity had when the dialog opened ('' for a new one).
 *   `onChange` is called whenever whether the identity may be saved has changed.
 */
export function createIdentityVerifier(root, { enabled, customFrom, original, allowedEmails, getEmail, onChange }) {
  /** @type {{email: string, token: string, expiresAt: number} | null} */
  let proof = null;
  /** The address a code was sent to, once it was: the code field is for it, and only it. */
  let sentTo = '';
  let busy = '';
  let message = { tone: 'hint', text: '' };
  let waitSeconds = 0;
  let timer = 0;
  let notRequiredFor = '';

  const facts = () => ({ enabled, customFrom, email: getEmail(), original, allowedEmails });
  const required = () => needsVerification(facts());
  const verified = () => proofFits(proof, getEmail());

  const stopCountdown = () => {
    window.clearInterval(timer);
    timer = 0;
  };
  /** What the send button says: it counts down while the server will not take another request. */
  const sendLabel = (again) => {
    if (busy === 'send') return 'Sending...';
    const text = again ? 'Send a new code' : 'Send a code';
    return waitSeconds > 0 ? `${text} (${waitSeconds}s)` : text;
  };
  const startCountdown = (seconds) => {
    stopCountdown();
    waitSeconds = seconds;
    timer = window.setInterval(() => {
      waitSeconds -= 1;
      if (waitSeconds <= 0) stopCountdown();
      // Only the button changes: a redraw every second would take the caret out of the code field.
      const button = $('[data-verify-send]', root);
      if (button) {
        button.textContent = sendLabel(sentTo !== '');
        button.disabled = waitSeconds > 0;
      }
    }, SECOND_MS);
  };

  function stateMarkup() {
    const email = normalizeAddress(getEmail());
    if (!enabled) {
      return unverifiedByServer(facts())
        ? html`<p class="field-hint">This server cannot email a code, so this address is not checked here. Your mail server still decides who may send as it.</p>`
        : '';
    }
    if (!required()) return '';
    if (verified()) {
      const own = notRequiredFor === email;
      return html`<div class="verify-done" role="status"><span class="mail-tag green"><span data-icon="check-circle" class="sm"></span>Verified</span><span>${own ? 'This address belongs to your mailbox.' : `You confirmed that you own ${email}.`} You can save this identity.</span></div>`;
    }
    const sent = sentTo === email;
    return html`<div class="verify-box">
      <b class="field-label">Verify this address</b>
      ${sent ? '' : html`<p class="field-hint">Before you can use this address as a From address, confirm that it is yours. We email it a code that works for 15 minutes.</p>`}
      ${sent
        ? html`<div class="verify-row"><label class="sr-only" for="identity-code">Code from the email</label><input class="text-field verify-code" id="identity-code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="${CODE_LENGTH}" placeholder="${'0'.repeat(CODE_LENGTH)}" ${busy ? 'disabled' : ''} data-verify-code>
            <button type="button" class="btn small primary" data-verify-confirm ${busy ? 'disabled' : ''}>${busy === 'confirm' ? 'Checking...' : 'Verify'}</button>
            <button type="button" class="btn small" data-verify-send ${busy || waitSeconds > 0 ? 'disabled' : ''}>${sendLabel(true)}</button></div>`
        : html`<div class="verify-row"><button type="button" class="btn small primary" data-verify-send ${busy || waitSeconds > 0 ? 'disabled' : ''}>${sendLabel(false)}</button></div>`}
      ${message.text ? html`<p class="${message.tone === 'error' ? 'field-error' : 'field-hint'}" role="${message.tone === 'error' ? 'alert' : 'status'}">${message.text}${message.help ? html` <a class="inline-link" href="${SCHEDULED_SEND_SETTINGS}" target="_blank" rel="noopener">Open Scheduled send settings</a>` : ''}</p>` : ''}
    </div>`;
  }

  /** Redraws the step, keeping what is typed in the code field and where the cursor is. */
  function draw() {
    const field = $('[data-verify-code]', root);
    const typed = field?.value ?? '';
    const focused = field !== null && document.activeElement === field;
    render(root, stateMarkup());
    root.hidden = root.childElementCount === 0;
    iconize(root);
    const next = $('[data-verify-code]', root);
    if (next) {
      next.value = typed;
      if (focused) next.focus();
    }
  }

  const changed = () => {
    draw();
    onChange();
  };

  /** The address was edited: a proof or a code is for the address it was made for and no other. */
  const followEmail = () => {
    const email = normalizeAddress(getEmail());
    if (sentTo !== email && sentTo !== '') {
      sentTo = '';
      message = { tone: 'hint', text: '' };
      stopCountdown();
      waitSeconds = 0;
    }
    changed();
  };

  async function send() {
    const email = normalizeAddress(getEmail());
    busy = 'send';
    message = { tone: 'hint', text: '' };
    draw();
    try {
      const answer = await post('start', { email });
      // The address was edited while the server worked: what came back is for the old one and is of no use to the new one.
      if (normalizeAddress(getEmail()) === email) {
        if (answer.status === 'not_required') {
          proof = { email, token: answer.proof, expiresAt: Date.parse(answer.proofExpiresAt) };
          notRequiredFor = email;
        } else {
          sentTo = email;
          message = { tone: 'hint', text: `We sent a code to ${email}. It works for ${answer.codeMinutes} minutes. Check its junk folder too.` };
          startCountdown(answer.resendAfterSeconds);
        }
      }
    } catch (error) {
      if (normalizeAddress(getEmail()) === email) {
        message = { tone: 'error', text: errorMessage(error, 'The code could not be sent. Try again.'), help: error?.code === 'no_background_access' || error?.code === 'background_access_rejected' };
      }
    }
    busy = '';
    changed();
  }

  async function confirm() {
    const email = normalizeAddress(getEmail());
    const typed = $('[data-verify-code]', root)?.value.trim() ?? '';
    const problem = codeProblem(typed);
    if (problem) {
      message = { tone: 'error', text: problem };
      draw();
      return;
    }
    busy = 'confirm';
    message = { tone: 'hint', text: '' };
    draw();
    try {
      const answer = await post('confirm', { email, code: typed });
      proof = { email, token: answer.proof, expiresAt: Date.parse(answer.proofExpiresAt) };
      notRequiredFor = '';
      stopCountdown();
    } catch (error) {
      message = { tone: 'error', text: errorMessage(error, 'The code could not be checked. Try again.') };
      // A code that ran out or was used up is no use any more: the person has to ask for a new one.
      if (['code_expired', 'too_many_attempts', 'no_code'].includes(error?.code)) sentTo = '';
    }
    busy = '';
    changed();
  }

  on(root, 'click', '[data-verify-send]', () => void send());
  on(root, 'click', '[data-verify-confirm]', () => void confirm());
  // Enter in the code field checks the code; it must not submit the whole dialog.
  on(root, 'keydown', '[data-verify-code]', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    void confirm();
  });
  draw();

  return {
    /** Whether the identity with the address now in the field may be saved as far as verification goes. */
    allowsSave: () => !required() || verified(),
    followEmail,
    /** Asks the server whether the proof still stands, right before the dialog saves. Throws what the person should read when it does not. */
    async confirmBeforeSave() {
      if (!required()) return;
      if (!verified()) throw new Error('Verify this address before you save the identity.');
      const answer = await post('check', { email: normalizeAddress(getEmail()), proof: proof.token });
      if (answer.valid !== true) {
        proof = null;
        changed();
        throw new Error('The verification has run out. Verify the address again.');
      }
    },
    destroy: stopCountdown,
  };
}
