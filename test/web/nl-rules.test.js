import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { validateFilter } from '../../web/js/views/settings/model/filters.js';
import { buildFilter as quickBuildFilter, emptyForm } from '../../web/js/views/mail/quick-filter.js';
import {
  addressProblems, compileIntent, decodeAlternation, describeRule, dryRun, encodeAlternation, EXAMPLES, folderCreationPlan, folderList, namesToLookup, parseWordList, resolveFolder, resolveLabel,
  riskyEffects, rulesForWords, summarizeFilter, WRITE_RULE_SEGMENT,
} from '../../web/js/views/settings/model/nl-rules.js';
import { describeIntent, editDistance, parseRuleText, tokenize } from '../../web/js/views/settings/model/nl-rules-parser.js';

/** One line per parse: ok, match mode, conditions, actions, and how many things are missing or unsupported. */
function sig(text) {
  const result = parseRuleText(text);
  const conditions = result.conditions.map((condition) => {
    if (condition.label) return `${condition.negate ? '!' : ''}${condition.field}.${condition.label}`;
    let word;
    if (condition.field === 'attachment') word = 'attachment';
    else if (condition.field === 'size') word = `size.${condition.op}.${condition.kb}`;
    else word = `${condition.field}.${condition.affix ?? condition.op}${condition.header ? `[${condition.header}]` : ''}:${condition.values.map((value) => value.text).join('|')}`;
    return (condition.negate ? '!' : '') + word;
  });
  const actions = result.actions.map((action) => {
    switch (action.type) {
      case 'move': return `move:${action.target}`;
      case 'forward': return `forward:${action.address}`;
      case 'mark': return `mark:${action.flag}`;
      case 'label': return `label:${action.name}`;
      case 'delete': return action.permanent ? 'delete!' : 'delete';
      default: return action.type;
    }
  });
  return `${result.ok ? 'OK' : 'NO'} ${result.everything ? 'ALL ' : ''}${result.match} [${conditions.join(' & ')}] => ${actions.join(', ')}${result.missing.length ? ` MISSING:${result.missing.length}` : ''}${result.problems.length ? ` PROBLEMS:${result.problems.length}` : ''}`;
}

