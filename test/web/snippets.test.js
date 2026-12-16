import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_BODY_BYTES,
  MAX_NAME_LENGTH,
  MAX_SNIPPETS,
  MAX_SUBJECT_LENGTH,
  byteLength,
  htmlToText,
  insertionFor,
  newSnippetId,
  normalizeSnippet,
  normalizeSnippets,
  removeSnippet,
  snippetPreview,
  textToHtml,
  upsertSnippet,
  validateSnippet,
} from '../../web/js/views/mail/snippets.js';

const make = (id, name, extra = {}) => ({ id, name, subject: '', body: 'Hello', html: false, ...extra });
const ids = () => {
  let count = 0;
  return () => `id${++count}`;
};

describe('normalizeSnippets', () => {
  it('keeps valid entries and drops everything else', () => {
    const list = normalizeSnippets([
      make('a', ' Thanks '),
      { id: 'b', name: '', body: 'x' },
      { id: 'c', name: 'No body', body: '' },
      null,
      'text',
      { name: 'No id', body: 'x' },
      make('d', 'Long subject', { subject: 'x'.repeat(MAX_SUBJECT_LENGTH + 1) }),
      make('e', 'Long name'.padEnd(MAX_NAME_LENGTH + 1, 'x')),
      make('f', 'Huge', { body: 'x'.repeat(MAX_BODY_BYTES + 1) }),
    ]);
    assert.deepEqual(list, [{ id: 'a', name: 'Thanks', subject: '', body: 'Hello', html: false }]);
  });

  it('treats anything that is not an array as empty and drops repeated ids', () => {
    assert.deepEqual(normalizeSnippets(undefined), []);
    assert.deepEqual(normalizeSnippets({ 0: make('a', 'A') }), []);
    assert.equal(normalizeSnippets([make('a', 'A'), make('a', 'B')]).length, 1);
  });

  it('keeps at most 30', () => {
    const many = Array.from({ length: 45 }, (_, index) => make(`id${index}`, `Name ${index}`));
    assert.equal(normalizeSnippets(many).length, MAX_SNIPPETS);
  });

  it('counts the size in bytes, not characters', () => {
    assert.equal(byteLength('é'), 2);
    assert.equal(normalizeSnippet(make('a', 'A', { body: 'é'.repeat(MAX_BODY_BYTES / 2) })).id, 'a');
    assert.equal(normalizeSnippet(make('a', 'A', { body: 'é'.repeat(MAX_BODY_BYTES / 2 + 1) })), null);
  });

  it('only accepts html: true as HTML', () => {
    assert.equal(normalizeSnippet(make('a', 'A', { html: 'yes' })).html, false);
    assert.equal(normalizeSnippet(make('a', 'A', { html: true })).html, true);
  });
});

