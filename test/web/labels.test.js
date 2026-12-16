import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  appliedText, filterLabels, hasLabel, hasLabelNamed, labelRules, labelStates, messageLabels, newLabelProblem, nextOperation, ruleEntries, rowChipLimit, splitChips, withLabel,
} from '../../web/js/views/mail/label-model.js';
import { labelChip, labelChips, labelDot } from '../../web/js/views/mail/label-chips.js';
import { parseLabels } from '../../web/js/views/mail/messages.js';
import { seedForm, buildFilter, summarize } from '../../web/js/views/mail/quick-filter.js';
import { LABEL_PALETTE } from '../../web/js/core/label-colors.js';
import { addLabelTo, applyLabels, buildLabelsModel, labelKeyFor, MAX_LABEL_NAME, newLabel, validateLabels } from '../../web/js/views/settings/model/labels.js';
import { buildSavePayload } from '../../web/js/views/settings/model/save.js';
import { compileIntent, summarizeFilter } from '../../web/js/views/settings/model/nl-rules.js';
import { parseRuleText } from '../../web/js/views/settings/model/nl-rules-parser.js';

const LABELS = parseLabels({ $label1: ['Important', '#F00'], $label2: ['Work', '#F90'], $label3: ['Personal', '#0C0'], receipts: ['Receipts', '#3d9bc2'] });

describe('which labels a message has', () => {
  it('matches flags to labels ignoring case and keeps the order of the labels', () => {
    assert.deepEqual(messageLabels(['seen', '$Label2', 'receipts', '$label1'], LABELS).map((label) => label.id), ['$label1', '$label2', 'receipts']);
  });

  it('leaves out flags that are not labels and labels that were deleted', () => {
    assert.deepEqual(messageLabels(['seen', 'flagged', '$label9', '$forwarded'], LABELS), []);
  });

  it('knows user-defined keywords, not only $label1 to $label5', () => {
    assert.equal(hasLabel(['Receipts'], 'receipts'), true);
    assert.equal(hasLabel(['seen'], 'receipts'), false);
  });

  it('adds and removes a label without duplicates or case variants', () => {
    assert.deepEqual(withLabel(['seen'], '$label1', true), ['seen', '$label1']);
    assert.deepEqual(withLabel(['seen', '$Label1'], '$label1', true), ['seen', '$label1']);
    assert.deepEqual(withLabel(['seen', '$Label1'], '$label1', false), ['seen']);
  });
});

describe('the state of a label across a selection', () => {
  const flags = [['$label1', 'seen'], ['$label1', '$label2'], ['seen']];

  it('is all, some or none', () => {
    const states = labelStates(LABELS, flags);
    assert.equal(states.get('$label1'), 'some');
    assert.equal(states.get('$label2'), 'some');
    assert.equal(states.get('$label3'), 'none');
    assert.equal(labelStates(LABELS, [['$label1'], ['$LABEL1']]).get('$label1'), 'all');
  });

  it('is none for an empty selection', () => {
    assert.equal(labelStates(LABELS, []).get('$label1'), 'none');
  });

  it('is indeterminate only when part of the selection has the label', () => {
    assert.equal(labelStates(LABELS, [['$label1'], []]).get('$label1'), 'some');
    assert.equal(labelStates(LABELS, [['$label1']]).get('$label1'), 'all');
    assert.equal(labelStates(LABELS, [[]]).get('$label1'), 'none');
  });

  it('puts the label on everything unless everything has it already', () => {
    assert.equal(nextOperation('none'), 'add');
    assert.equal(nextOperation('some'), 'add');
    assert.equal(nextOperation('all'), 'remove');
  });
});

describe('searching the labels', () => {
  it('keeps every label for an empty search', () => {
    assert.equal(filterLabels(LABELS, '  '), LABELS);
  });

  it('matches anywhere in the name, ignoring case, names that start with it first', () => {
    const labels = parseLabels({ a: ['Work stuff', '#000'], b: ['Homework', '#000'], c: ['Worker', '#000'], d: ['Play', '#000'] });
    assert.deepEqual(filterLabels(labels, 'WORK').map((label) => label.id), ['a', 'c', 'b']);
    assert.deepEqual(filterLabels(labels, 'zzz'), []);
  });

  it('finds out whether a name is taken', () => {
    assert.equal(hasLabelNamed(LABELS, ' work '), true);
    assert.equal(hasLabelNamed(LABELS, 'Works'), false);
  });

  it('explains a bad new name', () => {
    assert.equal(newLabelProblem('', LABELS, 60), 'Enter a label name.');
    assert.equal(newLabelProblem('x'.repeat(61), LABELS, 60), 'Use 60 characters or fewer.');
    assert.equal(newLabelProblem('work', LABELS, 60), 'A label with this name exists.');
    assert.equal(newLabelProblem('Travel', LABELS, 60), '');
  });
});