const PHRASES = [
  ["Move receipts to Finance", "OK all [subject.receipts] => move:Finance"],
  ["Mark emails from newsletter@x.com as read", "OK all [from.contains:newsletter@x.com] => mark:seen"],
  ["Delete messages with subject containing unsubscribe", "OK all [subject.contains:unsubscribe] => delete"],
  ["Flag mail from my boss", "OK all [from.contains:my boss] => flag"],
  ["Forward invoices to accounting@x.com", "OK all [subject.invoices] => forward:accounting@x.com"],
  ["Label emails from Sam as Important", "OK all [from.contains:Sam] => label:Important"],
  ["If the subject has \"invoice\" and it has an attachment move to Billing", "OK all [subject.contains:invoice & attachment] => move:Billing"],
  ["Move receipts to Finance, then stop processing", "OK all [subject.receipts] => move:Finance, stop"],
  ["MOVE RECEIPTS TO FINANCE!!!", "OK all [subject.receipts] => move:FINANCE"],
  ["move receipts to \"Tax Documents\"", "OK all [subject.receipts] => move:Tax Documents"],
  ["move emails from news@x.com to \"Newsletters\", then stop", "OK all [from.contains:news@x.com] => move:Newsletters, stop"],
  ["star emails from ceo@corp.com", "OK all [from.contains:ceo@corp.com] => flag"],
  ["mark mail from alice@x.com as read and flag it", "OK all [from.contains:alice@x.com] => mark:seen, flag"],
  ["redirect mail from bob@x.com to me@y.com", "OK all [from.contains:bob@x.com] => forward:me@y.com"],
  ["bin messages from spam@x.com", "OK all [from.contains:spam@x.com] => delete"],
  ["permanently delete mail from x@y.com", "OK all [from.contains:x@y.com] => delete!"],
  ["delete mail from spam@x.com permanently", "OK all [from.contains:spam@x.com] => delete!"],
  ["discard messages larger than 10 MB", "OK all [size.over.10240] => delete!"],
  ["mark as spam all mail from junk.example", "OK all [from.contains:junk.example] => mark:junk"],
  ["mark emails from x@y.com as not spam", "OK all [from.contains:x@y.com] => mark:not_junk"],
  ["if from x@y.com then flag it also stop", "OK all [from.contains:x@y.com] => flag, stop"],
  ["move mail from a@x.com and from b@y.com to Both", "OK all [from.contains:a@x.com & from.contains:b@y.com] => move:Both"],
  ["move mail from a@x.com or from b@y.com to Either", "OK any [from.contains:a@x.com & from.contains:b@y.com] => move:Either"],
  ["flag mail with subject urgent or from boss@x.com", "OK any [subject.contains:urgent & from.contains:boss@x.com] => flag"],
  ["flag mail with subject urgent and from boss@x.com", "OK all [subject.contains:urgent & from.contains:boss@x.com] => flag"],
  ["Subject: sale, move to Promos", "OK all [subject.contains:sale] => move:Promos"],
  ["when subject contains sale; move to Promos", "OK all [subject.contains:sale] => move:Promos"],
  ["Move all emails with attachments to Docs", "OK all [attachment] => move:Docs"],
  ["Move emails without attachments to Plain", "OK all [!attachment] => move:Plain"],
  ["move emails larger than 2MB to Big", "OK all [size.over.2048] => move:Big"],
  ["move emails smaller than 10 kb to Small", "OK all [size.under.10] => move:Small"],
  ["move messages bigger than 1.5 GB to Huge", "OK all [size.over.1572864] => move:Huge"],
  ["mark newsletters read", "OK all [subject.newsletters] => mark:seen"],
  ["please could you move invoices to Billing thanks", "OK all [subject.invoices] => move:Billing"],
  ["i want to forward emails from mom@x.com to dad@x.com", "OK all [from.contains:mom@x.com] => forward:dad@x.com"],
  ["mvoe recipts to Finance", "OK all [subject.receipts] => move:Finance"],
  ["forwrad invoices to a@b.co", "OK all [subject.invoices] => forward:a@b.co"],
  ["delte newsletters", "OK all [subject.newsletters] => delete"],
  ["flga mail from boss@x.com", "OK all [from.contains:boss@x.com] => flag"],
  ["mark mesages from a@b.co as raed", "OK all [from.contains:a@b.co] => mark:seen"],
  ["labell emails from Sam as Work", "OK all [from.contains:Sam] => label:Work"],
  ["move mail with attachement to Docs", "OK all [attachment] => move:Docs"],
  ["subjet contains sale move to Promos", "OK all [subject.contains:sale] => move:Promos"],
  ["move newsleter to Reading", "OK all [subject.newsletters] => move:Reading"],
  ["if the subject has 'quarterly report' move to Reports", "OK all [subject.contains:quarterly report] => move:Reports"],
  ["if the subject has “quarterly report” move to Reports", "OK all [subject.contains:quarterly report] => move:Reports"],
  ["move to ‘Old Stuff’ everything from old.example", "OK all [from.contains:old.example] => move:Old Stuff"],
  ["move mail to Work/Projects from boss@x.com", "OK all [from.contains:boss@x.com] => move:Work/Projects"],
  ["move mail to Work > Projects from boss@x.com", "OK all [from.contains:boss@x.com] => move:Work/Projects"],
  ["mark mail from \"Sam Jones\" as read", "OK all [from.contains:Sam Jones] => mark:seen"],
  ["from sam@x.com, mark as read, flag, and stop", "OK all [from.contains:sam@x.com] => mark:seen, flag, stop"],
  ["When mail arrives from sam@x.com, mark it read; then flag it. Then stop processing.", "OK all [from.contains:sam@x.com] => mark:seen, flag, stop"],
  ["from a@x.com, b@x.com and c@x.com move to Friends", "OK all [from.contains:a@x.com|b@x.com|c@x.com] => move:Friends"],
  ["not from sam@x.com, flag it", "OK all [!from.contains:sam@x.com] => flag"],
  ["flag mail except from sam@x.com", "OK all [!from.contains:sam@x.com] => flag"],
  ["subject does not contain invoice move to Other", "OK all [!subject.contains:invoice] => move:Other"],
  ["subject doesn’t contain invoice move to Other", "OK all [!subject.contains:invoice] => move:Other"],
  ["subject starts with [JIRA] mark as read", "OK all [subject.starts:[JIRA]] => mark:seen"],
  ["subject ends with urgent flag", "OK all [subject.ends:urgent] => flag"],
  ["subject is exactly weekly mark as read", "OK all [subject.is:weekly] => mark:seen"],
  ["body contains refund flag it", "OK all [body.contains:refund] => flag"],
  ["the message text mentions \"wire\" flag it", "OK all [body.contains:wire] => flag"],
  ["cc includes team@x.com mark as read", "OK all [cc.contains:team@x.com] => mark:seen"],
  ["sent to info@x.com move to Info", "OK all [to.contains:info@x.com] => move:Info"],
  ["addressed to info@x.com and from a@b.co move to Info", "OK all [to.contains:info@x.com & from.contains:a@b.co] => move:Info"],
  ["emails to info@x.com forward to me@x.com", "OK all [to.contains:info@x.com] => forward:me@x.com"],
  ["header X-Spam-Flag contains YES mark as spam", "OK all [header.contains[X-Spam-Flag]:YES] => mark:junk"],
  ["move receipts and invoices to Finance", "OK all [subject.receipts and invoices] => move:Finance"],
  ["move receipts from amazon.com to Finance", "OK all [subject.receipts & from.contains:amazon.com] => move:Finance"],
  ["archive newsletters", "OK all [subject.newsletters] => move:Archive"],
  ["forward mail from sam@x.com to me@y.com and keep a copy", "OK all [from.contains:sam@x.com] => forward:me@y.com, keep"],
  ["mark everything as read", "OK ALL all [] => mark:seen"],
  ["forward everything to me@x.com", "OK ALL all [] => forward:me@x.com"],
  ["give emails from boss@x.com the Work label", "OK all [from.contains:boss@x.com] => label:Work"],
  ["add label Work to emails from boss@x.com", "OK all [from.contains:boss@x.com] => label:Work"],
  ["set a label Work on mail from boss@x.com", "OK all [from.contains:boss@x.com] => label:Work"],
  ["mark as important email from boss@x.com", "OK all [from.contains:boss@x.com] => flag"],
  ["stop processing after that", "NO all [] => stop MISSING:2"],
  ["mark messages from a@b.com as unread", "NO all [from.contains:a@b.com] =>  PROBLEMS:1"],
  ["move receipts", "NO all [subject.receipts] =>  MISSING:1"],
  ["from boss@x.com", "NO all [from.contains:boss@x.com] =>  MISSING:1"],
  ["banana split", "NO all [] =>  MISSING:2"],
  ["", "NO all [] =>  MISSING:1"],
  ["   ", "NO all [] =>  MISSING:1"],
  ["move to", "NO all [] =>  MISSING:2"],
  ["forward to", "NO all [] =>  MISSING:2"],
  ["label as", "NO all [] =>  MISSING:2"],
  ["and stop processing", "NO all [] => stop MISSING:2"],
  ["flag it", "NO all [] => flag MISSING:1"],
  ["delete", "NO all [] => delete MISSING:1"],
  ["move receipts to Finance; move newsletters to Reading", "NO all [subject.receipts & subject.newsletters] => move:Finance, move:Reading PROBLEMS:1"],
  ["move receipts to Finance and mark newsletters as read", "NO all [subject.receipts & subject.newsletters] => move:Finance, mark:seen PROBLEMS:1"],
  ["flag mail from sam@x.com or subject has urgent and has an attachment", "NO all [from.contains:sam@x.com & subject.contains:urgent & attachment] => flag PROBLEMS:1"],
  ["forward invoices to Bob", "NO all [subject.invoices] =>  MISSING:1 PROBLEMS:1"],
  ["stop sending me newsletters", "NO all [subject.newsletters] =>  MISSING:1"],
  ["put it in Receipts", "NO all [] => move:Receipts MISSING:1"],
  ["move to Finance", "NO all [] => move:Finance MISSING:1"],
  ["cc me", "NO all [cc.contains:me] =>  MISSING:1"],
  ["emails from @shop.com go to Shopping", "NO all [from.contains:@shop.com] =>  MISSING:1"],
];

