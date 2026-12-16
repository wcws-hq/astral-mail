/**
 * DOM-free helpers for importing, exporting and the raw card source. Derived from SOGo 5.12.13
 * js/Contacts/AddressBooksController.js (importCards, filterByExtension), js/Contacts/AddressBook.service.js (exportCards),
 * UI/Contacts/UIxContactFolderActions.m (exportAction, importAction) and UIxContactActions.m (rawAction).
 */

/** What SOGo's export action produces: an LDIF file (UIxContactFolderActions.m exportAction). */
const EXPORT_EXTENSION = '.ldif';

/** The import dialog's file filter, shown as the file picker's accept list. */
export const IMPORT_ACCEPT = '.ldif,.vcf,.vcard,text/*';

const IMPORT_NAME_PATTERN = /\.(ldif|vcf|vcard)$/i;
// eslint-disable-next-line no-control-regex -- control characters are exactly what file systems reject
const FILE_NAME_FORBIDDEN = /[\\/:*?"<>|\u0000-\u001f]/g;
const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/**
 * Same test as SOGo's import dialog: a text file, or a name ending in .ldif, .vcf or .vcard.
 * @param {{name: string, type?: string}} file
 */
export function isImportableFile(file) {
  return (file.type ?? '').startsWith('text') || IMPORT_NAME_PATTERN.test(file.name);
}

/**
 * Number of cards the server reports after an import ({"imported": n}); null when the reply is not that.
 * @param {string} body
 */
export function parseImportResult(body) {
  try {
    const value = JSON.parse(body);
    return Number.isInteger(value?.imported) && value.imported >= 0 ? value.imported : null;
  } catch {
    return null;
  }
}

/** The toast text SOGo shows after an import. */
export function importMessage(count) {
  if (count === 0) return 'No card was imported.';
  return `A total of ${count} ${count === 1 ? 'card was' : 'cards were'} imported in the address book.`;
}

/**
 * File name for an export: the book or card name with the LDIF extension, without characters file systems reject.
 * @param {string} name
 */
export function exportFileName(name) {
  const clean = name.replace(FILE_NAME_FORBIDDEN, ' ').replace(/\s+/g, ' ').trim();
  return `${clean || 'contacts'}${EXPORT_EXTENSION}`;
}

/**
 * The raw card source arrives HTML-escaped (UIxContactActions.m rawAction uses stringByEscapingHTMLString). Turns it back
 * into plain text, which the view then shows as text, never as markup.
 * @param {string} source
 */
export function decodeRawSource(source) {
  return source.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (match, decimal, hex, name) => {
    if (name) return NAMED_ENTITIES[name.toLowerCase()] ?? match;
    const code = decimal ? Number.parseInt(decimal, 10) : Number.parseInt(hex, 16);
    return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
  });
}

/**
 * Whether the properties dialog of SOGo offers the synchronize option. The template (UIxContactFolderProperties.wox)
 * only contains the checkbox when the server has the ActiveSync settings enabled (isEasUIEnabled).
 * @param {string} template body of GET Contacts/<book>/properties
 */
export function offersSynchronize(template) {
  return template.includes('addressbook.synchronize');
}