describe('the chips of a row', () => {
  it('shows every chip up to the limit', () => {
    assert.deepEqual(splitChips([1, 2], 2), { shown: [1, 2], hidden: [] });
    assert.deepEqual(splitChips([], 3), { shown: [], hidden: [] });
  });

  it('puts the rest in the +N chip', () => {
    assert.deepEqual(splitChips([1, 2, 3, 4, 5], 3), { shown: [1, 2, 3], hidden: [4, 5] });
    assert.deepEqual(splitChips([1, 2, 3], 2), { shown: [1, 2], hidden: [3] });
  });

  it('draws three chips in the classic layout and in a narrow Modern list, where they sit under the subject', () => {
    assert.equal(rowChipLimit({ modern: false, width: 900 }), 3);
    assert.equal(rowChipLimit({ modern: false, width: 300 }), 3);
    assert.equal(rowChipLimit({ modern: true, width: 400 }), 3);
    assert.equal(rowChipLimit({ modern: true, width: 619 }), 3);
  });

  it('draws one chip beside the subject in a middling Modern list and two in a wide one', () => {
    assert.equal(rowChipLimit({ modern: true, width: 620 }), 1);
    assert.equal(rowChipLimit({ modern: true, width: 779 }), 1);
    assert.equal(rowChipLimit({ modern: true, width: 780 }), 2);
    assert.equal(rowChipLimit({ modern: true, width: 1400 }), 2);
  });
});

describe('the filters that apply a label', () => {
  const filters = [
    { name: 'From the boss', active: 1, actions: [{ method: 'addflag', argument: '$label1' }, { method: 'fileinto', argument: 'Work' }] },
    { name: 'Invoices', active: 0, actions: [{ method: 'addflag', argument: 'Receipts' }, { method: 'addflag', argument: 'receipts' }] },
    { name: 'Seen', active: 1, actions: [{ method: 'addflag', argument: 'seen' }] },
    { name: 'Gone', active: 1, actions: [{ method: 'addflag', argument: '$label9' }] },
    { name: 'No actions', active: 1 },
  ];

  it('lists them per label with their position and whether they are on', () => {
    const rules = labelRules(filters, LABELS);
    assert.deepEqual(rules.get('$label1'), [{ index: 0, name: 'From the boss', active: true }]);
    assert.deepEqual(rules.get('receipts'), [{ index: 1, name: 'Invoices', active: false }]);
    assert.deepEqual(rules.get('$label2'), []);
  });

  it('ignores flags that are not labels', () => {
    assert.equal([...labelRules(filters, LABELS).values()].flat().some((rule) => rule.name === 'Seen' || rule.name === 'Gone'), false);
  });
});

describe('the always-label entries', () => {
  it('name the rule they create when a label is chosen', () => {
    assert.deepEqual(ruleEntries({ sender: 'sam@x.com', subject: 'Re: Invoice 42', labelName: 'Work' }), [
      { kind: 'from', text: 'Always label mail from sam@x.com as Work' },
      { kind: 'subject', text: 'Always label mail with subject containing "Invoice 42" as Work' },
    ]);
  });

  it('end in "as..." when the dialog still has to ask for the label', () => {
    assert.deepEqual(ruleEntries({ sender: 'sam@x.com', subject: '' }).map((entry) => entry.text), ['Always label mail from sam@x.com as...']);
  });

  it('shorten long senders and subjects and drop an empty one', () => {
    const [from, subject] = ruleEntries({ sender: `${'a'.repeat(50)}@example.com`, subject: 'Fwd: A very long subject line that goes on and on', labelName: 'Work' });
    assert.ok(from.text.length < 70);
    assert.ok(from.text.includes('\u2026'));
    assert.ok(subject.text.includes('\u2026'));
    assert.deepEqual(ruleEntries({ sender: '', subject: 'Re:' }), []);
  });
});

describe('the undo text', () => {
  it('counts the messages', () => {
    assert.equal(appliedText(3, true), 'Labeled 3 messages');
    assert.equal(appliedText(1, true), 'Labeled 1 message');
    assert.equal(appliedText(2, false), 'Removed the label from 2 messages');
  });
});

