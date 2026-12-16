/**
 * Scheduled send card: the app password this server uses to send scheduled messages while you are away. Either the server
 * creates it in mailcow through the mailcow API (Set this up for me, only when the administrator gave it an API key), or the
 * user creates it in mailcow by hand (limited to SMTP, and IMAP for the Sent copy) and pastes it. Either way the server checks
 * it and stores it encrypted. It is never shown again; this card only shows its status.
 */
import { $, html, on, render } from '../../../core/dom.js';
import { iconize } from '../../../core/icons.js';
import { getSession } from '../../../core/session.js';
import { confirmDialog, errorMessage, openModal, toast } from '../../../core/ui.js';
import { autoSetupExplanation, describeAutomatic, describeAutoSetup, describeCredential, describeImap, removalNotice } from '../../mail/scheduled-model.js';
import {
  refreshScheduled, removeScheduleCredential, retryAppPasswordRemoval, saveScheduleCredential, scheduleAutoSetup, scheduleAutomatic, scheduleCredential, scheduledJobs, setScheduleAutomatic,
  setScheduleCopyToSelf, setUpAppPassword, subscribeScheduled, testScheduleCredential,
} from '../../mail/scheduled-store.js';
import { externalLink } from '../controls.js';

const DATE_FORMAT = { dateStyle: 'medium' };
const formatDate = (timestamp) => new Intl.DateTimeFormat(undefined, DATE_FORMAT).format(new Date(timestamp));

function stepsMarkup(configured) {
  return html`<ol class="schedule-steps">
    <li>Open your ${externalLink(getSession().mailcowUiUrl, 'mailcow account page', 'inline-link')} and go to App passwords.</li>
    <li>Create a new app password. Name it, for example, Webmail scheduled send. Turn on <b>SMTP</b>, which is needed to send. Turn on <b>IMAP</b> as well if you want sent messages filed in your Sent folder. Leave everything else off.</li>
    <li>Copy the password mailcow shows and paste it below. ${configured ? 'This replaces the one saved now.' : 'Do not use your mailbox password.'}</li>
  </ol>`;
}

function automaticSwitch(state, automatic) {
  return html`<div class="settings-row schedule-copy"><div><b><label for="scheduleAutomatic">Set up background access automatically when I sign in</label></b><p>When you sign in, this server creates the limited app password for you, so scheduled send, snooze and follow-ups work while you are away and you never have to paste anything. Removing the app password below also turns this off, so it does not come back the next time you sign in.</p></div><input type="checkbox" class="switch" id="scheduleAutomatic" ${automatic.enabled ? 'checked' : ''} ${state.busy ? 'disabled' : ''}></div>`;
}

function autoMarkup(state, credential) {
  const autoSetup = scheduleAutoSetup();
  const automatic = scheduleAutomatic();
  const auto = describeAutoSetup(autoSetup);
  const trouble = describeAutomatic(automatic);
  const managed = credential?.source === 'app';
  const heading = managed ? 'Replace it with a new one' : 'Set this up for me';
  const label = managed ? 'Rotate' : 'Set this up for me';
  return html`
    ${automatic ? automaticSwitch(state, automatic) : ''}
    ${trouble ? html`<p class="schedule-imap is-${trouble.tone}" role="status">${trouble.text}</p>` : ''}
    <div class="schedule-auto">
      <h3 class="schedule-heading">${heading}</h3>
      <p class="section-note">${autoSetupExplanation(autoSetup)}</p>
      ${auto.notice ? html`<p class="schedule-imap is-${auto.notice.tone}" role="status">${auto.notice.text}</p>` : ''}
      <div class="list-actions start">
        <button type="button" class="btn primary small" data-auto-setup ${state.busy || !auto.canStart || automatic?.state === 'setting_up' ? 'disabled' : ''}>${label}</button>
        ${managed ? html`<button type="button" class="btn small danger" data-remove ${state.busy ? 'disabled' : ''}>${state.busy === 'remove' ? 'Removing...' : 'Remove'}</button>` : ''}
      </div>
      ${auto.pending ? html`<div class="schedule-state is-warn" role="status">
        <span class="schedule-state-icon" aria-hidden="true"><span data-icon="alert-triangle"></span></span>
        <div><b>Waiting to be deleted in mailcow</b><p>${auto.pending}</p>
          <div class="list-actions start"><button type="button" class="btn small" data-retry-removal ${state.busy ? 'disabled' : ''}>${state.busy === 'retry' ? 'Trying...' : 'Retry removal'}</button></div></div>
      </div>` : ''}
    </div>
    <h3 class="schedule-heading">Or add one by hand</h3>`;
}

