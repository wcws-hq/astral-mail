/**
 * Sections without a Save button: Appearance and Alerts (both stored in this browser) and Account and security
 * (pointers to the mail server's own pages, plus connection details for other apps).
 */
import { SOUNDS, describeInterval, getAlerts, notificationPermission, requestNotificationPermission } from '../../../core/alerts.js';
import { $, $$, html, on, render } from '../../../core/dom.js';
import { iconize } from '../../../core/icons.js';
import { currentTheme, setTheme } from '../../../core/shell.js';
import { toast } from '../../../core/ui.js';
import { initials } from '../../../core/format.js';
import { ACCENT_CHOICES, DENSITY_CHOICES, LAYOUT_STYLE_CHOICES, PANE_CHOICES } from '../../../core/layout-prefs.js';
import { currentLayout, flushLayout, onLayoutSaved, resetLayout, setLayout, subscribeLayout } from '../../../core/layout-store.js';
import { externalLink } from '../controls.js';
import { bindTextOptions, syncTextOptions, textOptionsMarkup } from './text-options.js';

const THEMES = [
  { mode: 'dark', name: 'OLED Dark', note: 'Deep and focused', preview: 'dark' },
  { mode: 'light', name: 'Soft Light', note: 'Bright and clean', preview: 'light' },
  { mode: 'system', name: 'System', note: 'Follows your device', preview: 'system' },
];
const MAILCOW_USER_PATH = '/user';
const MAILCOW_TOPICS = [
  { icon: 'lock', title: 'Change password', text: 'Set a new password for this mailbox.' },
  { icon: 'shield', title: 'Two-factor authentication', text: 'Protect the mail server account with a second factor. Astral Mail asks for a time-based code (TOTP) at sign-in; security keys and Yubikeys cannot be used here.' },
  { icon: 'key', title: 'App passwords', text: 'Create separate passwords for phones, desktop mail apps and other devices.' },
  { icon: 'sliders', title: 'Spam filter score', text: 'Choose how strictly mail is marked as spam or rejected.' },
  { icon: 'lock', title: 'TLS policy', text: 'Require encrypted delivery and pick which TLS versions are accepted.' },
  { icon: 'mail-open', title: 'Quarantine notifications', text: 'Get a summary of held back messages and choose how often.' },
  { icon: 'bell', title: 'Pushover', text: 'Send new mail alerts to the Pushover app.' },
  { icon: 'refresh', title: 'Sync jobs', text: 'Pull mail in from another mailbox on a schedule.' },
  { icon: 'tag', title: 'Tagged mail handling', text: 'Decide what happens to mail sent to name+tag@ addresses.' },
  { icon: 'clock', title: 'Time-limited aliases', text: 'Create throwaway addresses that expire on their own.' },
];

function themePreview(kind) {
  return html`<span class="theme-preview ${kind}"><span class="mock-sidebar"><i></i><i></i><i></i></span><span class="mock-content"><i></i><i></i><i></i><i></i></span></span>`;
}

/** Theme cards from the Astral design. Returns a cleanup function. */
export function mountAppearance(panel) {
  const paint = () => {
    const active = currentTheme();
    render(
      panel,
      html`<div class="theme-options" role="group" aria-label="Color theme">${THEMES.map((theme) => html`<button class="theme-option ${theme.mode === active ? 'selected' : ''}" type="button" aria-pressed="${theme.mode === active ? 'true' : 'false'}" data-theme-option="${theme.mode}">${themePreview(theme.preview)}<b>${theme.name}</b><small>${theme.note}</small><span class="theme-check"><span data-icon="check-circle" class="sm"></span></span></button>`)}</div>
      <p class="section-note">This choice is saved in this browser only. It does not change anything on the mail server.</p>`,
    );
    iconize(panel);
  };
  paint();
  return on(panel, 'click', '[data-theme-option]', (_event, button) => {
    setTheme(button.dataset.themeOption);
    paint();
  });
}

const previewRows = (count) => Array.from({ length: count }, () => html`<i></i>`);
const DENSITY_ROWS = { comfortable: 3, cozy: 4, compact: 6 };

function displayChoice(name, item, preview) {
  return html`<label class="display-choice"><input type="radio" class="sr-only" name="${name}" value="${item.id}">${preview}<b>${item.label}</b><small>${item.note}</small></label>`;
}