describe('a filter that labels', () => {
  it('is prefilled with the sender or the subject and the chosen label', () => {
    const message = { from: 'sam@x.com', subject: 'Re: Invoice 42' };
    assert.deepEqual(
      { from: seedForm(message, { only: 'from', label: '$label2' }).from, subject: seedForm(message, { only: 'from', label: '$label2' }).subject, label: seedForm(message, { only: 'from', label: '$label2' }).label },
      { from: 'sam@x.com', subject: '', label: '$label2' },
    );
    const bySubject = seedForm(message, { only: 'subject', label: 'receipts' });
    assert.equal(bySubject.from, '');
    assert.equal(bySubject.subject, 'Invoice 42');
    assert.equal(seedForm(message).label, '');
  });

  it('writes the same flag action as the Settings editor, with the label key as its argument', () => {
    const filter = buildFilter(seedForm({ from: 'sam@x.com', subject: '' }, { only: 'from', label: 'receipts' }));
    assert.deepEqual(filter.actions, [{ method: 'addflag', argument: 'receipts' }]);
    assert.deepEqual(filter.rules, [{ field: 'from', operator: 'contains', value: 'sam@x.com' }]);
    assert.equal(summarize(seedForm({ from: 'sam@x.com' }, { only: 'from', label: 'receipts' }), { labelName: 'Receipts' }), 'When a message is from sam@x.com, label it Receipts.');
  });
});

describe('plain-words rules and label ids', () => {
  const ctx = {
    capabilities: ['fileinto', 'imap4flags', 'regex', 'body'],
    features: { forward: true, notification: false },
    folders: [],
    labels: LABELS,
    contacts: new Map(),
  };

  it('label a message with the same key the label panel and the Settings editor use', () => {
    const personal = compileIntent(parseRuleText('label mail from sam@x.com as Personal'), ctx);
    const receipts = compileIntent(parseRuleText('label mail from billing@x.com as Receipts'), ctx);
    assert.deepEqual(personal.filter.actions, [{ method: 'addflag', argument: '$label3' }]);
    assert.deepEqual(receipts.filter.actions, [{ method: 'addflag', argument: 'receipts' }]);
  });

  it('describe a user-defined label by its name', () => {
    const compiled = compileIntent(parseRuleText('label mail from billing@x.com as Receipts'), ctx);
    assert.ok(summarizeFilter(compiled.filter, ctx).includes('label it "Receipts"'), summarizeFilter(compiled.filter, ctx));
    assert.ok(compiled.filter.name.toLowerCase().includes('label receipts'), compiled.filter.name);
  });
});

describe('keys for new labels', () => {
  it('are the name in lowercase letters and digits', () => {
    assert.equal(labelKeyFor('Receipts', []), 'receipts');
    assert.equal(labelKeyFor('  Q4 Planning / 2025 ', []), 'q4-planning-2025');
    assert.equal(labelKeyFor('Crème brûlée', []), 'creme-brulee');
  });

  it('never contain a character SOGo or IMAP would mishandle', () => {
    for (const name of ['a_b', 'x (y)', 'quote"d', '100%', 'back\\slash', 'star*', 'brace{s}', '$dollar', '_$odd']) {
      assert.match(labelKeyFor(name, []), /^[a-z0-9-]+$/, name);
    }
  });

  it('are made unique among the keys in use, whatever their case', () => {
    assert.equal(labelKeyFor('Work', ['work']), 'work2');
    assert.equal(labelKeyFor('Work', ['WORK', 'work2']), 'work3');
  });

  it('avoid the keywords a mail server uses for its own flags', () => {
    assert.equal(labelKeyFor('Draft', []), 'draft-label');
    assert.equal(labelKeyFor('Seen', []), 'seen-label');
    assert.equal(labelKeyFor('Junk', []), 'junk-label');
  });

  it('fall back to "label" for a name with no Latin letters', () => {
    assert.equal(labelKeyFor('\u65c5\u884c', []), 'label');
    assert.equal(labelKeyFor('\u65c5\u884c', ['label']), 'label2');
  });

  it('are short enough, cut at a word when there is one', () => {
    assert.ok(labelKeyFor('x'.repeat(200), []).length <= 40);
    assert.equal(labelKeyFor('Travel and long-haul bookings for the whole year', []), 'travel-and-long-haul-bookings-for-the');
    assert.equal(labelKeyFor('Receipts and invoices from every supplier we use', []), 'receipts-and-invoices-from-every');
    assert.equal(labelKeyFor('Supercalifragilisticexpialidocious-and-more-words-here', []), 'supercalifragilisticexpialidocious-and');
  });
});