function markup(state) {
  const credential = scheduleCredential();
  const summary = describeCredential(credential, formatDate, scheduleAutoSetup() !== null, scheduleAutomatic());
  const imap = describeImap(credential);
  const configured = credential?.configured === true;
  const waiting = scheduledJobs().filter((job) => job.status === 'pending' || job.status === 'sending').length;
  return html`
    <p class="section-note schedule-intro">Scheduled messages are sent by this server while you are away, so it needs a sign-in of its own to your mail server. Use an app password: a separate password that mailcow lets you limit to sending mail, and that you can revoke at any time without changing your own password. Your mailbox password is never stored.</p>
    <div class="schedule-state is-${summary.tone}" role="status">
      <span class="schedule-state-icon" aria-hidden="true"><span data-icon="${summary.tone === 'ok' ? 'check' : summary.tone === 'warn' ? 'alert-triangle' : 'clock'}"></span></span>
      <div><b>${summary.title}</b><p>${summary.detail}</p></div>
    </div>
    ${imap ? html`<p class="schedule-imap is-${imap.tone}">${imap.text}</p>` : ''}
    ${scheduleAutoSetup() ? autoMarkup(state, credential) : ''}
    ${scheduleAutoSetup() ? '' : html`<h3 class="schedule-heading">${configured ? 'Replace the app password' : 'Add an app password'}</h3>`}
    ${stepsMarkup(configured)}
    <form class="schedule-form" data-credential-form novalidate>
      <div class="field"><label class="field-label" for="schedulePassword">App password</label>
        <input class="text-field" id="schedulePassword" name="app-password" type="password" autocomplete="new-password" spellcheck="false" autocapitalize="off" maxlength="1024" ${state.busy ? 'disabled' : ''}>
        <small class="field-hint">It is checked with your mail server first, then stored encrypted on this server. It is never shown again.</small></div>
      <p class="schedule-result ${state.result ? `is-${state.result.tone}` : ''}" role="status" data-result>${state.result?.text ?? ''}</p>
      <div class="list-actions start">
        <button type="submit" class="btn primary small" ${state.busy ? 'disabled' : ''}>${state.busy === 'save' ? 'Checking...' : configured ? 'Check and replace' : 'Check and save'}</button>
        ${configured ? html`<button type="button" class="btn small" data-test ${state.busy ? 'disabled' : ''}>${state.busy === 'test' ? 'Testing...' : 'Test'}</button>` : ''}
        ${configured && !(scheduleAutoSetup() && credential.source === 'app') ? html`<button type="button" class="btn small danger" data-remove ${state.busy ? 'disabled' : ''}>${state.busy === 'remove' ? 'Removing...' : 'Remove'}</button>` : ''}
      </div>
    </form>
    ${configured ? html`<div class="settings-row schedule-copy"><div><b><label for="scheduleCopy">Keep a copy in my inbox</label></b><p>Also deliver each scheduled message to your own inbox, as a hidden copy. Turn this on if scheduled messages do not appear in your Sent folder. Applies to messages you schedule from now on.</p></div><input type="checkbox" class="switch" id="scheduleCopy" ${credential.copyToSelf ? 'checked' : ''} ${state.busy ? 'disabled' : ''}></div>` : ''}
    ${configured && waiting > 0 ? html`<p class="section-note">${waiting === 1 ? '1 message is' : `${waiting} messages are`} waiting to be sent with this app password. Removing it cancels ${waiting === 1 ? 'it' : 'them'}.</p>` : ''}
    <p class="section-note">If the app password is revoked in mailcow, or this server's encryption key changes, scheduled messages stop being sent and Scheduled shows why. Enter a new app password here to continue.</p>`;
}

/** The dialog for Set this up for me: the mailbox password is asked for again, and the verification code when the account uses one. */
function openAutoDialog({ replacing }) {
  const autoSetup = scheduleAutoSetup();
  const holder = document.createElement('div');
  holder.innerHTML = String(html`
    <p class="modal-message">${autoSetupExplanation(autoSetup)}</p>
    <ol class="schedule-steps">
      <li>You confirm with your mailbox password, so nobody on a signed-in screen can turn this on for you.</li>
      <li>This server creates the app password in your mailcow account and checks that the mail server accepts it.</li>
      <li>It is stored encrypted on this server. It is never shown to you or sent to your browser.${replacing ? ' It replaces the one stored now.' : ''}</li>
    </ol>
    <div class="field"><label class="field-label" for="autoSetupPassword">Mailbox password</label>
      <input class="text-field" id="autoSetupPassword" type="password" autocomplete="current-password" spellcheck="false" maxlength="1024" required></div>
    <div class="field" data-code-field hidden><label class="field-label" for="autoSetupCode">Verification code</label>
      <input class="text-field" id="autoSetupCode" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="6-digit code">
      <small class="field-hint">From your authenticator app, as when you sign in.</small></div>`);
  const codeField = $('[data-code-field]', holder);
  openModal({
    title: replacing ? 'Rotate the app password' : 'Set this up for me',
    body: holder,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Create app password',
        kind: 'primary',
        closes: false,
        onClick: async (_event, dialog) => {
          const password = $('#autoSetupPassword', holder).value;
          if (password.length === 0) throw new Error('Enter your mailbox password.');
          const code = $('#autoSetupCode', holder).value.trim();
          const result = await setUpAppPassword(password, code);
          if (result?.status === 'totp_required') {
            codeField.hidden = false;
            $('#autoSetupCode', holder).focus();
            throw new Error('Enter the verification code from your authenticator app.');
          }
          dialog.close();
          if (result.revocation === 'pending') toast('App password created. The old one could not be deleted in mailcow yet, so this server keeps trying.', 'error');
          else toast('App password created and checked. Scheduled send is ready.');
          return false;
        },
      },
    ],
  });
}

