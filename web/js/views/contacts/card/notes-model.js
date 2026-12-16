/**
 * Private notes per contact. They live in this app's own settings (settings.AstralMail.contactNotes, see
 * core/astral-settings.js), keyed by the lower-case address, and are never written into the address book card.
 * Pure and DOM-free. An entry is {text, updated}: plain text and the ISO time it was last saved.
 */
export const NOTES_PATH = 'contactNotes';
export const MAX_NOTE_LENGTH = 1000;
/** Contacts that can have a note at once; the settings object is stored whole by SOGo, so it is kept small. */
export const MAX_NOTES = 200;
const MAX_KEY_LENGTH = 254;
const TAB = 9;
const NEWLINE = 10;
const FIRST_PRINTABLE = 32;
const DELETE = 127;

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** The settings key for an address: trimmed and lower case, or '' when it cannot be used. */
export function noteKey(email) {
  const key = String(email ?? '').trim().toLowerCase();
  return key.length > 0 && key.length <= MAX_KEY_LENGTH ? key : '';
}

/** Plain text of a note: line breaks unified, control characters removed, at most MAX_NOTE_LENGTH characters. */
export function cleanNoteText(text) {
  const unified = String(text ?? '').replace(/\r\n?/g, '\n');
  let clean = '';
  for (const char of unified) {
    const code = char.codePointAt(0);
    if (code === TAB || code === NEWLINE || (code >= FIRST_PRINTABLE && code !== DELETE)) clean += char;
  }
  return clean.slice(0, MAX_NOTE_LENGTH);
}

/** The stored entry for an address, or null when there is none or the stored value is not an entry. */
export function readNote(store, email) {
  const key = noteKey(email);
  const entry = key !== '' && isRecord(store) && Object.hasOwn(store, key) ? store[key] : null;
  if (!isRecord(entry) || typeof entry.text !== 'string') return null;
  const text = cleanNoteText(entry.text);
  return text === '' ? null : { text, updated: typeof entry.updated === 'string' ? entry.updated : '' };
}

/** How many contacts have a note. */
export function countNotes(store) {
  return isRecord(store) ? Object.keys(store).length : 0;
}

/**
 * What to do when the person changed a note. An empty note removes the entry.
 * @returns {{ok: true, key: string, value: {text: string, updated: string} | undefined} | {ok: false, reason: string}}
 */
export function planNoteWrite(store, email, text, now) {
  const key = noteKey(email);
  if (key === '') return { ok: false, reason: 'This address cannot have a note.' };
  const clean = cleanNoteText(text);
  if (clean.trim() === '') return { ok: true, key, value: undefined };
  const isNew = !(isRecord(store) && Object.hasOwn(store, key));
  if (isNew && countNotes(store) >= MAX_NOTES) return { ok: false, reason: `You can keep notes for up to ${MAX_NOTES} contacts. Clear one to add another.` };
  return { ok: true, key, value: { text: clean, updated: new Date(now).toISOString() } };
}