describe('plain-language parser: phrasings', () => {
  for (const [text, expected] of PHRASES) {
    it(`reads ${JSON.stringify(text)}`, () => {
      assert.equal(sig(text), expected);
    });
  }
  it('covers at least sixty phrasings', () => {
    assert.ok(PHRASES.length >= 60);
  });
});

describe('plain-language parser: details', () => {
  it('tokenizes quotes, addresses, sizes and punctuation', () => {
    const kinds = tokenize('If "a b" from <Sam@x.com>, over 5MB; 3 mb @x.org.').map((token) => `${token.k}:${token.s}`);
    assert.deepEqual(kinds, ['w:If', 'q:a b', 'w:from', 'e:Sam@x.com', 'p:,', 'w:over', 'z:5MB', 'p:;', 'n:3', 'w:mb', 'd:@x.org', 'p:.']);
  });

  it('keeps apostrophes inside words and treats single quotes around text as quotes', () => {
    assert.deepEqual(tokenize("don't move 'Old Mail'").map((token) => `${token.k}:${token.s}`), ['w:don\'t', 'w:move', 'q:Old Mail']);
  });

  it('measures edits with swaps counted once', () => {
    assert.equal(editDistance('receipts', 'recipts'), 1);
    assert.equal(editDistance('forward', 'forwrad'), 1);
    assert.equal(editDistance('abc', 'xyz'), 3);
  });

  it('marks people words and names for later lookup, never guessing an address', () => {
    const boss = parseRuleText('flag mail from my boss');
    assert.deepEqual(boss.conditions[0].values, [{ text: 'my boss', kind: 'relation' }]);
    const sam = parseRuleText('label emails from Sam as Important');
    assert.deepEqual(sam.conditions[0].values, [{ text: 'Sam', kind: 'name' }]);
    assert.deepEqual(namesToLookup(sam), ['Sam']);
    assert.deepEqual(namesToLookup(parseRuleText('flag mail from sam@x.com')), []);
  });

  it('keeps the receipts word list explicit and short', () => {
    const [condition] = parseRuleText('move receipts to Finance').conditions;
    assert.deepEqual(condition.values.map((value) => value.text), ['receipt', 'invoice', 'order confirmation', 'payment received']);
    assert.equal(condition.label, 'receipts');
  });

  it('merges neighbouring kinds of mail into one list', () => {
    const [condition] = parseRuleText('move receipts and newsletters to Reading').conditions;
    assert.equal(condition.label, 'receipts and newsletters');
    assert.ok(condition.values.some((value) => value.text === 'digest'));
    assert.equal(new Set(condition.values.map((value) => value.text)).size, condition.values.length);
  });

  it('does not repair typos into the wrong kind of mail', () => {
    assert.equal(sig('move shopping to X').includes('subject.shipping'), false);
  });

  it('reports what it understood and what is missing', () => {
    const result = parseRuleText('move receipts');
    assert.equal(result.ok, false);
    assert.deepEqual(result.understood, ['The subject contains one of the receipts words: receipt, invoice, order confirmation, payment received']);
    assert.ok(result.missing.some((line) => line.startsWith('Which folder')));
  });

  it('lists words it did not use', () => {
    const result = parseRuleText('banana move receipts to Finance');
    assert.equal(result.ok, true);
    assert.deepEqual(result.ignored, ['banana']);
    assert.match(result.notes[0], /banana/);
  });

  it('describes an intent in short phrases', () => {
    const lines = describeIntent(parseRuleText('move invoices from sam@x.com to Billing, mark as read, then stop'));
    assert.deepEqual(lines, ['The subject contains one of the invoices words: invoice', 'From contains "sam@x.com"', 'Move to "Billing"', 'Mark as read', 'Stop checking other filters']);
  });

  it('offers three example phrasings that all parse', () => {
    assert.equal(EXAMPLES.length, 3);
    for (const example of EXAMPLES) assert.equal(parseRuleText(example).ok, true, example);
  });

  it('never reads an ordinary sentence as a destructive rule', () => {
    for (const text of ['please stop sending me newsletters', 'I never want to see spam again', 'tell me when boss@x.com writes', 'delete', 'forward']) {
      assert.equal(parseRuleText(text).ok, false, text);
    }
  });

  it('survives hostile and huge input', () => {
    assert.equal(parseRuleText('<img src=x onerror=alert(1)>').ok, false);
    const long = `move ${'receipts '.repeat(2000)}to Finance`;
    assert.doesNotThrow(() => parseRuleText(long));
    assert.equal(parseRuleText(null).ok, false);
  });
});