/** Fills the Scheduled send section. Returns a cleanup function. */
export function mountScheduledSend(panel) {
  const state = { busy: false, result: null };
  let disposed = false;

  const paint = () => {
    if (disposed) return;
    const typed = $('#schedulePassword', panel)?.value ?? '';
    render(panel, markup(state));
    const field = $('#schedulePassword', panel);
    if (field && typed !== '') field.value = typed;
    iconize(panel);
  };

  /** Runs one action with the buttons disabled and the outcome shown under the field. */
  const run = async (busy, work) => {
    state.busy = busy;
    state.result = null;
    paint();
    try {
      state.result = await work();
    } catch (error) {
      state.result = { tone: 'error', text: errorMessage(error) };
    } finally {
      state.busy = false;
      paint();
    }
  };

  const offs = [
    subscribeScheduled(paint),
    on(panel, 'submit', '[data-credential-form]', (event) => {
      event.preventDefault();
      const password = $('#schedulePassword', panel).value;
      if (password.length === 0) {
        state.result = { tone: 'error', text: 'Paste the app password from mailcow.' };
        paint();
        return;
      }
      void run('save', async () => {
        await saveScheduleCredential(password);
        $('#schedulePassword', panel).value = '';
        return { tone: 'ok', text: 'Your mail server accepted the app password. It is stored encrypted and you can now schedule messages.' };
      });
    }),
    on(panel, 'click', '[data-auto-setup]', () => {
      openAutoDialog({ replacing: scheduleCredential()?.configured === true });
    }),
    on(panel, 'click', '[data-retry-removal]', () => {
      void run('retry', async () => {
        const result = await retryAppPasswordRemoval();
        return result.pendingRemovals === 0
          ? { tone: 'ok', text: 'Deleted in mailcow.' }
          : { tone: 'error', text: 'mailcow still could not delete it. This server keeps trying in the background.' };
      });
    }),
    on(panel, 'click', '[data-test]', () => {
      void run('test', async () => {
        const credential = await testScheduleCredential();
        const imap = describeImap(credential);
        return { tone: 'ok', text: `The app password works for sending. ${imap?.text ?? ''}`.trim() };
      });
    }),
    on(panel, 'click', '[data-remove]', () => {
      void (async () => {
        const waiting = scheduledJobs().filter((job) => job.status === 'pending').length;
        const managed = scheduleCredential()?.source === 'app';
        const automatic = scheduleAutomatic();
        const cancelled = waiting > 0 ? ` ${waiting === 1 ? '1 waiting message is' : `${waiting} waiting messages are`} cancelled; the drafts stay in Drafts.` : '';
        const stays = automatic ? ' This also turns off automatic setup for your account, so it is not set up again when you sign in. You can turn it on again here.' : '';
        const confirmed = await confirmDialog({
          title: 'Remove the app password',
          message: managed
            ? `This deletes the app password in your mailcow account and removes it from this server, and scheduled send stops working until you set it up again.${cancelled}${stays}`
            : `This server will forget the app password, and scheduled send stops working until you add one again.${cancelled} You can also delete the app password in mailcow.${stays}`,
          confirmLabel: 'Remove',
          danger: true,
        });
        if (!confirmed) return;
        await run('remove', async () => {
          const notice = removalNotice(await removeScheduleCredential(), managed, automatic);
          toast(notice.text, notice.type);
          return null;
        });
      })();
    }),
    on(panel, 'change', '#scheduleAutomatic', (_event, input) => {
      void (async () => {
        try {
          await setScheduleAutomatic(input.checked);
          toast(input.checked ? 'Background access will be set up automatically the next time you sign in.' : 'Background access will not be set up automatically. An app password you already have stays until you remove it.');
        } catch (error) {
          input.checked = !input.checked;
          toast(errorMessage(error), 'error');
        }
      })();
    }),
    on(panel, 'change', '#scheduleCopy', (_event, input) => {
      void (async () => {
        try {
          await setScheduleCopyToSelf(input.checked);
          toast(input.checked ? 'New scheduled messages will also be delivered to your inbox.' : 'Copies to your inbox are off.');
        } catch (error) {
          input.checked = !input.checked;
          toast(errorMessage(error), 'error');
        }
      })();
    }),
  ];

  paint();
  void refreshScheduled().catch((error) => {
    if (!disposed) {
      state.result = { tone: 'error', text: errorMessage(error) };
      paint();
    }
  });
  return () => {
    disposed = true;
    for (const off of offs) off();
  };
}
