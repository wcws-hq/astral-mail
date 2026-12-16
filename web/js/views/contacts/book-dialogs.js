/** Dialogs for address books: create, rename and properties, import and links. */
import { html } from '../../core/dom.js';
import { openModal, toast } from '../../core/ui.js';
import { openLinksDialog } from '../dav/links-dialog.js';
import { IMPORT_ACCEPT, importMessage, isImportableFile, parseImportResult } from './files.js';
import { importCards } from './requests.js';

/**
 * Asks for an address book name. `submit(name)` runs the request; thrown errors stay in the dialog.
 * @param {{title: string, value?: string, confirmLabel: string, validate: (name: string) => string, submit: (name: string) => Promise<void>}} options
 */
export function openNameDialog({ title, value = '', confirmLabel, validate, submit }) {
  openModal({
    title,
    body: html`<div><label class="field-label" for="bookName">Name of the address book</label><input id="bookName" class="text-field" type="text" value="${value}" autocomplete="off" maxlength="255"></div>`,
    actions: [
      { label: 'Cancel' },
      {
        label: confirmLabel,
        kind: 'primary',
        onClick: async (_event, dialog) => {
          const name = dialog.root.querySelector('#bookName').value.trim();
          const problem = validate(name);
          if (problem) throw new Error(problem);
          await submit(name);
        },
      },
    ],
  });
}

/**
 * The properties dialog: the name and, when the server offers it, the ActiveSync synchronize flag
 * (UIxContactFolderProperties.wox).
 * @param {{book: object, offersSynchronize: boolean, validate: (name: string) => string, submit: (properties: {name: string, synchronize?: boolean}) => Promise<void>}} options
 */
export function openPropertiesDialog({ book, offersSynchronize, validate, submit }) {
  const personal = book.id === 'personal';
  openModal({
    title: 'Address book properties',
    body: html`<div><label class="field-label" for="bookName">Name</label><input id="bookName" class="text-field" type="text" value="${book.name}" autocomplete="off" maxlength="255"></div>
      ${
        offersSynchronize
          ? html`<div class="settings-row"><div><b>Synchronize</b><p>Include this address book when syncing with Microsoft Exchange ActiveSync devices.${personal ? ' The personal address book is always synchronized.' : ''}</p></div>
              <input id="bookSync" class="switch" type="checkbox" role="switch" aria-label="Synchronize" ${book.synchronize || personal ? html`checked` : ''} ${personal ? html`disabled` : ''}></div>`
          : ''
      }`,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Save',
        kind: 'primary',
        onClick: async (_event, dialog) => {
          const name = dialog.root.querySelector('#bookName').value.trim();
          const problem = validate(name);
          if (problem) throw new Error(problem);
          const toggle = dialog.root.querySelector('#bookSync');
          await submit(toggle && !toggle.disabled ? { name, synchronize: toggle.checked } : { name });
        },
      },
    ],
  });
}

/**
 * The import dialog. SOGo accepts vCard and LDIF files (AddressBooksController.importCards).
 * @param {{book: object, onImported: () => void}} options
 */
export function openImportDialog({ book, onImported }) {
  openModal({
    title: `Import into ${book.name}`,
    body: html`<p class="modal-message">Select a vCard (.vcf) or LDIF (.ldif) file. Every card in the file is added to this address book.</p>
      <div><label class="field-label" for="importFile">File</label><input id="importFile" class="text-field" type="file" accept="${IMPORT_ACCEPT}"></div>`,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Import',
        kind: 'primary',
        onClick: async (_event, dialog) => {
          const file = dialog.root.querySelector('#importFile').files?.[0];
          if (!file) throw new Error('Choose a file to import.');
          if (!isImportableFile(file)) throw new Error('Select a vCard or LDIF file.');
          const count = parseImportResult(await importCards(book.id, file));
          if (count === null) throw new Error('An error occurred while importing contacts.');
          toast(importMessage(count));
          if (count > 0) onImported();
        },
      },
    ],
  });
}

/** Shows the CardDAV links of a book (UIxContactFolderLinksTemplate.wox: authenticated and, when enabled, public access). */
export function showBookLinks(book) {
  openLinksDialog({
    title: `Links to ${book.name}`,
    links: [
      { label: 'CardDAV URL', url: book.urls.cardDavURL ?? '', hint: 'For apps that sync contacts with your account.' },
      { label: 'Public CardDAV URL', url: book.urls.publicCardDavURL ?? '', hint: 'Anyone with this link can read the address book.' },
    ],
  });
}
