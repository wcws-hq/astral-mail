/**
 * DOM-free rules for the contacts and calendar uploads: reading a chosen file (or the files inside a zip) for a preview,
 * cleaning it the way SOGo needs, and putting the outcome of an upload into words. SOGo's importers (5.12) read one file per
 * request, only when it starts with `BEGIN:` (a byte order mark or blank lines first make it import nothing), and the
 * calendar importer takes events and tasks only.
 */
import { PreviewError } from '../mail/table-model.js';
import { openZip } from '../mail/zip-read.js';
import { formatNumber } from './job-model.js';

const MAX_ZIP_ENTRIES = 200;
const UNPACK_FACTOR = 4;
const MEGABYTE = 1024 * 1024;

const VCARD = /^BEGIN:VCARD[ \t]*\r?$/gim;
const LDIF_ENTRY = /^dn::?[ \t]/gim;
const VEVENT = /^BEGIN:VEVENT[ \t]*\r?$/gim;
const VTODO = /^BEGIN:VTODO[ \t]*\r?$/gim;
const ZIP_JUNK = /(^|\/)(__MACOSX\/|\._)/;

/** What each kind of upload accepts and says. */
export const KINDS = {
  contacts: {
    accept: '.vcf,.vcard,.ldif,.zip',
    extension: /\.(vcf|vcard|ldif)$/i,
    wrongType: 'Choose a .vcf, .vcard, .ldif or .zip file.',
    zipHolds: '.vcf',
  },
  calendar: {
    accept: '.ics,.ical,.zip',
    extension: /\.(ics|ical)$/i,
    wrongType: 'Choose an .ics, .ical or .zip file.',
    zipHolds: '.ics',
  },
};

const isZip = (name) => /\.zip$/i.test(name);
const countOf = (text, pattern) => text.match(pattern)?.length ?? 0;

/** SOGo only imports a file that starts with BEGIN: (LDIF with dn:), so a byte order mark and blank lines are dropped. */
export function stripLeading(text) {
  return text.replace(/^[\uFEFF\s]+/, '');
}

/** How much a contacts file holds: vCards, or LDIF entries. */
export function describeContacts(text) {
  const count = countOf(text, VCARD) + countOf(text, LDIF_ENTRY);
  return { count, preview: count === 0 ? null : `about ${formatNumber(count)} ${count === 1 ? 'contact' : 'contacts'}` };
}

/** How much a calendar file holds: events and tasks. */
export function describeCalendar(text) {
  const events = countOf(text, VEVENT);
  const tasks = countOf(text, VTODO);
  const parts = [];
  if (events > 0) parts.push(`${formatNumber(events)} ${events === 1 ? 'event' : 'events'}`);
  if (tasks > 0) parts.push(`${formatNumber(tasks)} ${tasks === 1 ? 'task' : 'tasks'}`);
  return { count: events + tasks, preview: parts.length === 0 ? null : parts.join(' and ') };
}

const DESCRIBE = { contacts: describeContacts, calendar: describeCalendar };

/** The sentence for a file that holds nothing SOGo can use. */
function notRecognised(kind, name) {
  if (kind === 'calendar') return 'This does not look like an iCalendar file.';
  return /\.ldif$/i.test(name) ? 'This does not look like an LDIF file.' : 'This does not look like a vCard file.';
}

function tooLarge(maxBytes) {
  return `This file is larger than the ${formatNumber(Math.round(maxBytes / MEGABYTE))} MB this server accepts.`;
}

/**
 * One entry of the list shown to the person. `text` is what will be uploaded; an entry with a `problem` is skipped.
 * @typedef {{id: string, name: string, fileName: string, size: number, preview: string | null, problem: string | null, text: string | null, state: 'pending' | 'ok' | 'error', result: string}} Candidate
 */
function candidate(kind, name, fileName, text, size, maxBytes, id) {
  const cleaned = stripLeading(text);
  const { preview } = DESCRIBE[kind](cleaned);
  let problem = null;
  if (size > maxBytes) problem = tooLarge(maxBytes);
  else if (preview === null) problem = notRecognised(kind, fileName);
  return { id, name, fileName, size, preview, problem, text: problem === null ? cleaned : null, state: 'pending', result: '' };
}

function rejected(id, name, size, problem) {
  return { id, name, fileName: name, size, preview: null, problem, text: null, state: 'pending', result: '' };
}

async function fromZip(kind, file, maxBytes, nextId) {
  const wanted = KINDS[kind].extension;
  let archive;
  try {
    archive = openZip(new Uint8Array(await file.arrayBuffer()), {
      maxFileBytes: Math.max(file.size, maxBytes),
      maxUnpackedBytes: maxBytes * UNPACK_FACTOR,
      maxEntries: MAX_ZIP_ENTRIES,
    });
  } catch (error) {
    if (error instanceof PreviewError) return [rejected(nextId(), file.name, file.size, `This zip file could not be opened. ${error.message}`)];
    throw error;
  }
  const names = archive.names.filter((name) => wanted.test(name) && !ZIP_JUNK.test(name));
  if (names.length === 0) return [rejected(nextId(), file.name, file.size, `This zip file holds no ${KINDS[kind].zipHolds} files.`)];
  const entries = [];
  for (const name of names) {
    const fileName = name.split('/').pop();
    const label = `${file.name}: ${fileName}`;
    try {
      const text = await archive.readText(name);
      entries.push(candidate(kind, label, fileName, text, archive.sizeOf(name), maxBytes, nextId()));
    } catch (error) {
      if (!(error instanceof PreviewError)) throw error;
      entries.push(rejected(nextId(), label, archive.sizeOf(name), error.message));
    }
  }
  return entries;
}

/**
 * Reads the chosen files for the preview list. A zip gives one entry for each file of the right type inside it.
 * @param {'contacts' | 'calendar'} kind
 * @param {File[]} files
 * @param {number} maxBytes what the server accepts in one upload
 * @returns {Promise<Candidate[]>}
 */
export async function readCandidates(kind, files, maxBytes) {
  let counter = 0;
  const nextId = () => `file-${(counter += 1)}`;
  const entries = [];
  for (const file of files) {
    if (isZip(file.name)) {
      entries.push(...(await fromZip(kind, file, maxBytes, nextId)));
    } else if (!KINDS[kind].extension.test(file.name)) {
      entries.push(rejected(nextId(), file.name, file.size, KINDS[kind].wrongType));
    } else if (file.size > maxBytes) {
      entries.push(rejected(nextId(), file.name, file.size, tooLarge(maxBytes)));
    } else {
      entries.push(candidate(kind, file.name, file.name, await file.text(), file.size, maxBytes, nextId()));
    }
  }
  return entries;
}

/** The cleaned text as a file for the upload, under its own file name. */
export function uploadFile(entry) {
  return new File([entry.text], entry.fileName, { type: 'text/plain' });
}

/** The sentence under a file after the server answered. `count` is what SOGo reported. */
export function resultText(kind, count) {
  if (count === 0) return '0 imported: SOGo found nothing it could read';
  if (kind === 'contacts') return `${formatNumber(count)} ${count === 1 ? 'contact' : 'contacts'} imported`;
  return `${formatNumber(count)} ${count === 1 ? 'event or task' : 'events and tasks'} imported`;
}

/** The sentence under a file when the request failed: SOGo's 507 means the file is over the limit. */
export function uploadFailure(error) {
  if (error?.status === 507 || error?.status === 413) return 'The file is larger than this server accepts.';
  return error instanceof Error && error.message ? error.message : 'The upload failed. Try again.';
}
