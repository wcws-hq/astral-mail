/**
 * Offline card: installing the app, and the opt-in switch for reading saved mail without a connection. Saved mail is
 * encrypted in this browser (core/offline-cache.js); the card says plainly what that does and does not protect against.
 */
import { sogo } from '../../../core/api.js';
import { html, on, render } from '../../../core/dom.js';
import { formatBytes } from '../../../core/format.js';
import { iconize } from '../../../core/icons.js';
import { LOCK_MINUTE_CHOICES, clearOfflineData, offlineEnabled, offlineFast, offlineLockMinutes, offlineMaxMessages, offlineSupported, offlineUsage, setOfflineEnabled, setOfflineFast, setOfflineLockMinutes, setOfflineMaxMessages } from '../../../core/offline-reads.js';
import { MAX_MESSAGES, MAX_TOTAL_BYTES } from '../../../core/offline-cache.js';
import { canInstall, isInstalled, onInstallChange, promptInstall, serviceWorkerSupported } from '../../../core/pwa.js';
import { getSession } from '../../../core/session.js';
import { confirmDialog, errorMessage, toast } from '../../../core/ui.js';
import { formatWhen } from '../../../core/security-notice.js';

const COUNT_CHOICES = [25, 50, 100, MAX_MESSAGES];

function installMarkup() {
  if (isInstalled()) return html`<p class="section-note">Astral Mail is running as an installed app on this device.</p>`;
  if (canInstall()) {
    return html`<p class="section-note">Install Astral Mail to open it in its own window, like any other app. It is the same webmail; nothing about your account changes.</p>
      <div class="list-actions start"><button type="button" class="btn primary small" data-install>Install Astral Mail</button></div>`;
  }
  if (!serviceWorkerSupported()) return html`<p class="section-note">This browser cannot install the app on this page. Installing needs a secure (https) connection and a browser that supports web apps.</p>`;
  return html`<p class="section-note">Your browser has not offered to install the app. Look for an install option in the address bar or the browser menu. On iPhone and iPad, use Share, then Add to Home Screen.</p>`;
}

function usageMarkup(usage) {
  if (!usage) return '';
  const saved = usage.messages === 1 ? '1 message' : `${usage.messages} messages`;
  const when = usage.newestAt ? ` Last saved ${formatWhen(usage.newestAt)}.` : '';
  return html`<p class="section-note" data-usage>${saved} saved${usage.lists > 0 ? ' with the inbox list' : ''}, ${formatBytes(usage.bytes)} of ${formatBytes(MAX_TOTAL_BYTES)}.${when}</p>`;
}

function markup(state) {
  const enabled = offlineEnabled();
  return html`
    <div class="settings-subgroup first">
      <h3 class="subgroup-title">Install</h3>
      ${installMarkup()}
      <p class="section-note">${state.worker === 'ready' ? 'The app\'s own files are kept on this device, so the app opens without a connection. Your mail is not part of that.' : 'The app\'s own files are not kept on this device yet. They are saved after the page has loaded once with a secure connection.'}</p>
    </div>
    <div class="settings-subgroup">
      <h3 class="subgroup-title">Offline reading</h3>
      ${offlineSupported()
        ? html`<div class="settings-row"><div><b><label for="offlineToggle">Keep recent mail on this device</label></b><p>Off by default. When on, the messages you open and your inbox list are saved here, encrypted, so you can read them without a connection.</p></div><input type="checkbox" class="switch" id="offlineToggle" ${enabled ? 'checked' : ''} ${state.busy ? 'disabled' : ''}></div>`
        : html`<div class="notice warn" role="note"><div><b>Not available in this browser</b><p>Offline reading needs encrypted browser storage (WebCrypto and IndexedDB) on a secure page.</p></div></div>`}
      ${enabled
        ? html`<div class="settings-row"><div><b><label for="offlineFast">Open mail faster</label></b><p>Shows the saved copy of a folder at once and then updates it from the server, and opens a message you read before from the saved copy while it is refreshed. The saved mail then stays on this device, encrypted, when you sign out, so it is there the next time you sign in with this account here. Mail not refreshed for 30 days is removed. Only turn it on for a device you control. Off by default.</p></div><input type="checkbox" class="switch" id="offlineFast" ${offlineFast() ? 'checked' : ''} ${state.busy ? 'disabled' : ''}></div>
          <div class="settings-row"><div><b><label for="offlineCount">Messages to keep</label></b><p>The most recently opened ones. Older ones are removed first.</p></div>
            <select class="text-field compact" id="offlineCount" ${state.busy ? 'disabled' : ''}>${COUNT_CHOICES.map((count) => html`<option value="${count}" ${count === offlineMaxMessages() ? 'selected' : ''}>${count}</option>`)}</select></div>
          <div class="settings-row"><div><b><label for="offlineLock">Lock after being idle</label></b><p>When this page was opened without a connection and nobody touches it for this long, it locks and needs you to connect and sign in again. This keeps a passer-by out of an unattended screen. It does not protect against someone who has your browser profile.</p></div>
            <select class="text-field compact" id="offlineLock" ${state.busy ? 'disabled' : ''}>${LOCK_MINUTE_CHOICES.map((minutes) => html`<option value="${minutes}" ${minutes === offlineLockMinutes() ? 'selected' : ''}>${minutes} minutes</option>`)}</select></div>
          ${usageMarkup(state.usage)}
          <div class="list-actions start"><button type="button" class="btn small danger" data-clear ${state.busy ? 'disabled' : ''}>Clear offline data</button></div>`
        : ''}
      <div class="sec-note-box">
        <p><b>What is protected.</b> Saved mail is encrypted in this browser, so a casual look at the browser's stored data, or a copy of the cache, shows scrambled data and not readable mail. The key that unlocks it is kept by the browser in the same profile as the data, so this does not protect against anyone who has your browser profile files, who can use your unlocked browser profile, or against malware on this computer: they can read it. Turn this on only for devices you control.</p>
        <p><b>What is saved.</b> The messages you opened most recently (up to the number you choose above, at most ${MAX_MESSAGES}), the inbox list, the folder list and your settings, ${formatBytes(MAX_TOTAL_BYTES)} at most. Attachments, pictures, search results, calendar and contacts are not saved.</p>
        <p><b>While offline.</b> The app is read-only. Writing and sending need a connection, and nothing is queued for later.</p>
        <p><b>Erasing.</b> Signing out on this device erases it, unless Open mail faster is on: then the mail stays for your next sign-in and only the saved sign-in answer is forgotten. Switching the options off and Clear offline data erase it in either case. If an erase cannot finish, the sign-in page tries again and says so if it still fails. Signing this device out from another one does not reach it. If a device is lost, sign out everywhere in the Security centre and change your password, but know that mail saved on the lost device stays readable to whoever can open its browser profile.</p>
      </div>
    </div>`;
}