describe('creating a label', () => {
  const defaults = {
    SOGoMailLabelsColors: { $label1: ['Important', '#F00'], $label2: ['Work', '#F90'] },
    SOGoSieveFilters: [{ name: 'F', active: 1, actions: [{ method: 'addflag', argument: '$label1' }] }],
    SOGoTimeZone: 'UTC',
    SOGoMailAutoSave: '5',
  };
  const loaded = { defaults, settings: { Mail: { x: 1 }, AstralMail: { folderColors: { a: 'red' } } } };

  it('gets a key from its name and the next unused palette color', () => {
    const made = newLabel(buildLabelsModel(defaults), '  Receipts ');
    assert.deepEqual(made, { key: 'receipts', name: 'Receipts', color: LABEL_PALETTE[0].hex });
  });

  it('changes only the labels in what is saved', () => {
    const payload = buildSavePayload(loaded, (draft) => addLabelTo(draft, { name: 'Receipts', color: '#3d9bc2' }));
    assert.deepEqual(payload.defaults.SOGoMailLabelsColors, { $label1: ['Important', '#F00'], $label2: ['Work', '#F90'], receipts: ['Receipts', '#3d9bc2'] });
    assert.deepEqual({ ...payload.defaults, SOGoMailLabelsColors: undefined }, { ...defaults, SOGoMailLabelsColors: undefined });
    assert.deepEqual(payload.settings, loaded.settings);
  });

  it('leaves the loaded preferences alone', () => {
    buildSavePayload(loaded, (draft) => addLabelTo(draft, { name: 'Another', color: '#111111' }));
    assert.deepEqual(Object.keys(defaults.SOGoMailLabelsColors), ['$label1', '$label2']);
  });

  it('keeps the existing labels in order and returns the new one', () => {
    const draft = structuredClone(defaults);
    const made = addLabelTo(draft, { name: 'Work' });
    assert.equal(made.key, 'work');
    assert.deepEqual(Object.keys(draft.SOGoMailLabelsColors), ['$label1', '$label2', 'work']);
  });

  it('round-trips through the settings model', () => {
    const draft = structuredClone(defaults);
    applyLabels(draft, buildLabelsModel(draft));
    assert.deepEqual(draft.SOGoMailLabelsColors, defaults.SOGoMailLabelsColors);
  });
});

describe('validating labels', () => {
  it('asks for a name, rejects long and repeated names and bad keys', () => {
    const model = { labels: [
      { key: 'a', name: '', color: '#000' },
      { key: 'b', name: 'x'.repeat(MAX_LABEL_NAME + 1), color: '#000' },
      { key: 'c', name: 'Same', color: '#000' },
      { key: 'd', name: 'same', color: '#000' },
      { key: 'bad key', name: 'Ok', color: '#000' },
    ] };
    const errors = validateLabels(model);
    assert.equal(errors['labels.0.name'], 'Enter a label name.');
    assert.equal(errors['labels.1.name'], `Use ${MAX_LABEL_NAME} characters or fewer.`);
    assert.equal(errors['labels.2.name'], undefined);
    assert.equal(errors['labels.3.name'], 'Another label has this name.');
    assert.equal(errors['labels.4.key'], 'Invalid label key.');
  });
});

describe('chip markup', () => {
  const [important, work, personal, , ] = LABELS;
  const text = (markup) => String(markup);

  it('draws a dot, the name and the colors of both themes', () => {
    const markup = text(labelChip(work));
    assert.match(markup, /class="lbl-chip"/);
    assert.match(markup, /--lbl-bg-d:/);
    assert.match(markup, /--lbl-fg-l:/);
    assert.match(markup, /class="lbl-dot"/);
    assert.match(markup, /<span class="lbl-name">Work<\/span>/);
    assert.match(markup, /title="Label: Work"/);
  });

  it('escapes a label name', () => {
    const markup = text(labelChip({ id: 'x', name: '<img src=x onerror=alert(1)> & "q"', color: '#123456' }));
    assert.ok(!markup.includes('<img'));
    assert.ok(markup.includes('&lt;img'));
    assert.ok(markup.includes('&quot;q&quot;'));
  });

  it('marks a label just added so it can be highlighted once', () => {
    assert.match(text(labelChips([work, personal], { fresh: new Set(['$label3']) })), /lbl-chip is-new"[^>]*data-label="\$label3"/);
    assert.ok(!text(labelChips([work])).includes('is-new'));
  });

  it('adds a +N chip that names the labels it hides', () => {
    const markup = text(labelChips([important, work, personal], { max: 1 }));
    assert.equal(markup.match(/class="lbl-chip(?: is-new)?"/g)?.length, 1);
    assert.match(markup, /lbl-more" title="Work, Personal" aria-label="2 more labels: Work, Personal">\+2</);
    assert.match(text(labelChips([important, work], { max: 1 })), /aria-label="1 more label: Work">\+1</);
  });

  it('shows every label when there is no limit, and nothing for no labels', () => {
    assert.equal(text(labelChips([important, work, personal])).match(/data-label=/g)?.length, 3);
    assert.equal(text(labelChips([])), '');
  });

  it('draws a plain dot for the sidebar', () => {
    assert.match(text(labelDot('#F00')), /class="lbl-dot" style="--lbl:#ff0000/);
  });
});
