import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pageHtml, paneHtml, rowHtml } from '../../web/js/views/mail/jobs-markup.js';

const ROW = {
  key: 'abc_-123',
  seed: 'Dana Whitfield',
  sender: 'To: Dana <script>alert(1)</script>',
  subject: 'Quarterly "numbers"',
  label: 'Not sent',
  tone: 'red',
  time: '12:00 PM',
  iso: '2030-01-09T11:00:00.000Z',
  hint: '',
  urgent: true,
  aria: 'To: Dana: Quarterly numbers. Not sent',
  quick: { id: 'remove', label: 'Dismiss', icon: 'check' },
};

const MODEL = {
  eyebrow: 'Scheduled message',
  title: 'Subject <b>one</b>',
  chips: [{ label: 'Scheduled', tone: 'blue' }],
  facts: [{ label: 'To (2)', chips: ['Dana', 'bob@example.test'] }, { label: 'Send time', text: 'Friday at 9:00 AM UTC', hint: 'in 2 hours' }],
  notes: [{ tone: 'error', text: 'It failed.' }],
  footnote: 'The text is kept encrypted.',
  actions: [{ id: 'open-draft', label: 'Open draft', primary: true }, { id: 'open', label: 'Open message', href: '#/mail/Sent/12' }],
};

describe('a row', () => {
  it('is a message row with the parts the list styles and the keyboard commands look for', () => {
    const markup = String(rowHtml(ROW, { checked: false, open: false, noun: 'scheduled message', modern: true }));
    assert.match(markup, /class="mail-row job-row unread"/);
    assert.match(markup, /data-key="abc_-123"/);
    assert.match(markup, /data-select="abc_-123"/);
    assert.match(markup, /<div class="mail-from">To: Dana &lt;script&gt;/);
    assert.match(markup, /<div class="mail-subject">Quarterly &quot;numbers&quot;<\/div>/);
    assert.match(markup, /<span class="mail-tag job-tone-red">Not sent<\/span>/);
    assert.match(markup, /<time class="mail-time" datetime="2030-01-09T11:00:00.000Z">12:00 PM<\/time>/);
    assert.doesNotMatch(markup, /<script>/);
    assert.doesNotMatch(markup, /mail-star|data-star/, 'no star on these rows');
  });

  it('marks a checked row and the open one, and says what selecting does', () => {
    const markup = String(rowHtml({ ...ROW, urgent: false }, { checked: true, open: true, noun: 'reminder', modern: false }));
    assert.match(markup, /class="mail-row job-row selected checked"/);
    assert.match(markup, /aria-selected="true"/);
    assert.match(markup, /aria-label="Deselect reminder"/);
  });

  it('has the quick action only in the Modern layout, and the countdown when there is one', () => {
    assert.match(String(rowHtml(ROW, { checked: false, open: false, noun: 'x', modern: true })), /data-row-act="remove"/);
    assert.doesNotMatch(String(rowHtml(ROW, { checked: false, open: false, noun: 'x', modern: false })), /row-hover/);
    assert.doesNotMatch(String(rowHtml({ ...ROW, quick: null }, { checked: false, open: false, noun: 'x', modern: true })), /row-hover/);
    assert.match(String(rowHtml({ ...ROW, hint: 'in 2 hours' }, { checked: false, open: false, noun: 'x', modern: true })), /<span class="job-hint">in 2 hours<\/span>/);
  });
});

describe('the reading pane', () => {
  it('Modern: the pane frame, the facts, and the actions as pills (links stay links)', () => {
    const markup = String(paneHtml(MODEL, true));
    assert.match(markup, /class="md-msg msg job-detail"/);
    assert.match(markup, /<h2 class="md-subject">Subject &lt;b&gt;one&lt;\/b&gt;<\/h2>/);
    assert.match(markup, /<dt>To \(2\)<\/dt><dd><ul class="job-people"><li>Dana<\/li><li>bob@example.test<\/li><\/ul>/);
    assert.match(markup, /<span class="job-hint">in 2 hours<\/span>/);
    assert.match(markup, /<p class="job-note is-error">It failed.<\/p>/);
    assert.match(markup, /<p class="job-footnote">The text is kept encrypted.<\/p>/);
    assert.match(markup, /<button type="button" class="md-pill" data-job-action="open-draft">Open draft<\/button>/);
    assert.match(markup, /<a class="md-pill" href="#\/mail\/Sent\/12">Open message<\/a>/);
  });

  it('Classic: the preview card, with buttons', () => {
    const markup = String(paneHtml(MODEL, false));
    assert.match(markup, /class="preview-topbar"/);
    assert.match(markup, /<h2 class="preview-title">/);
    assert.match(markup, /<button type="button" class="btn small primary" data-job-action="open-draft">/);
    assert.match(markup, /<a class="btn small" href="#\/mail\/Sent\/12">/);
    assert.doesNotMatch(markup, /md-pill/);
  });

  it('has no action bar and no footnote when there is nothing to put in them', () => {
    const markup = String(paneHtml({ ...MODEL, actions: [], footnote: '', notes: [] }, true));
    assert.doesNotMatch(markup, /md-reply/);
    assert.doesNotMatch(markup, /job-footnote|job-note/);
  });
});

describe('the page of one item', () => {
  it('has a link back to the list in both layouts', () => {
    for (const modern of [true, false]) {
      const markup = String(pageHtml(MODEL, modern, '#/mail/~scheduled', 'Scheduled'));
      assert.match(markup, /<a href="#\/mail\/~scheduled" class="back-link">.*Back to Scheduled<\/a>/, modern ? 'modern' : 'classic');
      assert.match(markup, /class="message-layout/);
      assert.match(markup, /Subject &lt;b&gt;one&lt;\/b&gt;/);
    }
    assert.match(String(pageHtml(MODEL, true, '#/x', 'X')), /message-layout md-page/);
    assert.match(String(pageHtml(MODEL, false, '#/x', 'X')), /<h1 class="message-page-title">/);
  });
});