/**
 * Display options: mail density, reading pane, list options, accent color and the text and accessibility options. Saved to the user's SOGo
 * settings (core/layout-store.js), so they follow the account to other devices. Returns a cleanup function.
 */
export function mountDisplay(panel, env) {
  render(
    panel,
    html`<section class="display-group" aria-labelledby="displayStyleTitle"><h3 class="subgroup-title" id="displayStyleTitle">Layout style</h3>
        <div class="display-options three" role="radiogroup" aria-labelledby="displayStyleTitle">${LAYOUT_STYLE_CHOICES.map((item) => displayChoice('display-style', item, html`<span class="display-preview style-${item.id}" aria-hidden="true"><i></i><i class="lit"></i></span>`))}</div>
      </section>
      <section class="display-group" aria-labelledby="displayDensityTitle"><h3 class="subgroup-title" id="displayDensityTitle">Density</h3>
        <div class="display-options three" role="radiogroup" aria-labelledby="displayDensityTitle">${DENSITY_CHOICES.map((item) => displayChoice('display-density', item, html`<span class="display-preview density-${item.id}" aria-hidden="true">${previewRows(DENSITY_ROWS[item.id])}</span>`))}</div>
      </section>
      <section class="display-group display-pane-group" aria-labelledby="displayPaneTitle"><h3 class="subgroup-title" id="displayPaneTitle">Reading pane</h3>
        <div class="display-options three" role="radiogroup" aria-labelledby="displayPaneTitle">${PANE_CHOICES.map((item) => displayChoice('display-pane', item, html`<span class="display-preview pane-${item.id}" aria-hidden="true">${item.id === 'off' ? html`<i></i>` : html`<i></i><i class="lit"></i>`}</span>`))}</div>
      </section>
      <section class="display-group" aria-labelledby="displayListTitle"><h3 class="subgroup-title" id="displayListTitle">Message list</h3>
        <div class="settings-row"><div><b><label for="displayAvatars">Show avatars</label></b><p data-avatar-note>A colored circle with the sender's initials.</p></div><input type="checkbox" class="switch" id="displayAvatars"></div>
        <div class="settings-row"><div><b><label for="displayChecks">Always show checkboxes</label></b><p>Otherwise a checkbox appears when you point at a message.</p></div><input type="checkbox" class="switch" id="displayChecks"></div>
      </section>
      <section class="display-group" aria-labelledby="displayAccentTitle"><h3 class="subgroup-title" id="displayAccentTitle">Accent color</h3>
        <div class="accent-options" role="radiogroup" aria-labelledby="displayAccentTitle">${ACCENT_CHOICES.map((item) => html`<label class="accent-choice"><input type="radio" class="sr-only" name="display-accent" value="${item.id}"><span class="accent-swatch" data-accent="${item.id}" aria-hidden="true"></span><span>${item.label}</span></label>`)}</div>
      </section>
      ${textOptionsMarkup()}
      <div class="list-actions start"><button type="button" class="btn small" data-display-reset>Restore all defaults</button></div>
      <p class="section-note">These choices are saved to your account, so they follow you to your other devices. The color theme in Appearance is saved in this browser only.</p>`,
  );
  const avatars = $('#displayAvatars', panel);
  const sync = () => {
    const layout = currentLayout();
    for (const input of $$('input[name^="display-"]', panel)) {
      const current = { 'display-style': layout.layoutStyle, 'display-density': layout.density, 'display-pane': layout.pane, 'display-accent': layout.accent }[input.name];
      input.checked = input.value === current;
    }
    const compact = layout.density === 'compact';
    avatars.checked = layout.avatars && !compact;
    avatars.disabled = compact;
    $('[data-avatar-note]', panel).textContent = compact ? 'Compact rows are one line and never show avatars.' : 'A colored circle with the sender\u2019s initials.';
    $('#displayChecks', panel).checked = layout.checkboxes === 'always';
    syncTextOptions(panel, layout);
  };
  sync();
  const offs = [
    on(panel, 'change', 'input[name^="display-"]', (_event, input) => {
      const key = { 'display-style': 'layoutStyle', 'display-density': 'density', 'display-pane': 'pane', 'display-accent': 'accent' }[input.name];
      setLayout({ [key]: input.value });
    }),
    on(panel, 'change', '#displayAvatars', (_event, input) => setLayout({ avatars: input.checked })),
    on(panel, 'change', '#displayChecks', (_event, input) => setLayout({ checkboxes: input.checked ? 'always' : 'hover' })),
    on(panel, 'click', '[data-display-reset]', () => {
      resetLayout();
      toast('Display options restored.');
    }),
    ...bindTextOptions(panel),
    subscribeLayout(sync),
    // Settings sections that save later start from this copy of the settings, so keep it current.
    onLayoutSaved(() => void env.store.refreshPrefs()),
  ];
  return () => {
    for (const off of offs) off();
    void flushLayout().then(() => env.store.refreshPrefs());
  };
}