const TREE = [
  { path: 'INBOX', name: 'INBOX', type: 'inbox', sievePath: 'INBOX', children: [{ path: 'INBOX/Lists', name: 'Lists', type: 'folder', sievePath: 'INBOX/Lists', children: [] }] },
  { path: 'Drafts', name: 'Drafts', type: 'draft', sievePath: 'Drafts', children: [] },
  { path: 'Finance', name: 'Finance', type: 'folder', sievePath: 'Finance', children: [{ path: 'Finance/Old', name: 'Old', type: 'folder', sievePath: 'Finance/Old', children: [] }] },
  { path: 'Receipts 2023', name: 'Receipts 2023', type: 'folder', sievePath: 'Receipts 2023', children: [] },
  { path: 'Receipts 2024', name: 'Receipts 2024', type: 'folder', sievePath: 'Receipts 2024', children: [] },
  { path: 'Old', name: 'Old', type: 'folder', sievePath: 'Old', children: [] },
  { path: 'Trash', name: 'Trash', type: 'trash', sievePath: 'Trash', children: [] },
  { path: 'Junk', name: 'Junk', type: 'junk', sievePath: 'Junk', children: [] },
];
const FOLDERS = folderList(TREE);
const BASE_CTX = {
  capabilities: ['fileinto', 'imap4flags', 'regex', 'body'],
  features: { forward: true, notification: false },
  folders: FOLDERS,
  labels: [{ id: '$label1', name: 'Important' }, { id: '$label2', name: 'Work' }],
  contacts: new Map(),
};
const CONSTRAINTS = { defaultEmailAddresses: ['me@example.test'], forwardConstraints: 0, forwardConstraintsDomains: [] };
const compile = (text, overrides = {}) => compileIntent(parseRuleText(text), { ...BASE_CTX, ...overrides });

describe('folders', () => {
  it('lists every mailbox with its trail and the value the Sieve action stores', () => {
    assert.deepEqual(FOLDERS.find((folder) => folder.path === 'INBOX/Lists'), { value: 'INBOX/Lists', path: 'INBOX/Lists', name: 'Lists', trail: ['INBOX', 'Lists'], type: 'folder', label: 'INBOX / Lists' });
  });

  it('matches names ignoring case and plural endings', () => {
    assert.equal(resolveFolder('finance', FOLDERS).folder.value, 'Finance');
    assert.equal(resolveFolder('FINANCE', FOLDERS).status, 'exact');
    assert.equal(resolveFolder('lists', FOLDERS).folder.value, 'INBOX/Lists');
    assert.equal(resolveFolder('list', FOLDERS).status, 'close');
  });

  it('finds special folders by their words', () => {
    assert.equal(resolveFolder('trash', FOLDERS).folder.value, 'Trash');
    assert.equal(resolveFolder('bin', FOLDERS).folder.value, 'Trash');
    assert.equal(resolveFolder('spam', FOLDERS).folder.value, 'Junk');
    assert.equal(resolveFolder('drafts', FOLDERS).folder.value, 'Drafts');
  });

  it('uses the top-level folder when a short name appears twice, but asks when it cannot tell', () => {
    assert.equal(resolveFolder('old', FOLDERS).folder.value, 'Old');
    const tied = resolveFolder('Receipts', FOLDERS);
    assert.equal(tied.status, 'ambiguous');
    assert.deepEqual(tied.options.map((folder) => folder.value), ['Receipts 2023', 'Receipts 2024']);
  });

  it('tolerates a small typo and offers the closest folder', () => {
    const near = resolveFolder('Finnance', FOLDERS);
    assert.equal(near.status, 'close');
    assert.equal(near.folder.value, 'Finance');
  });

  it('says missing for a folder that does not exist, and plans how to create it', () => {
    assert.equal(resolveFolder('Taxes', FOLDERS).status, 'missing');
    assert.equal(resolveFolder('', FOLDERS).status, 'missing');
    assert.deepEqual(folderCreationPlan('Taxes', FOLDERS), [{ parentPath: '', name: 'Taxes', path: 'Taxes' }]);
    assert.deepEqual(folderCreationPlan('Finance/Taxes/2024', FOLDERS), [
      { parentPath: 'Finance', name: 'Taxes', path: 'Finance/Taxes' },
      { parentPath: 'Finance/Taxes', name: '2024', path: 'Finance/Taxes/2024' },
    ]);
    assert.deepEqual(folderCreationPlan('finance', FOLDERS), []);
  });

  it('resolves labels case-insensitively', () => {
    assert.equal(resolveLabel('important', BASE_CTX.labels).label.id, '$label1');
    assert.equal(resolveLabel('Wokr', BASE_CTX.labels).status, 'close');
    assert.equal(resolveLabel('Banana', BASE_CTX.labels).status, 'missing');
  });
});

