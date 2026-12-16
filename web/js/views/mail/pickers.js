/** Dialogs that choose a folder or a label. */
import { $, html, render } from '../../core/dom.js';
import { openModal } from '../../core/ui.js';
import { FILTER_MIN_FOLDERS, flattenTree, folderTrail, matchRange, moveTargets } from './folders.js';
import { trees } from './store.js';

/** Markup for a filter box above a long folder list; empty when the list is short. */
export function folderFilterField(count) {
  if (count <= FILTER_MIN_FOLDERS) return '';
  return html`<input type="search" class="text-field pick-filter" data-option-filter placeholder="Filter ${count} folders" aria-label="Filter folders" autocomplete="off" spellcheck="false">`;
}

/** Folders as select options: the value and the full path, so folders that share a name can be told apart. */
export function folderOptions(nodes, value) {
  return nodes.map((node) => ({ value: value(node), label: folderTrail(node) }));
}

/**
 * Fills `select` with the folder options and, when `form` has the filter box of a long list, lets it narrow them to those
 * whose label contains the text. The options are rebuilt rather than hidden, which works in every browser, and the first
 * match is selected so Enter chooses it.
 */
export function wireFolderFilter(form, select, entries) {
  const fill = (list) => render(select, html`${list.map((entry) => html`<option value="${entry.value}">${entry.label}</option>`)}`);
  fill(entries);
  const filter = $('[data-option-filter]', form);
  if (!filter) return;
  filter.addEventListener('input', () => {
    fill(entries.filter((entry) => filter.value.trim() === '' || matchRange(entry.label, filter.value) !== null));
    select.selectedIndex = select.options.length > 0 ? 0 : -1;
  });
}

/**
 * Asks for a destination folder in the same account (SOGo cannot move messages between accounts).
 * Resolves to the chosen folder node, or null when cancelled.
 */
export function pickFolder({ title, confirm, accountId, excludeId }) {
  return new Promise((resolve) => {
    const roots = trees().get(String(accountId)) ?? [];
    const choices = moveTargets(roots, excludeId);
    let settled = false;
    const finish = (value) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    const dialog = openModal({
      title,
      body: html`<label class="field-label" for="pickFolder">Folder</label>
        ${folderFilterField(choices.length)}
        <select id="pickFolder" class="text-field" name="folder" size="${Math.min(10, Math.max(4, choices.length))}"></select>`,
      actions: [
        { label: 'Cancel', onClick: () => finish(null) },
        {
          label: confirm,
          kind: 'primary',
          onClick: (event, modal) => {
            const id = String($('select[name="folder"]', modal.form).value);
            const node = flattenTree(roots, true).find((entry) => entry.id === id);
            if (!node) throw new Error('Choose a folder first.');
            finish(node);
          },
        },
      ],
      onClose: () => finish(null),
    });
    wireFolderFilter(dialog.form, $('select[name="folder"]', dialog.form), folderOptions(choices, (node) => node.id));
  });
}