describe('validateSnippet', () => {
  it('builds a snippet with a new id', () => {
    const result = validateSnippet({ name: ' Thanks ', subject: ' Re: hi ', body: 'Thank you' }, [], { makeId: ids() });
    assert.deepEqual(result, { snippet: { id: 'id1', name: 'Thanks', subject: 'Re: hi', body: 'Thank you', html: false } });
  });

  it('asks for a name and a body', () => {
    assert.match(validateSnippet({ name: ' ', body: 'x' }, []).error, /name/);
    assert.match(validateSnippet({ name: 'A', body: '  \n ' }, []).error, /text/);
    assert.match(validateSnippet({ name: 'A', body: '<p> </p><br>', html: true }, []).error, /text/);
  });

  it('enforces the limits', () => {
    assert.match(validateSnippet({ name: 'x'.repeat(MAX_NAME_LENGTH + 1), body: 'x' }, []).error, /Names/);
    assert.match(validateSnippet({ name: 'A', subject: 'x'.repeat(MAX_SUBJECT_LENGTH + 1), body: 'x' }, []).error, /Subjects/);
    assert.match(validateSnippet({ name: 'A', body: 'x'.repeat(MAX_BODY_BYTES + 1) }, []).error, /20 KB/);
    const full = Array.from({ length: MAX_SNIPPETS }, (_, index) => make(`id${index}`, `Name ${index}`));
    assert.match(validateSnippet({ name: 'One more', body: 'x' }, full).error, /30/);
  });

  it('still lets a full list edit one of its snippets', () => {
    const full = Array.from({ length: MAX_SNIPPETS }, (_, index) => make(`id${index}`, `Name ${index}`));
    const result = validateSnippet({ id: 'id3', name: 'Renamed', body: 'New' }, full);
    assert.equal(result.snippet.id, 'id3');
  });

  it('refuses a name used by another snippet, in any case, but not by the one being edited', () => {
    const existing = [make('a', 'Thanks'), make('b', 'Other')];
    assert.match(validateSnippet({ name: 'thanks', body: 'x' }, existing).error, /already/);
    assert.match(validateSnippet({ id: 'b', name: 'THANKS', body: 'x' }, existing).error, /already/);
    assert.ok(validateSnippet({ id: 'a', name: 'thanks', body: 'x' }, existing).snippet);
  });

  it('sanitises an HTML body before checking the size and keeps plain bodies untouched', () => {
    const calls = [];
    const sanitize = (value) => {
      calls.push(value);
      return value.replace(/<script>.*<\/script>/g, '');
    };
    const html = validateSnippet({ name: 'A', body: '<p>Hi</p><script>alert(1)</script>', html: true }, [], { sanitize });
    assert.equal(html.snippet.body, '<p>Hi</p>');
    const plain = validateSnippet({ name: 'B', body: '<script>stays text</script>', html: false }, [], { sanitize });
    assert.equal(plain.snippet.body, '<script>stays text</script>');
    assert.equal(calls.length, 1);
  });
});

describe('list edits', () => {
  it('adds, replaces and removes without changing the input', () => {
    const list = [make('a', 'A'), make('b', 'B')];
    const added = upsertSnippet(list, make('c', 'C'));
    assert.deepEqual(added.map((entry) => entry.id), ['a', 'b', 'c']);
    const replaced = upsertSnippet(list, make('a', 'A2'));
    assert.deepEqual(replaced.map((entry) => entry.name), ['A2', 'B']);
    assert.deepEqual(removeSnippet(list, 'a').map((entry) => entry.id), ['b']);
    assert.equal(list.length, 2);
  });

  it('makes ids that differ and fit the id limit', () => {
    const one = newSnippetId(1_700_000_000_000, () => 0.123);
    const two = newSnippetId(1_700_000_000_000, () => 0.456);
    assert.notEqual(one, two);
    assert.ok(one.length < 64);
  });
});

describe('text and HTML conversion', () => {
  it('escapes every character of a plain text snippet when it goes into HTML', () => {
    assert.equal(textToHtml('a <b>"x"</b> & \'y\'\nline 2'), 'a &lt;b&gt;&quot;x&quot;&lt;/b&gt; &amp; &#39;y&#39;<br>line 2');
    assert.equal(textToHtml('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert(1)&gt;');
  });

  it('turns HTML into readable text', () => {
    assert.equal(htmlToText('<p>Hello&nbsp;there</p><p>Fish &amp; chips</p>'), 'Hello there\nFish & chips');
    assert.equal(htmlToText('one<br>two<br/>three'), 'one\ntwo\nthree');
    assert.equal(htmlToText('&amp;lt;b&amp;gt;'), '&lt;b&gt;');
  });

  it('picks the right form for the editor', () => {
    const plain = make('a', 'A', { body: 'x < y\nz' });
    const rich = make('b', 'B', { body: '<p>Hi <b>you</b></p>', html: true });
    assert.equal(insertionFor(plain, true), 'x &lt; y<br>z');
    assert.equal(insertionFor(plain, false), 'x < y\nz');
    assert.equal(insertionFor(rich, true), '<p>Hi <b>you</b></p>');
    assert.equal(insertionFor(rich, false), 'Hi you');
  });

  it('makes a one-line preview', () => {
    assert.equal(snippetPreview(make('a', 'A', { body: 'one\n\n two   three' })), 'one two three');
    assert.equal(snippetPreview(make('a', 'A', { body: 'x'.repeat(200) }), 20), `${'x'.repeat(19)}...`);
    assert.equal(snippetPreview(make('a', 'A', { body: '<p>Hi</p><p>there</p>', html: true })), 'Hi there');
  });
});