describe('compiling an intent into a filter', () => {
  it('makes the same shape the Settings editor writes', () => {
    const { filter } = compile('if the subject has "invoice" and it has an attachment move to Finance');
    assert.deepEqual(filter, {
      name: 'Subject invoice: move to Finance',
      active: 1,
      match: 'all',
      rules: [
        { field: 'subject', operator: 'contains', value: 'invoice' },
        { field: 'header', custom_header: 'Content-Type', operator: 'contains', value: 'multipart/mixed' },
      ],
      actions: [{ method: 'fileinto', argument: 'Finance' }],
    });
    assert.deepEqual(validateFilter(filter, CONSTRAINTS), { name: '', rules: {}, actions: {}, general: '' });
  });

  it('uses the attachment test of the other filter dialog', () => {
    const { filter } = compile('move mail with attachments to Finance');
    assert.deepEqual(filter.rules, quickBuildFilter({ ...emptyForm(), attachment: true }).rules);
    assert.equal(compile('move mail without attachments to Finance').filter.rules[0].operator, 'contains_not');
  });

  it('turns a one-sentence list of kinds of mail into any-of rules', () => {
    const { filter, sets } = compile('move receipts to Finance');
    assert.equal(filter.match, 'any');
    assert.deepEqual(filter.rules.map((rule) => rule.value), ['receipt', 'invoice', 'order confirmation', 'payment received']);
    assert.equal(sets.length, 1);
    assert.deepEqual(sets[0].rules, filter.rules);
  });

  it('stores a list next to other conditions as one case-insensitive pattern', () => {
    const { filter } = compile('move receipts from amazon.com to Finance');
    assert.equal(filter.match, 'all');
    assert.equal(filter.rules.length, 2);
    assert.equal(filter.rules[0].operator, 'regex');
    assert.deepEqual(decodeAlternation(filter.rules[0].value), ['receipt', 'invoice', 'order confirmation', 'payment received']);
    assert.match('Your RECEIPT', new RegExp(filter.rules[0].value));
    assert.equal(new RegExp(filter.rules[0].value).test('hello'), false);
  });

  it('keeps only the first word and says so when the server has no regex support', () => {
    const { filter, problems } = compile('move receipts from amazon.com to Finance', { capabilities: ['fileinto', 'imap4flags'] });
    assert.deepEqual(filter.rules.map((rule) => rule.value), ['receipt', 'amazon.com']);
    assert.match(problems.at(-1), /only "receipt" is used/);
  });

  it('applies the any/all connector between different kinds of conditions', () => {
    assert.equal(compile('flag mail with subject urgent or from boss@x.com').filter.match, 'any');
    assert.equal(compile('flag mail with subject urgent and from boss@x.com').filter.match, 'all');
  });

  it('builds size, negated and wildcard rules', () => {
    assert.deepEqual(compile('delete messages larger than 2 MB').filter.rules, [{ field: 'size', operator: 'over', value: '2048' }]);
    assert.equal(compile('flag mail not from boss@x.com').filter.rules[0].operator, 'contains_not');
    assert.deepEqual(compile('flag mail with subject starting with [Ops]').filter.rules, [{ field: 'subject', operator: 'matches', value: '[Ops]*' }]);
    assert.equal(compile('flag mail with subject ending with a*b').filter.rules[0].value, '*a\\*b');
  });

  it('does not make a domain an exact address', () => {
    assert.equal(compile('flag mail where the sender is amazon.com').filter.rules[0].operator, 'contains');
    assert.equal(compile('flag mail where the sender is exactly a@b.co').filter.rules[0].operator, 'is');
  });

  it('puts flags before the move so the filed copy is flagged, and stop last', () => {
    const { filter } = compile('from a@b.co move to Finance, flag it, mark as read, then stop');
    assert.deepEqual(filter.actions, [{ method: 'addflag', argument: 'flagged' }, { method: 'addflag', argument: 'seen' }, { method: 'fileinto', argument: 'Finance' }, { method: 'stop' }]);
  });

  it('resolves labels to their SOGo flags', () => {
    assert.deepEqual(compile('label mail from a@b.co as important').filter.actions, [{ method: 'addflag', argument: '$label1' }]);
    const missing = compile('label mail from a@b.co as Banana');
    assert.equal(missing.filter.actions[0].argument, '');
    assert.equal(missing.assists[0].kind, 'missing');
    assert.deepEqual(missing.problems, []);
    assert.match(compile('label mail from a@b.co as Banana', { labels: [] }).problems[0], /no labels yet/);
    assert.equal(missing.assists[0].options.length, 2);
  });

  it('asks which folder when two fit, and does not pick one', () => {
    const { filter, assists } = compile('move mail from a@b.co to Receipts');
    assert.equal(filter.actions[0].argument, '');
    assert.equal(assists[0].kind, 'ambiguous');
    assert.equal(assists[0].target, filter.actions[0]);
    assert.deepEqual(assists[0].options.map((option) => option.value), ['Receipts 2023', 'Receipts 2024']);
  });

  it('notes a guessed folder and offers to create a missing one', () => {
    const close = compile('move mail from a@b.co to Finnance');
    assert.equal(close.filter.actions[0].argument, 'Finance');
    assert.match(close.notes[0], /"Finance" for "Finnance"/);
    const missing = compile('move mail from a@b.co to Taxes');
    assert.equal(missing.filter.actions[0].argument, 'Taxes');
    assert.deepEqual(missing.pendingFolders, [{ value: 'Taxes', label: 'Taxes (new folder)', typed: 'Taxes' }]);
    assert.equal(missing.assists[0].kind, 'missing');
  });

  it('takes a sender name from the contacts only when exactly one person fits', () => {
    const one = compile('label mail from Sam as Work', { contacts: new Map([['sam', [{ name: 'Sam Jones', email: 'sam@x.com' }]]]) });
    assert.equal(one.filter.rules[0].value, 'sam@x.com');
    assert.match(one.notes[0], /sam@x.com/);
    const two = compile('label mail from Sam as Work', { contacts: new Map([['sam', [{ name: 'Sam Jones', email: 'sam@x.com' }, { name: 'Samantha', email: 'samantha@y.com' }]]]) });
    assert.equal(two.filter.rules[0].value, '');
    assert.equal(two.assists[0].options.length, 2);
    const none = compile('label mail from Sam as Work');
    assert.equal(none.filter.rules[0].value, 'Sam');
    assert.equal(none.assists[0].kind, 'unknown');
    assert.equal(Object.keys(addressProblems(none.filter)).length, 1);
    const boss = compile('flag mail from my boss');
    assert.equal(boss.filter.rules[0].value, '');
    assert.equal(boss.assists[0].kind, 'relation');
  });

  it('accepts an address or a domain for the sender', () => {
    assert.deepEqual(addressProblems(compile('flag mail from boss@x.com').filter), {});
    assert.deepEqual(addressProblems(compile('flag mail from x.com').filter), {});
    assert.equal(Object.keys(addressProblems({ rules: [{ field: 'from', operator: 'contains', value: 'boss' }] })).length, 1);
  });

  it('moves "delete" to Trash and makes only "permanently" a discard', () => {
    assert.deepEqual(compile('delete mail from a@b.co').filter.actions, [{ method: 'fileinto', argument: 'Trash' }]);
    assert.deepEqual(compile('permanently delete mail from a@b.co').filter.actions, [{ method: 'discard' }]);
    assert.deepEqual(compile('discard mail from a@b.co').filter.actions, [{ method: 'discard' }]);
    assert.deepEqual(compile('delete mail from a@b.co', { folders: FOLDERS.filter((folder) => folder.type !== 'trash') }).filter.actions, [{ method: 'discard' }]);
  });

  it('keeps forwarded mail in the mailbox unless it is moved or deleted', () => {
    assert.deepEqual(compile('forward invoices to bob@x.com').filter.actions, [{ method: 'redirect', argument: 'bob@x.com' }, { method: 'keep' }]);
    assert.deepEqual(compile('forward invoices to bob@x.com and move to Finance').filter.actions, [{ method: 'fileinto', argument: 'Finance' }, { method: 'redirect', argument: 'bob@x.com' }]);
    assert.equal(compile('forward invoices to bob@x.com').notes.some((note) => /Keep the message/.test(note)), true);
  });

  it('refuses things the server cannot do instead of inventing them', () => {
    assert.match(compile('forward mail from a@b.co to c@d.co', { features: { forward: false } }).problems[0], /Forwarding is not turned on/);
    assert.match(compile('flag mail from a@b.co', { capabilities: ['fileinto'] }).problems[0], /flagging or labelling/);
    assert.match(compile('move mail from a@b.co to Finance', { capabilities: ['imap4flags'] }).problems[0], /moving mail to folders/);
    assert.match(compile('flag mail whose body contains refund', { capabilities: ['fileinto', 'imap4flags'] }).problems[0], /text of a message/);
  });

  it('warns about conflicting actions', () => {
    assert.match(compile('move mail from a@b.co to Finance and delete it').problems[0], /only be moved to one folder/);
    assert.match(compile('permanently delete mail from a@b.co and move to Finance').problems[0], /cannot be combined/);
  });

  it('applies to all mail only when everything is said', () => {
    const { filter } = compile('mark everything as read');
    assert.equal(filter.match, 'allmessages');
    assert.deepEqual(filter.rules, []);
    assert.deepEqual(validateFilter(filter, CONSTRAINTS), { name: '', rules: {}, actions: {}, general: '' });
  });

  it('names the filter from what it does, within the name limit', () => {
    assert.equal(compile('move receipts to Finance').filter.name, 'Receipts: move to Finance');
    assert.equal(compile('delete mail from a@b.co').filter.name, 'From a@b.co: delete');
    assert.ok(compile(`delete mail with subject ${'long '.repeat(50)}`).filter.name.length <= 80);
  });

  it('every parsed example compiles to a valid filter', () => {
    for (const text of ['move mail from a@b.co to Finance', 'mark mail from a@b.co as read', 'flag mail with subject sale', 'forward mail from a@b.co to c@d.co', 'label mail from a@b.co as Work', 'delete mail from a@b.co']) {
      const { filter } = compile(text);
      assert.deepEqual(validateFilter(filter, CONSTRAINTS), { name: '', rules: {}, actions: {}, general: '' }, text);
    }
  });
});