const NOTIFY_NOTES = {
  unsupported: 'This browser does not support desktop notifications.',
  denied: 'Notifications are blocked for this site. Allow them in your browser\u2019s site settings, then turn this on again.',
  default: 'Your browser will ask for permission when you turn this on.',
  granted: 'Shows the sender and subject when mail arrives while you are away from this tab.',
};
const VOLUME_STEP = 5;

/** New-mail alerts for this browser: desktop notifications, a chime and the unread count in the tab title. */
export function mountAlerts(panel) {
  const alerts = getAlerts();
  if (!alerts) {
    render(panel, html`<p class="section-note">Alerts are not available right now. Reload the page and try again.</p>`);
    return () => undefined;
  }
  const toggle = (id, label, description) => html`<div class="settings-row"><div><b><label for="${id}">${label}</label></b><p>${description}</p></div><input type="checkbox" class="switch" id="${id}"></div>`;
  render(
    panel,
    html`<div class="alerts-form">
        <div class="settings-row"><div><b><label for="alertNotify">Desktop notifications</label></b><p data-notify-note></p></div><input type="checkbox" class="switch" id="alertNotify"></div>
        ${toggle('alertSound', 'Play sounds', 'A short tone for new mail, calendar reminders, snoozed reminders and sent messages.')}
        <div class="form-grid two alerts-sound" data-sound-fields>
          <div class="field"><label class="field-label" for="alertSoundId">New mail tone</label>
            <select class="text-field" id="alertSoundId">${SOUNDS.map((sound) => html`<option value="${sound.id}">${sound.label}</option>`)}</select></div>
          <div class="field"><label class="field-label" for="alertVolume">Volume</label>
            <div class="alerts-volume"><input type="range" class="range-field" id="alertVolume" min="0" max="100" step="${VOLUME_STEP}"><output for="alertVolume" data-volume-out></output></div></div>
        </div>
        <div class="list-actions start"><button type="button" class="btn small" data-test-sound><span data-icon="bell" class="sm"></span> Test sound</button></div>
        ${toggle('alertWhileOpen', 'Also alert while this tab is open', 'Normally notifications and sounds wait until you are away from this tab. New mail still shows a short message and the unread count in the tab title.')}
        ${toggle('alertTitle', 'Show unread count in the tab title', 'For example (3) Inbox | Astral Mail.')}
      </div>
      <p class="section-note" data-interval-note></p>
      <p class="section-note">These choices are saved in this browser only. Notifications and sounds need this page to be open in a tab.</p>`,
  );
  iconize(panel);
  const field = (selector) => $(selector, panel);
  const notify = field('#alertNotify');
  const sound = field('#alertSound');
  const soundId = field('#alertSoundId');
  const volume = field('#alertVolume');

  const sync = () => {
    const options = alerts.options;
    const permission = notificationPermission();
    const blocked = permission === 'unsupported' || permission === 'denied';
    notify.checked = options.notify && permission === 'granted';
    notify.disabled = blocked;
    field('[data-notify-note]').textContent = NOTIFY_NOTES[permission] ?? NOTIFY_NOTES.default;
    sound.checked = options.sound;
    soundId.value = options.soundId;
    volume.value = String(Math.round(options.volume * 100));
    field('[data-volume-out]').textContent = `${volume.value}%`;
    field('[data-sound-fields]').classList.toggle('is-disabled', !options.sound);
    for (const control of [soundId, volume]) control.disabled = !options.sound;
    field('#alertWhileOpen').checked = options.whileOpen;
    field('#alertTitle').checked = options.titleCount;
    const interval = alerts.intervalMs();
    field('[data-interval-note]').textContent = interval > 0
      ? `Your mailbox is checked ${describeInterval(interval)}. Change this with Refresh view in General settings.`
      : 'Your mailbox is not checked automatically because Refresh view in General settings is set to Manually. Turning on an alert checks every 2 minutes.';
  };
  sync();

  const offs = [
    on(panel, 'change', '#alertNotify', async (_event, input) => {
      if (input.checked) {
        const permission = await requestNotificationPermission();
        alerts.setOptions({ notify: permission === 'granted' });
        if (permission !== 'granted') toast(NOTIFY_NOTES[permission] ?? NOTIFY_NOTES.denied, 'error');
      } else {
        alerts.setOptions({ notify: false });
      }
      sync();
    }),
    on(panel, 'change', '#alertSound', (_event, input) => {
      alerts.setOptions({ sound: input.checked });
      sync();
    }),
    on(panel, 'change', '#alertSoundId', (_event, select) => {
      alerts.setOptions({ soundId: select.value });
      alerts.testSound();
    }),
    on(panel, 'input', '#alertVolume', (_event, range) => {
      alerts.setOptions({ volume: Number(range.value) / 100 });
      field('[data-volume-out]').textContent = `${range.value}%`;
    }),
    on(panel, 'change', '#alertVolume', () => alerts.testSound()),
    on(panel, 'click', '[data-test-sound]', () => alerts.testSound()),
    on(panel, 'change', '#alertWhileOpen', (_event, input) => {
      alerts.setOptions({ whileOpen: input.checked });
    }),
    on(panel, 'change', '#alertTitle', (_event, input) => {
      alerts.setOptions({ titleCount: input.checked });
    }),
  ];
  return () => {
    for (const off of offs) off();
  };
}

