/**
 * Snippets (canned replies), the same behavior as web/js/views/mail/snippets.js: a snippet is {id, name, subject, body}, at most
 * 30 of them, names unique ignoring case. On the phone they live in the device's key-value store (KV_KEYS.snippets) and are
 * plain text, because the composer edits plain text.
 */
import { KV_KEYS, kv } from '@/core/kv';
import { htmlToText } from './html-text';

export const MAX_SNIPPETS = 30;
export const MAX_BODY_BYTES = 20 * 1024;
export const MAX_NAME_LENGTH = 60;
export const MAX_SUBJECT_LENGTH = 200;
const MAX_ID_LENGTH = 64;
const PREVIEW_LENGTH = 90;

export interface Snippet {
  id: string;
  name: string;
  subject: string;
  body: string;
}

export interface SnippetInput {
  id?: string | undefined;
  name: string;
  subject: string;
  body: string;
}

export const byteLength = (text: string): number => new TextEncoder().encode(text).length;

/** One stored entry as a snippet, or null when it is not usable. Over-long fields make the entry invalid rather than being cut. */
export function normalizeSnippet(raw: unknown): Snippet | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { id, name, subject, body } = raw as Record<string, unknown>;
  if (typeof id !== 'string' || id === '' || id.length > MAX_ID_LENGTH) return null;
  if (typeof name !== 'string' || name.trim() === '' || name.length > MAX_NAME_LENGTH) return null;
  if (typeof body !== 'string' || body === '' || byteLength(body) > MAX_BODY_BYTES) return null;
  if (subject !== undefined && (typeof subject !== 'string' || subject.length > MAX_SUBJECT_LENGTH)) return null;
  return { id, name: name.trim(), subject: subject ?? '', body };
}

/** The stored list as usable snippets: invalid entries and repeated ids are dropped, at most MAX_SNIPPETS are kept. */
export function normalizeSnippets(raw: unknown): Snippet[] {
  if (!Array.isArray(raw)) return [];
  const seen: Record<string, true> = {};
  const out: Snippet[] = [];
  for (const entry of raw as unknown[]) {
    const snippet = normalizeSnippet(entry);
    if (!snippet || Object.hasOwn(seen, snippet.id)) continue;
    seen[snippet.id] = true;
    out.push(snippet);
    if (out.length === MAX_SNIPPETS) break;
  }
  return out;
}

/** A new id that is unlikely to repeat: time plus random characters. */
export function newSnippetId(now: number = Date.now(), random: () => number = Math.random): string {
  return `s${now.toString(36)}${Math.floor(random() * 36 ** 6)
    .toString(36)
    .padStart(6, '0')}`;
}

/**
 * Checks a snippet the person typed. `existing` is the saved list; the entry being edited is found by `input.id`.
 * Text that looks like HTML (a snippet made on the web) is stored as text.
 */
export function validateSnippet(
  input: SnippetInput,
  existing: Snippet[],
  makeId: () => string = newSnippetId,
): { snippet: Snippet } | { error: string } {
  const name = input.name.trim();
  const subject = input.subject.trim();
  const body = input.body;
  if (name === '') return { error: 'Give the snippet a name.' };
  if (name.length > MAX_NAME_LENGTH) return { error: `Names can be up to ${MAX_NAME_LENGTH} characters.` };
  if (subject.length > MAX_SUBJECT_LENGTH) return { error: `Subjects can be up to ${MAX_SUBJECT_LENGTH} characters.` };
  const editing = input.id !== undefined && existing.some((entry) => entry.id === input.id);
  if (!editing && existing.length >= MAX_SNIPPETS)
    return { error: `You can keep up to ${MAX_SNIPPETS} snippets. Delete one to add another.` };
  if (existing.some((entry) => entry.id !== input.id && entry.name.toLowerCase() === name.toLowerCase()))
    return { error: 'Another snippet already has that name.' };
  if (byteLength(body) > MAX_BODY_BYTES) return { error: `A snippet can be up to ${MAX_BODY_BYTES / 1024} KB.` };
  if (body.trim() === '') return { error: 'Write the text of the snippet.' };
  return { snippet: { id: editing && input.id !== undefined ? input.id : makeId(), name, subject, body } };
}

/** The list with `snippet` added, or replacing the one with the same id. */
export function upsertSnippet(list: Snippet[], snippet: Snippet): Snippet[] {
  return list.some((entry) => entry.id === snippet.id)
    ? list.map((entry) => (entry.id === snippet.id ? snippet : entry))
    : [...list, snippet];
}

export const removeSnippet = (list: Snippet[], id: string): Snippet[] => list.filter((entry) => entry.id !== id);

/** One line of the body for lists. */
export function snippetPreview(snippet: Snippet, length: number = PREVIEW_LENGTH): string {
  const text = snippet.body.replace(/\s+/g, ' ').trim();
  return text.length > length ? `${text.slice(0, length - 1).trimEnd()}...` : text;
}

export interface Insertion {
  text: string;
  subject: string;
  /** Where the caret goes: right after the inserted text. */
  caret: number;
}

/**
 * Puts a snippet into the body at the selection (replacing selected text) and fills an empty subject with the snippet's
 * subject, as the web composer does. A snippet from the web may hold HTML: it is inserted as text.
 */
export function insertSnippet(
  snippet: Snippet,
  body: string,
  subject: string,
  selection: { start: number; end: number },
): Insertion {
  const looksHtml = /<\/?[a-z][^>]*>/i.test(snippet.body);
  const insert = looksHtml ? htmlToText(snippet.body).trim() : snippet.body;
  const start = Math.min(Math.max(0, selection.start), body.length);
  const end = Math.min(Math.max(start, selection.end), body.length);
  return {
    text: body.slice(0, start) + insert + body.slice(end),
    subject: subject.trim() === '' ? snippet.subject : subject,
    caret: start + insert.length,
  };
}

/** The saved snippets. */
export const loadSnippets = (): Snippet[] => normalizeSnippets(kv.getJson<unknown>(KV_KEYS.snippets, []));

/** Saves the whole list; an empty list removes the key. */
export function saveSnippets(list: Snippet[]): void {
  if (list.length === 0) kv.remove(KV_KEYS.snippets);
  else kv.setJson(KV_KEYS.snippets, list);
}