describe('reading a filter back as words', () => {
  it('describes rules', () => {
    assert.equal(describeRule({ field: 'from', operator: 'contains', value: 'a@b.co' }), 'is from "a@b.co"');
    assert.equal(describeRule({ field: 'from', operator: 'contains_not', value: 'a@b.co' }), 'is not from "a@b.co"');
    assert.equal(describeRule({ field: 'to', operator: 'is', value: 'a@b.co' }), 'is sent to exactly "a@b.co"');
    assert.equal(describeRule({ field: 'subject', operator: 'contains', value: 'sale' }), 'has a subject containing "sale"');
    assert.equal(describeRule({ field: 'subject', operator: 'contains_not', value: 'sale' }), 'has a subject that does not contain "sale"');
    assert.equal(describeRule({ field: 'subject', operator: 'matches', value: 'Re*' }), 'has a subject starting with "Re"');
    assert.equal(describeRule({ field: 'subject', operator: 'regex', value: encodeAlternation(['a', 'b']) }), 'has a subject containing any of "a" or "b"');
    assert.equal(describeRule({ field: 'size', operator: 'over', value: '2048' }), 'is larger than 2 MB');
    assert.equal(describeRule({ field: 'header', custom_header: 'Content-Type', operator: 'contains', value: 'multipart/mixed' }), 'has an attachment');
    assert.equal(describeRule({ field: 'header', custom_header: 'X-Spam', operator: 'contains', value: 'yes' }), 'has a "X-Spam" header containing "yes"');
    assert.equal(describeRule({ field: 'from', operator: 'contains', value: '' }), 'is from (not set)');
  });

  it('summarizes the whole filter', () => {
    const { filter } = compile('if the subject has "invoice" and it has an attachment move to Finance');
    assert.equal(summarizeFilter(filter, BASE_CTX), 'When a message has a subject containing "invoice" and has an attachment, move it to Finance.');
    assert.equal(summarizeFilter({ match: 'allmessages', actions: [{ method: 'addflag', argument: 'seen' }] }, BASE_CTX), 'For every incoming message, mark it as read.');
    assert.equal(summarizeFilter({ match: 'any', rules: [{ field: 'from', operator: 'contains', value: 'a.co' }, { field: 'cc', operator: 'contains', value: 'b.co' }], actions: [{ method: 'redirect', argument: 'x@y.co' }, { method: 'stop' }] }, BASE_CTX), 'When a message is from "a.co" or is copied to "b.co", forward it to x@y.co and stop checking other filters.');
    assert.match(summarizeFilter({ match: 'all', rules: [], actions: [] }, BASE_CTX), /Add a condition/);
  });

  it('reads a list of any-of rules as one phrase and keeps the words as typed', () => {
    assert.equal(summarizeFilter(compile('move receipts to Finance').filter, BASE_CTX), 'When a message has a subject containing any of "receipt", "invoice", "order confirmation" or "payment received", move it to Finance.');
    assert.equal(summarizeFilter({ match: 'any', rules: [{ field: 'subject', operator: 'contains', value: 'Weekly Digest' }, { field: 'subject', operator: 'contains', value: 'Sale' }], actions: [{ method: 'keep' }] }, BASE_CTX), 'When a message has a subject containing any of "Weekly Digest" or "Sale", keep it in your inbox.');
    assert.equal(summarizeFilter({ match: 'all', rules: [{ field: 'from', operator: 'contains_not', value: 'a.co' }, { field: 'from', operator: 'contains_not', value: 'b.co' }], actions: [{ method: 'keep' }] }, BASE_CTX), 'When a message is not from any of "a.co" or "b.co", keep it in your inbox.');
  });

  it('says so when an action still lacks its flag or label', () => {
    assert.equal(compile('label mail from a@b.co as Banana').filter.actions.length, 1);
    assert.equal(summarizeFilter(compile('label mail from a@b.co as Banana').filter, BASE_CTX), 'When a message is from "a@b.co", add a flag or label.');
  });

  it('flags effects that need a tick, also after edits', () => {
    assert.deepEqual(riskyEffects(compile('mark mail from a@b.co as read').filter, BASE_CTX), []);
    assert.deepEqual(riskyEffects(compile('delete mail from a@b.co').filter, BASE_CTX), ['move matching messages to Trash']);
    assert.deepEqual(riskyEffects(compile('discard mail from a@b.co').filter, BASE_CTX), ['delete matching messages permanently']);
    assert.deepEqual(riskyEffects(compile('forward mail from a@b.co to c@d.co').filter, BASE_CTX), ['forward matching messages to c@d.co']);
    assert.deepEqual(riskyEffects(compile('delete everything').filter, BASE_CTX), ['move matching messages to Trash', 'apply to every incoming message']);
    assert.deepEqual(riskyEffects({ match: 'all', rules: [], actions: [{ method: 'fileinto', argument: 'Trash' }] }, BASE_CTX), ['move matching messages to Trash']);
  });
});