/** Saves the structure the mailbox needs to draw itself, right after switching on, by asking for it once. */
async function primeBootData() {
  await Promise.all([sogo.get('jsonDefaults'), sogo.get('jsonSettings')]);
  const accounts = await sogo.get(['Mail', 'mailAccounts']);
  await Promise.all((Array.isArray(accounts) ? accounts : []).map((_account, index) => sogo.get(['Mail', index, 'view'])));
}

/** Fills the Offline section. Returns a cleanup function. */
export function mountOffline(panel) {
  const state = { busy: false, usage: null, worker: 'none' };
  let disposed = false;

  const paint = () => {
    if (disposed) return;
    render(panel, markup(state));
    iconize(panel);
  };

  const refreshUsage = async () => {
    state.usage = await offlineUsage().catch(() => null);
    paint();
  };

  const run = async (work) => {
    state.busy = true;
    paint();
    try {
      await work();
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      state.busy = false;
      await refreshUsage();
    }
  };

  const offs = [
    onInstallChange(paint),
    on(panel, 'click', '[data-install]', () => {
      void promptInstall();
    }),
    on(panel, 'change', '#offlineToggle', (_event, input) => {
      void run(async () => {
        if (input.checked) {
          await setOfflineEnabled(true, getSession());
          await primeBootData().catch(() => undefined);
          toast('Recent mail will now be kept on this device.');
        } else {
          await setOfflineEnabled(false);
          toast('Offline reading is off and saved mail was erased.');
        }
      });
    }),
    on(panel, 'change', '#offlineFast', (_event, input) => {
      void run(() => {
        setOfflineFast(input.checked);
      });
    }),
    on(panel, 'change', '#offlineCount', (_event, select) => {
      void run(async () => {
        await setOfflineMaxMessages(select.value);
      });
    }),
    on(panel, 'change', '#offlineLock', (_event, select) => {
      void run(() => {
        setOfflineLockMinutes(select.value);
      });
    }),
    on(panel, 'click', '[data-clear]', () => {
      void (async () => {
        const confirmed = await confirmDialog({ title: 'Clear offline data', message: 'Everything saved for offline reading on this device is erased. It fills up again as you read mail.', confirmLabel: 'Clear', danger: true });
        if (!confirmed) return;
        await run(async () => {
          await clearOfflineData(getSession());
          toast('Offline data cleared.');
        });
      })();
    }),
  ];

  if (serviceWorkerSupported()) {
    void navigator.serviceWorker.getRegistration().then((registration) => {
      state.worker = registration?.active ? 'ready' : 'none';
      paint();
    });
  }
  paint();
  void refreshUsage();
  return () => {
    disposed = true;
    for (const off of offs) off();
  };
}
