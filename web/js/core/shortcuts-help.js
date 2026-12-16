/** The keyboard shortcuts dialog, with the switch that turns single-key shortcuts off for this browser. */
import { html, raw } from './dom.js';
import { helpGroups } from './shortcuts.js';
import { openModal } from './ui.js';

function combo(keys, together) {
  const joiner = together ? '+' : 'then';
  return raw(keys.map((key) => String(html`<kbd>${key}</kbd>`)).join(` <span class="kbd-join">${joiner}</span> `));
}

function row({ label, combos, together }) {
  const alternatives = combos.map((keys) => String(combo(keys, together))).join(' <span class="kbd-join">or</span> ');
  return html`<li class="shortcut-row"><span>${label}</span><span class="shortcut-keys">${raw(alternatives)}</span></li>`;
}

/**
 * @param {{enabled: boolean, onToggle: (enabled: boolean) => void}} options
 */
export function openShortcutsHelp({ enabled, onToggle }) {
  const groups = helpGroups();
  const body = html`<label class="settings-row shortcut-switch"><span><b>Single-key shortcuts</b><p>Turn off if letter keys get in the way of your screen reader or keyboard layout. The question mark and Ctrl or Cmd K keep working.</p></span><input class="switch" type="checkbox" data-shortcuts-switch ${enabled ? raw('checked') : ''}></label>
    <div class="shortcut-groups">${groups.map((group) => html`<section class="shortcut-group" aria-label="${group.title}"><h4>${group.title}</h4><ul>${group.rows.map(row)}</ul></section>`)}</div>
    <p class="field-hint">Shortcuts work in the mail list and while reading a message. They stay quiet while you type in a field.</p>`;
  const dialog = openModal({ title: 'Keyboard shortcuts', body, size: 'wide', actions: [{ label: 'Close', kind: 'primary' }] });
  dialog.root.querySelector('.modal-panel')?.classList.add('shortcuts-panel');
  dialog.root.querySelector('[data-shortcuts-switch]')?.addEventListener('change', (event) => onToggle(event.target.checked));
  return dialog;
}