describe('word lists', () => {
  it('round-trips case-insensitive patterns', () => {
    const words = ['order confirmation', 'a.b', 'Re: x'];
    const pattern = encodeAlternation(words);
    assert.deepEqual(decodeAlternation(pattern), ['order confirmation', 'a.b', 're: x']);
    assert.ok(new RegExp(pattern).test('ORDER CONFIRMATION #4'));
    assert.equal(new RegExp(pattern).test('axb'), false);
    assert.deepEqual(decodeAlternation(encodeAlternation(['paid'], true)), ['paid']);
    assert.equal(decodeAlternation('(a|b)+'), null);
  });

  it('parses a comma separated box, dropping blanks and repeats', () => {
    assert.deepEqual(parseWordList(' receipt, Invoice ,, receipt; order\nrefund '), ['receipt', 'Invoice', 'order', 'refund']);
    assert.deepEqual(parseWordList(''), []);
  });

  it('rewrites the rules of a list when its words change', () => {
    const alone = compile('move receipts to Finance');
    const set = alone.sets[0];
    assert.deepEqual(rulesForWords(set, ['bill', 'receipt'], alone.filter, BASE_CTX.capabilities).rules.map((rule) => rule.value), ['bill', 'receipt']);
    assert.match(rulesForWords(set, [], alone.filter, BASE_CTX.capabilities).note, /at least one word/);
    const combined = compile('move receipts from amazon.com to Finance');
    const pattern = rulesForWords(combined.sets[0], ['bill', 'Receipt'], combined.filter, BASE_CTX.capabilities).rules;
    assert.equal(pattern.length, 1);
    assert.deepEqual(decodeAlternation(pattern[0].value), ['bill', 'receipt']);
    const noRegex = rulesForWords(combined.sets[0], ['bill', 'receipt'], combined.filter, ['fileinto']);
    assert.deepEqual(noRegex.rules.map((rule) => rule.value), ['bill']);
    assert.match(noRegex.note, /only "bill" is used/);
  });
});