function copyRow(label, value) {
  return html`<div class="field copy-row"><span class="field-label">${label}</span><div class="copy-box"><input class="text-field" type="text" readonly value="${value}" aria-label="${label}"><button type="button" class="btn small" data-copy="${value}">Copy</button></div></div>`;
}

/**
 * @param {HTMLElement} panel
 * @param {{ctx: {session: {username: string, displayName: string, mailcowUiUrl: string}}, store: {info: {features: {eas: boolean}}}}} env
 * @returns {() => void} cleanup
 */
export function mountServerAccount(panel, env) {
  const { session } = env.ctx;
  const origin = session.mailcowUiUrl;
  const userPage = origin ? `${origin}${MAILCOW_USER_PATH}` : '';
  const davBase = origin ? `${origin}/SOGo/dav/${encodeURI(session.username)}/` : '';
  render(
    panel,
    html`<div class="account-summary"><span class="avatar coral xlarge" aria-hidden="true">${initials(session.displayName || session.username)}</span><div><b>${session.displayName}</b><small>${session.username}</small></div></div>
      <div class="settings-subgroup">
        <h3 class="subgroup-title">Manage on the mail server</h3>
        <p class="section-note">These settings live on the mail server's own page, not in this webmail. They open in a new tab and you sign in there with your mailbox login.</p>
        ${userPage ? html`<div class="topic-grid">${MAILCOW_TOPICS.map((topic) => html`<div class="topic"><span class="settings-icon"><span data-icon="${topic.icon}"></span></span><div><b>${topic.title}</b><p>${topic.text}</p></div></div>`)}</div>
          <div class="list-actions start">${externalLink(userPage, 'Open the mail server account page', 'btn primary small')}</div>` : html`<div class="notice warn" role="note">The address of the mail server's web interface is not configured, so no link can be shown.</div>`}
      </div>
      <div class="settings-subgroup">
        <h3 class="subgroup-title">Connect other apps</h3>
        <p class="section-note">Calendar and contact apps that speak CalDAV and CardDAV can use this address. Sign in with your full email address and your password, or an app password.</p>
        ${davBase ? html`${copyRow('CalDAV and CardDAV address', davBase)}` : ''}
        ${origin ? html`<p class="section-note">Most mail apps can set themselves up from your email address and password: the mail server publishes autodiscover and autoconfig for them at ${origin}.</p>` : ''}
        ${env.store.info.features.eas ? html`<p class="section-note">ActiveSync is available for phones and tablets. Use <b>${origin ? new URL(origin).host : 'the mail server'}</b> as the server and your email address as the user name.</p>` : ''}
      </div>`,
  );
  iconize(panel);
  return on(panel, 'click', '[data-copy]', async (_event, button) => {
    try {
      await navigator.clipboard.writeText(button.dataset.copy);
      toast('Copied to the clipboard.');
    } catch {
      const input = $$('input[readonly]', panel).find((element) => element.value === button.dataset.copy);
      input?.select();
      toast('Select the address and copy it yourself.', 'error');
    }
  });
}
