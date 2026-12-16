/**
 * Snippets (canned replies): the data model. A snippet is {id, name, subject, body, html}. They live in the user's SOGo
 * settings under settings.AstralMail.snippets, through core/astral-settings.js, so they follow the person to every
 * device and no other settings key is touched. Everything here is DOM-free; HTML sanitising is passed in by the caller
 * (compose-snippets.js uses the composer editor's own DOMPurify rules).
 */
import { esc } from '../../core/dom.js';
import { getAstralSetting, setAstralSetting } from '../../core/astral-settings.js';

export const MAX_SNIPPETS = 30;
export const MAX_BODY_BYTES = 20 * 1024;
export const MAX_NAME_LENGTH = 60;
export const MAX_SUBJECT_LENGTH = 200;
const SETTINGS_PATH = 'snippets';
const MAX_ID_LENGTH = 64;
const PREVIEW_LENGTH = 90;
const ENTITIES = { '&nbsp;': ' ', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&amp;': '&' };
const BLOCK_END = /<\/(?:p|div|li|h[1-6]|tr|blockquote)>|<br\s*\/?>/gi;

const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

export const byteLength = (text) => new TextEncoder().encode(String(text)).length;

/** One stored entry as a snippet, or null when it is not usable. Over-long fields make the entry invalid rather than being cut. */
export function normalizeSnippet(raw) {
  if (!isRecord(raw)) return null;
  const { id, name, subject, body, html } = raw;
  if (typeof id !== 'string' || id === '' || id.length > MAX_ID_LENGTH) return null;
  if (typeof name !== 'string' || name.trim() === '' || name.length > MAX_NAME_LENGTH) return null;
  if (typeof body !== 'string' || body === '' || byteLength(body) > MAX_BODY_BYTES) return null;
  if (subject !== undefined && (typeof subject !== 'string' || subject.length > MAX_SUBJECT_LENGTH)) return null;
  return { id, name: name.trim(), subject: subject ?? '', body, html: html === true };
}

/** The stored list as usable snippets: invalid entries and repeated ids are dropped, at most MAX_SNIPPETS are kept. */
export function normalizeSnippets(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of raw) {
    const snippet = normalizeSnippet(entry);
    if (!snippet || seen.has(snippet.id)) continue;
    seen.add(snippet.id);
    out.push(snippet);
    if (out.length === MAX_SNIPPETS) break;
  }
  return out;
}

/** A new id that is unlikely to repeat: time plus random characters. */
export function newSnippetId(now = Date.now(), random = Math.random) {
  return `s${now.toString(36)}${Math.floor(random() * 36 ** 6).toString(36).padStart(6, '0')}`;
}

/**
 * Checks a snippet the person typed. `existing` is the saved list; the entry being edited is found by `input.id`.
 * `sanitize` cleans HTML bodies and runs before the size check, so the limit applies to what is stored.
 * @returns {{snippet: object} | {error: string}}
 */
export function validateSnippet(input, existing, { sanitize = (value) => value, makeId = newSnippetId } = {}) {
  const name = String(input.name ?? '').trim();
  const subject = String(input.subject ?? '').trim();
  const html = input.html === true;
  const raw = String(input.body ?? '');
  if (name === '') return { error: 'Give the snippet a name.' };
  if (name.length > MAX_NAME_LENGTH) return { error: `Names can be up to ${MAX_NAME_LENGTH} characters.` };
  if (subject.length > MAX_SUBJECT_LENGTH) return { error: `Subjects can be up to ${MAX_SUBJECT_LENGTH} characters.` };
  const editing = input.id !== undefined && existing.some((entry) => entry.id === input.id);
  if (!editing && existing.length >= MAX_SNIPPETS) return { error: `You can keep up to ${MAX_SNIPPETS} snippets. Delete one to add another.` };
  if (existing.some((entry) => entry.id !== input.id && entry.name.toLowerCase() === name.toLowerCase())) return { error: 'Another snippet already has that name.' };
  const body = html ? String(sanitize(raw)) : raw;
  if (byteLength(body) > MAX_BODY_BYTES) return { error: `A snippet can be up to ${MAX_BODY_BYTES / 1024} KB.` };
  if ((html ? htmlToText(body) : body).trim() === '') return { error: 'Write the text of the snippet.' };
  return { snippet: { id: editing ? input.id : makeId(), name, subject, body, html } };
}

/** The list with `snippet` added, or replacing the one with the same id. */
export function upsertSnippet(list, snippet) {
  return list.some((entry) => entry.id === snippet.id) ? list.map((entry) => (entry.id === snippet.id ? snippet : entry)) : [...list, snippet];
}

export const removeSnippet = (list, id) => list.filter((entry) => entry.id !== id);

/** Plain text as safe HTML: every character escaped, line breaks kept. */
export function textToHtml(text) {
  return esc(text).replace(/\r\n|\r|\n/g, '<br>');
}

/** HTML as plain text: line breaks and block ends become newlines, tags are dropped, entities decoded. */
export function htmlToText(markup) {
  const text = String(markup)
    .replace(BLOCK_END, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:nbsp|lt|gt|quot|#39|amp);/g, (entity) => ENTITIES[entity] ?? entity);
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

/** What to insert into the composer: HTML for an HTML editor, text for a plain one. */
export function insertionFor(snippet, intoHtml) {
  if (intoHtml) return snippet.html ? snippet.body : textToHtml(snippet.body);
  return snippet.html ? htmlToText(snippet.body) : snippet.body;
}

/** One line of the body for lists. */
export function snippetPreview(snippet, length = PREVIEW_LENGTH) {
  const text = (snippet.html ? htmlToText(snippet.body) : snippet.body).replace(/\s+/g, ' ').trim();
  return text.length > length ? `${text.slice(0, length - 1).trimEnd()}...` : text;
}

/** The saved snippets. */
export const loadSnippets = () => normalizeSnippets(getAstralSetting(SETTINGS_PATH, []));

/** Saves the whole list; an empty list removes the key. */
export function saveSnippets(list) {
  setAstralSetting(SETTINGS_PATH, list.length === 0 ? undefined : list);
}