describe('dry run', () => {
  const addresses = (...emails) => emails.map((email) => ({ name: '', email }));
  const messages = [
    { subject: 'Your Receipt from Acme', from: addresses('billing@acme.com'), to: addresses('me@example.test'), hasAttachment: true },
    { subject: 'Lunch?', from: addresses('sam@x.com'), to: addresses('me@example.test'), hasAttachment: false },
    { subject: 'Invoice 42', from: addresses('ar@acme.com', 'ops@acme.com'), to: addresses('me@example.test', 'team@example.test'), hasAttachment: true },
    { subject: 'Weekly digest', from: addresses('news@x.com'), to: addresses('me@example.test'), hasAttachment: false },
  ];

  it('counts matches from sender, recipient, subject and attachment flag', () => {
    assert.deepEqual(dryRun(compile('move receipts to Finance').filter, messages), { matched: 2, total: 4 });
    assert.deepEqual(dryRun(compile('move mail from acme.com to Finance').filter, messages), { matched: 2, total: 4 });
    assert.deepEqual(dryRun(compile('move mail with attachments to Finance').filter, messages), { matched: 2, total: 4 });
    assert.deepEqual(dryRun(compile('move mail without attachments to Finance').filter, messages), { matched: 2, total: 4 });
    assert.deepEqual(dryRun(compile('move mail sent to team@example.test to Finance').filter, messages), { matched: 1, total: 4 });
    assert.deepEqual(dryRun(compile('flag mail not from acme.com').filter, messages), { matched: 2, total: 4 });
    assert.deepEqual(dryRun(compile('flag mail from sam@x.com or subject has digest').filter, messages), { matched: 2, total: 4 });
    assert.deepEqual(dryRun(compile('flag mail with subject starting with Lunch').filter, messages), { matched: 1, total: 4 });
    assert.deepEqual(dryRun(compile('move mail with subject lunch from sam@x.com and with an attachment to Finance').filter, messages), { matched: 0, total: 4 });
  });

  it('counts the regex form of a list the same way', () => {
    assert.deepEqual(dryRun(compile('move receipts from acme.com to Finance').filter, messages), { matched: 2, total: 4 });
  });

  it('counts everything for all-messages rules', () => {
    assert.deepEqual(dryRun(compile('mark everything as read').filter, messages), { matched: 4, total: 4 });
  });

  it('says it cannot count when a rule needs more than the list shows', () => {
    assert.equal(dryRun(compile('flag mail cc team@example.test').filter, messages), null);
    assert.equal(dryRun(compile('flag mail larger than 1 MB').filter, messages), null);
    assert.equal(dryRun(compile('flag mail whose body mentions refund').filter, messages), null);
    assert.equal(dryRun(compile('flag mail from a@b.co').filter, []), null);
    assert.equal(dryRun({ match: 'all', rules: [], actions: [] }, messages), null);
  });

  it('does not count a rule whose value is still empty', () => {
    assert.equal(dryRun(compile('flag mail from my boss').filter, messages), null);
  });

  it('skips an invalid regex instead of throwing', () => {
    assert.equal(dryRun({ match: 'all', rules: [{ field: 'subject', operator: 'regex', value: '(' }], actions: [] }, messages), null);
  });
});

describe('entry point', () => {
  it('has a hash segment the sidebar menu can link to', () => {
    assert.equal(WRITE_RULE_SEGMENT, 'write');
  });
});
