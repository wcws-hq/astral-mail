import { KV_KEYS, kv } from '@/core/kv';
import { must } from '../test-support';
import {
  MAX_BODY_BYTES,
  MAX_SNIPPETS,
  insertSnippet,
  loadSnippets,
  normalizeSnippets,
  removeSnippet,
  saveSnippets,
  snippetPreview,
  upsertSnippet,
  validateSnippet,
  type Snippet,
} from './snippets';

const thanks: Snippet = { id: 's1', name: 'Thanks', subject: 'Thank you', body: 'Thanks for your message.' };

describe('normalizeSnippets', () => {
  it('keeps usable entries and drops the rest', () => {
    const list = normalizeSnippets([
      thanks,
      { ...thanks },
      { id: 's2', name: '  ', body: 'x' },
      { id: 's3', name: 'No body', body: '' },
      { id: 's4', name: 'Bad subject', body: 'x', subject: 5 },
      { id: 's5', name: 'Big', body: 'x'.repeat(MAX_BODY_BYTES + 1) },
      null,
      'text',
      { id: 's6', name: ' Trim ', body: 'ok' },
    ]);
    expect(list.map((entry) => entry.id)).toEqual(['s1', 's6']);
    expect(list[1]).toMatchObject({ name: 'Trim', subject: '' });
    expect(normalizeSnippets('nope')).toEqual([]);
  });

  it('keeps at most 30', () => {
    const many = Array.from({ length: 40 }, (_, index) => ({ id: `s${index}`, name: `N${index}`, body: 'x' }));
    expect(normalizeSnippets(many)).toHaveLength(MAX_SNIPPETS);
  });
});

describe('validateSnippet', () => {
  const make = () => 'new-id';

  it('accepts a snippet and gives it an id', () => {
    expect(validateSnippet({ name: ' Hello ', subject: ' Hi ', body: 'Text' }, [], make)).toEqual({
      snippet: { id: 'new-id', name: 'Hello', subject: 'Hi', body: 'Text' },
    });
  });

  it('keeps the id when editing and allows the same name for the same snippet', () => {
    expect(validateSnippet({ id: 's1', name: 'thanks', subject: '', body: 'New' }, [thanks], make)).toEqual({
      snippet: { id: 's1', name: 'thanks', subject: '', body: 'New' },
    });
  });

  it('says plainly what is wrong', () => {
    expect(validateSnippet({ name: '', subject: '', body: 'x' }, [])).toEqual({ error: 'Give the snippet a name.' });
    expect(validateSnippet({ name: 'THANKS', subject: '', body: 'x' }, [thanks])).toEqual({
      error: 'Another snippet already has that name.',
    });
    expect(validateSnippet({ name: 'A', subject: '', body: '  ' }, [])).toEqual({
      error: 'Write the text of the snippet.',
    });
    expect(validateSnippet({ name: 'A', subject: '', body: 'x'.repeat(MAX_BODY_BYTES + 1) }, [])).toEqual({
      error: 'A snippet can be up to 20 KB.',
    });
    const full = Array.from({ length: MAX_SNIPPETS }, (_, index) => ({
      ...thanks,
      id: `s${index}`,
      name: `N${index}`,
    }));
    expect(validateSnippet({ name: 'One more', subject: '', body: 'x' }, full)).toEqual({
      error: 'You can keep up to 30 snippets. Delete one to add another.',
    });
  });
});

describe('list helpers', () => {
  it('adds, replaces and removes', () => {
    const other = { ...thanks, id: 's2', name: 'Other' };
    expect(upsertSnippet([thanks], other)).toEqual([thanks, other]);
    expect(upsertSnippet([thanks, other], { ...thanks, body: 'Changed' }).map((entry) => entry.body)).toEqual([
      'Changed',
      thanks.body,
    ]);
    expect(removeSnippet([thanks, other], 's1')).toEqual([other]);
  });

  it('shortens the preview to one line', () => {
    const long = { ...thanks, body: `Line one\n\nline   two ${'word '.repeat(40)}` };
    const preview = snippetPreview(long, 30);
    expect(preview).toHaveLength(32);
    expect(preview.startsWith('Line one line two word')).toBe(true);
    expect(preview.endsWith('...')).toBe(true);
  });
});

describe('insertSnippet', () => {
  it('puts the text at the caret and fills an empty subject', () => {
    const result = insertSnippet(thanks, 'Hi ,\nBye', '', { start: 3, end: 3 });
    expect(result).toEqual({ text: 'Hi Thanks for your message.,\nBye', subject: 'Thank you', caret: 27 });
  });

  it('replaces the selection and keeps a subject that is already there', () => {
    const result = insertSnippet(thanks, 'abcdef', 'Mine', { start: 1, end: 4 });
    expect(result).toMatchObject({ text: 'aThanks for your message.ef', subject: 'Mine' });
  });

  it('keeps the selection inside the text', () => {
    expect(insertSnippet(thanks, 'ab', '', { start: 50, end: 60 }).text).toBe('abThanks for your message.');
  });

  it('inserts a snippet written with HTML as text', () => {
    const html = { ...thanks, body: '<p>Hello<br>there</p>' };
    expect(insertSnippet(html, '', 'S', { start: 0, end: 0 }).text).toBe('Hello\nthere');
  });
});

describe('storage', () => {
  afterEach(() => {
    kv.remove(KV_KEYS.snippets);
  });

  it('round trips through the device store and removes the key for an empty list', () => {
    saveSnippets([thanks]);
    expect(loadSnippets()).toEqual([thanks]);
    expect(must(kv.get(KV_KEYS.snippets))).toContain('Thanks');
    saveSnippets([]);
    expect(kv.get(KV_KEYS.snippets)).toBeNull();
    expect(loadSnippets()).toEqual([]);
  });

  it('survives a damaged store', () => {
    kv.set(KV_KEYS.snippets, '{not json');
    expect(loadSnippets()).toEqual([]);
  });
});
