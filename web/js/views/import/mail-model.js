/** DOM-free rules for the mail import form: what is sent, what is missing, and when a connection check no longer applies. */
import { formatNumber } from './job-model.js';

const DEFAULT_PORT = { ssl: 993, starttls: 143 };
const PORTS = new Set(Object.values(DEFAULT_PORT));

/** The choices for "only copy mail from the last". The value is months, empty for all mail. */
export const AGE_CHOICES = [
  { value: '', label: 'All mail' },
  { value: '3', label: '3 months' },
  { value: '6', label: '6 months' },
  { value: '12', label: '12 months' },
  { value: '24', label: '24 months' },
  { value: '36', label: '36 months' },
];

export const emptyFields = () => ({ username: '', password: '', host: '', port: '', security: 'ssl' });

/** The port to show after the security choice changed: the new default, unless the person typed their own. */
export function portAfterSecurity(port, security) {
  const other = security === 'ssl' ? DEFAULT_PORT.starttls : DEFAULT_PORT.ssl;
  return port === '' || Number(port) === other ? String(DEFAULT_PORT[security]) : port;
}

/**
 * What the server is told about the connection. A provider with a known server sends only its id; "custom" sends the server too.
 * @param {{id: string}} preset
 */
export function connectionBody(preset, fields) {
  const body = { preset: preset.id, username: fields.username.trim(), password: fields.password };
  if (preset.id === 'custom') {
    body.host = fields.host.trim();
    body.port = Number(fields.port);
    body.security = fields.security;
  }
  return body;
}

/** What is missing before a check can run, in plain words, or null. */
export function missingField(preset, fields) {
  if (preset.id === 'custom') {
    if (fields.host.trim() === '') return 'Enter the mail server address.';
    if (!PORTS.has(Number(fields.port))) return `The port must be ${DEFAULT_PORT.ssl} (secure connection) or ${DEFAULT_PORT.starttls} (STARTTLS).`;
  }
  if (fields.username.trim() === '') return `${preset.usernameLabel} is required.`;
  if (fields.password === '') return `${preset.passwordLabel} is required.`;
  return null;
}

/** Whether a finished check still describes the connection that is typed now. */
export function sameConnection(checked, current) {
  return checked !== null && JSON.stringify(checked) === JSON.stringify(current);
}

/** Folders that start ticked: the ones the server did not advise skipping. */
export function defaultCopy(folders) {
  return new Set(folders.filter((folder) => !folder.skip).map((folder) => folder.path));
}

/** @returns {{messages: number, folders: number}} what the ticked folders hold */
export function selectionTotals(folders, copy) {
  const chosen = folders.filter((folder) => copy.has(folder.path));
  return { folders: chosen.length, messages: chosen.reduce((sum, folder) => sum + folder.messages, 0) };
}

/**
 * "5,300 messages in 12 folders will be copied." For a continued import the provider's count is everything in the folders, not
 * what is new, so it says how many messages are looked at instead.
 */
export function selectionText(folders, copy, continued = false) {
  const { messages, folders: count } = selectionTotals(folders, copy);
  if (count === 0) return 'No folder is selected.';
  const what = `${formatNumber(messages)} ${messages === 1 ? 'message' : 'messages'} in ${formatNumber(count)} ${count === 1 ? 'folder' : 'folders'}`;
  return continued ? `${what} are there. Only the new ones that are not in your mailbox yet will be copied.` : `${what} will be copied.`;
}

/** The body for starting the import: the checked connection, the folders left out and the options. `sinceImportId` continues an earlier import instead of using an age limit. */
export function startBody(connection, folders, copy, maxAge, removeWhenDone, sinceImportId = null) {
  return {
    ...connection,
    skipFolders: folders.filter((folder) => !copy.has(folder.path)).map((folder) => folder.path),
    maxAgeMonths: sinceImportId === null && maxAge !== '' ? Number(maxAge) : null,
    removeWhenDone,
    ...(sinceImportId === null ? {} : { sinceImportId }),
  };
}
