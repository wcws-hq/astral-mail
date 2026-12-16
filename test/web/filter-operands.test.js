/**
 * What this app sends to SOGo for filters and labels when the input is hostile. SOGo builds the Sieve script from the saved
 * filter list and escapes only quotes and backslashes in its strings, and it puts a label key into IMAP commands as it is,
 * so three things have to hold on our side: whatever a message or a sentence says lands only in a rule's value, a header
 * name or an action's argument (never in a field, an operator or an action name, which come from fixed lists); those texts
 * carry no control characters or line breaks; and a label key is one IMAP keyword that is not one of the server's own flags.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { labelStyle } from '../../web/js/core/label-colors.js';
import { labelChips } from '../../web/js/views/mail/label-chips.js';
import { ruleEntries } from '../../web/js/views/mail/label-model.js';
import { parseLabels } from '../../web/js/views/mail/messages.js';
import { buildFilter, cleanSubject, emptyForm, formProblem, seedForm, summarize } from '../../web/js/views/mail/quick-filter.js';
import { applyFilters, FLAG_CHOICES, fieldChoices, methodChoices, operatorChoices, singleLine, validateFilter } from '../../web/js/views/settings/model/filters.js';
import { addLabelTo, applyLabels, buildLabelsModel, labelKeyFor, validateLabels } from '../../web/js/views/settings/model/labels.js';
import { compileIntent, resolveFolder, resolveLabel } from '../../web/js/views/settings/model/nl-rules.js';
import { boundedDistance, editDistance, MAX_RULE_TEXT, parseRuleText } from '../../web/js/views/settings/model/nl-rules-parser.js';
import { buildSavePayload } from '../../web/js/views/settings/model/save.js';

/** Everything SOGo's Sieve writer knows; a value outside these lists in a filter we build would be a way to say something else. */
const FIELDS = new Set(['subject', 'from', 'to', 'cc', 'to_or_cc', 'size', 'header', 'body']);
const OPERATORS = new Set(['is', 'is_not', 'contains', 'contains_not', 'matches', 'matches_not', 'regex', 'regex_not', 'under', 'over']);
const METHODS = new Set(['fileinto', 'addflag', 'stop', 'keep', 'discard', 'redirect', 'notify', 'reject']);
const MATCHES = new Set(['all', 'any', 'allmessages']);
const CONTROL = /[\p{Cc}\u2028\u2029]/u;

const HOSTILE = [
  '"; fileinto "INBOX.x"; #',
  'a"b\\"c\\\\"d',
  'line1\r\nline2',
  'x\r\n.\r\nfileinto "Trash";',
  'nul\0inside',
  '${hex:0a}fileinto "x";',
  '{5+}\r\nabcde',
  ':contains "x"] { discard; } #',
  'sep\u2028line\u2029para\u0085nel',
  'rtl\u202eevil\u202c',
  'tab\there\x07bell\x1b[31m',
  'A'.repeat(10 * 1024),
  '__proto__',
  'text:\r\nmulti\r\n.\r\n',
];
const constraints = { defaultEmailAddresses: ['me@example.test'], forwardConstraints: 0, forwardConstraintsDomains: [] };
const capabilities = ['fileinto', 'imap4flags', 'body', 'regex', 'reject'];
const features = { forward: true, notification: true };

/** Asserts a filter says only what the fixed lists allow, and returns its texts (name, values, header names, arguments). */
function operandsOf(filter, context) {
  assert.deepEqual(Object.keys(filter).sort(), ['actions', 'active', 'match', 'name', 'rules'], context);
  assert.ok(MATCHES.has(filter.match), `${context}: match ${filter.match}`);
  assert.ok(filter.active === 1 || filter.active === 0, context);
  const texts = [filter.name];
  for (const rule of filter.rules) {
    assert.ok(FIELDS.has(rule.field), `${context}: field ${rule.field}`);
    assert.ok(OPERATORS.has(rule.operator), `${context}: operator ${rule.operator}`);
    for (const key of Object.keys(rule)) assert.ok(['field', 'operator', 'value', 'custom_header'].includes(key), `${context}: rule key ${key}`);
    texts.push(rule.value, rule.custom_header ?? '');
  }
  for (const action of filter.actions) {
    assert.ok(METHODS.has(action.method), `${context}: method ${action.method}`);
    for (const key of Object.keys(action)) assert.ok(['method', 'argument'].includes(key), `${context}: action key ${key}`);
    texts.push(action.argument ?? '');
  }
  for (const text of texts) assert.equal(typeof text, 'string', context);
  return texts;
}

/** Processor time `run` took, in milliseconds: a busy machine does not change it much. */
function cpuMs(run) {
  const start = process.cpuUsage();
  run();
  const spent = process.cpuUsage(start);
  return (spent.user + spent.system) / 1000;
}

describe('the lists a filter is built from', () => {
  it('are the ones SOGo knows', () => {
    assert.deepEqual(new Set(fieldChoices(capabilities).map((choice) => choice.value)), FIELDS);
    for (const field of FIELDS) for (const choice of operatorChoices(field, capabilities)) assert.ok(OPERATORS.has(choice.value), choice.value);
    assert.deepEqual(new Set(methodChoices(capabilities, features).map((choice) => choice.value)), METHODS);
    assert.deepEqual(FLAG_CHOICES.map((choice) => choice.value), ['seen', 'deleted', 'answered', 'flagged', 'junk', 'not_junk']);
  });
});

describe('create filter from this message', () => {
  it('puts hostile text only into values and arguments, on one line and without control characters', () => {
    for (const value of HOSTILE) {
      for (const slot of ['from', 'to', 'subject', 'name', 'label', 'move', 'forward']) {
        const seeded = seedForm({ from: slot === 'from' ? value : 'a@b.co', subject: slot === 'subject' ? value : 'hello' });
        const filter = buildFilter({ ...emptyForm(), ...seeded, [slot]: value, markRead: true });
        const context = `${slot} <- ${JSON.stringify(value).slice(0, 40)}`;
        for (const text of operandsOf(filter, context)) assert.ok(!CONTROL.test(text), `${context}: ${JSON.stringify(text).slice(0, 80)}`);
        assert.deepEqual([...new Set(filter.rules.map((rule) => rule.operator))], ['contains'], context);
      }
    }
  });

  it('takes the sender and the subject of a message as data, whatever they hold', () => {
    const form = seedForm({ from: 'evil@x.test\r\n', subject: 'Re: FWD: pay\r\n.\r\nnow\0"; discard; #' });
    assert.equal(form.from, 'evil@x.test');
    assert.equal(form.subject, 'pay . now "; discard; #');
    assert.deepEqual(buildFilter({ ...form, star: true }), {
      name: 'From evil@x.test',
      match: 'all',
      active: 1,
      rules: [{ field: 'from', operator: 'contains', value: 'evil@x.test' }, { field: 'subject', operator: 'contains', value: 'pay . now "; discard; #' }],
      actions: [{ method: 'addflag', argument: 'flagged' }],
    });
    assert.ok(!CONTROL.test(summarize({ ...form, star: true })));
    for (const entry of ruleEntries({ sender: 'a@b.co', subject: 'Re: one\r\ntwo\u2028three', labelName: 'Work' })) assert.ok(!/[\r\n\u2028]/.test(entry.text), entry.text);
  });

  it('strips reply prefixes in one pass, however many there are', () => {
    assert.equal(cleanSubject(' RE : Fwd:re:  AW: Invoice 42 '), 'Invoice 42');
    assert.equal(cleanSubject('re re re'), 're re re');
    const long = `${'Re: '.repeat(40_000)}x`;
    let out;
    const spent = cpuMs(() => {
      for (let round = 0; round < 20; round += 1) out = cleanSubject(long);
    });
    assert.equal(out, 'x');
    assert.ok(spent < 1500, `${spent} ms`);
  });

  it('refuses a label whose key is not one IMAP keyword', () => {
    for (const label of ['x \\Deleted', 'a b', 'x" y', 'a)b', 'a]b', 'a\\b', 'a%b', 'a*b', 'a{b', 'x\u00a0y']) {
      const form = { ...seedForm({ from: 'a@b.co', subject: '' }, { label }) };
      assert.match(formProblem(form, constraints), /cannot be used in a filter/, label);
    }
    for (const label of ['work', '$label1', 'not_junk', '&AOk-t&AOk-', '__proto__']) assert.equal(formProblem(seedForm({ from: 'a@b.co' }, { label }), constraints), '', label);
  });
});

describe('filters as they are saved', () => {
  it('lose control characters and line breaks in names, values, header names and arguments', () => {
    const defaults = {};
    applyFilters(defaults, {
      filters: [{
        name: 'a\r\nb\0c',
        match: 'all',
        active: '1',
        rules: [{ field: 'subject', operator: 'contains', value: 'x\r\n.\r\ny\u2028z' }, { field: 'header', custom_header: 'X-A\r\nX-B', operator: 'is', value: 'tab\there' }, { field: 'size', operator: 'over', value: 5 }],
        actions: [{ method: 'fileinto', argument: 'INBOX/a\nb' }, { method: 'addflag', argument: 'work\r\n' }, { method: 'redirect', argument: 'a@b.co\r\nBcc: c@d.co' }, { method: 'reject', argument: 'No thanks.\r\n\tSecond line\0\x1b[31m' }, { method: 'stop' }],
      }],
    });
    assert.deepEqual(defaults.SOGoSieveFilters, [{
      name: 'a b c',
      match: 'all',
      active: 1,
      rules: [{ field: 'subject', operator: 'contains', value: 'x . y z' }, { field: 'header', custom_header: 'X-A X-B', operator: 'is', value: 'tab here' }, { field: 'size', operator: 'over', value: 5 }],
      actions: [{ method: 'fileinto', argument: 'INBOX/a b' }, { method: 'addflag', argument: 'work ' }, { method: 'redirect', argument: 'a@b.co Bcc: c@d.co' }, { method: 'reject', argument: 'No thanks.\r\n\tSecond line[31m' }, { method: 'stop' }],
    }]);
  });

  it('are otherwise sent back exactly as they are, odd shapes included', () => {
    const filters = [
      { name: 'Keep  spaces ', match: 'any', active: 0, rules: [{ field: 'from', operator: 'regex', value: ' ^[aA]\\.b$ ' }], actions: [{ method: 'keep' }], extra: { kept: true } },
      { name: 'All', match: 'allmessages', active: 1, actions: [{ method: 'vacation', argument: ['a', 'b'] }, null, 'text'] },
      JSON.parse('{"name":"p","active":1,"match":"all","rules":[{"__proto__":{"x":1},"field":"subject","operator":"contains","value":"v"}],"actions":[]}'),
    ];
    const defaults = {};
    applyFilters(defaults, { filters });
    assert.deepEqual(defaults.SOGoSieveFilters, filters);
    assert.ok(Object.hasOwn(defaults.SOGoSieveFilters[2].rules[0], '__proto__'));
    assert.equal({}.x, undefined);
  });

  it('refuse a flag action that names more than one keyword, and a forward address with a line break', () => {
    const filter = (action) => ({ name: 'n', match: 'allmessages', actions: [action] });
    for (const argument of ['x \\Deleted', 'a b', 'x" y', 'a]b', 'a(b', '\\Seen', 'a\tb']) assert.match(validateFilter(filter({ method: 'addflag', argument }), constraints).actions[0], /cannot be used in a filter/, argument);
    for (const argument of ['seen', 'not_junk', '$label1', 'work', '&AOk-']) assert.deepEqual(validateFilter(filter({ method: 'addflag', argument }), constraints).actions, {}, argument);
    assert.match(validateFilter(filter({ method: 'redirect', argument: 'a@b.co\r\nBcc: c@d.co' }), constraints).actions[0], /valid email/);
  });

  it('singleLine leaves ordinary text alone', () => {
    assert.equal(singleLine('  Zoë "quoted" \\ {x} ${y} 東京 \u202eabc '), '  Zoë "quoted" \\ {x} ${y} 東京 \u202eabc ');
    assert.equal(singleLine('a\r\n\r\nb\x00\x1f\x7f\u0085c\u2028\u2029d'), 'a b c d');
    assert.equal(singleLine(undefined), '');
  });
});

describe('label keys', () => {
  const reserved = new Set(['seen', 'answered', 'flagged', 'deleted', 'draft', 'recent', 'junk', 'nonjunk', 'notjunk', 'forwarded', 'mdnsent']);

  it('made from a name are lowercase letters, digits and hyphens, and never a server flag', () => {
    const names = [...HOSTILE, 'Seen', 'DELETED', 'Junk', 'NonJunk', 'not junk', '$Forwarded', '$MDNSent', '\\Seen', '$label1', 'Flagged!', 'Draft', 'recent', 'MDN Sent', '日本語', 'Zoë Müller', '   ', '---', '_', 'a_b', 'İ', '\u212a', 'constructor', 'toString', 'x'.repeat(100), 'word '.repeat(30)];
    let seed = 7;
    const random = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed;
    };
    for (let round = 0; round < 5000; round += 1) {
      let name = '';
      for (let index = 0; index < 1 + (random() % 12); index += 1) name += String.fromCodePoint([random() % 0x80, random() % 0x250, random() % 0x3000, 0x1f600 + (random() % 50), random() % 0x20][random() % 5]);
      names.push(name);
    }
    const taken = [];
    for (const name of names) {
      const key = labelKeyFor(name, taken);
      assert.match(key, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, JSON.stringify(name));
      assert.ok(!reserved.has(key) && key.length <= 46 && !taken.includes(key), `${JSON.stringify(name)} -> ${key}`);
      if (taken.length < 200) taken.push(key);
    }
  });

  it('typed in Settings cannot be a server flag, or hold what an IMAP keyword cannot', () => {
    const keyError = (key, stored) => validateLabels({ labels: [{ key, name: 'n', color: '#fff' }] }, stored)['labels.0.key'] ?? '';
    for (const key of ['seen', 'Deleted', 'FLAGGED', 'answered', 'draft', 'recent', 'junk', 'NonJunk', 'notjunk', 'not_junk', '$Forwarded', '$MDNSent', '$Junk', '$NotJunk']) assert.match(keyError(key), /server/, key);
    for (const key of ['\\Seen', 'a b', 'a\tb', 'a\rb', 'a\nb', 'a\0b', 'a\x7fb', 'a\x01b', 'a\u0085b', 'a]b', 'a(b', 'a)b', 'a{b', 'a%b', 'a*b', 'a"b', 'a\\b', 'x" y', '_$x', '']) assert.equal(keyError(key), 'Invalid label key.', JSON.stringify(key));
    for (const key of ['work', '$label1', '$label5', 'to_do', 'a.b', 'é', '日本', 'label1', 'forwarded-mail', 'junk-label']) assert.equal(keyError(key), '', key);
  });

  it('that the server already has are not refused for being a flag name, so labels made elsewhere can be saved', () => {
    const model = { labels: [{ key: 'junk', name: 'Junk', color: '#fff' }, { key: '$Forwarded', name: 'Forwarded', color: '#fff' }, { key: 'deleted', name: 'New', color: '#fff' }] };
    assert.deepEqual(validateLabels(model, ['JUNK', '$forwarded']), { 'labels.2.key': 'This key is one of the mail server\'s own flags. Use another one.' });
  });
});

describe('labels that come back hostile from the server', () => {
  const raw = '{"SOGoMailLabelsColors":{"__proto__":["Proto","#f00"],"constructor":["Ctor","#0f0"],"x\\" y":["Quote","red;background:url(//evil.example/x)"],"x \\\\Deleted":["<img src=x onerror=window.__xss=1>","#12345"],"toString":"not-an-array","$label1":["Important","#f00\\";}</style><script>1</script>"],"a]b":[{"x":1},7]}}';

  it('never reach a prototype, and are saved back as plain data', () => {
    const before = Object.getOwnPropertyNames(Object.prototype).join();
    const defaults = JSON.parse(raw);
    assert.deepEqual(buildLabelsModel(defaults).labels.map((label) => label.key), ['__proto__', 'constructor', 'x" y', 'x \\Deleted', 'toString', '$label1', 'a]b']);
    const payload = buildSavePayload({ defaults, settings: {} }, (copy) => {
      addLabelTo(copy, { name: '__proto__', color: 'javascript:1' });
    });
    const saved = payload.defaults.SOGoMailLabelsColors;
    assert.ok(Object.hasOwn(saved, '__proto__'));
    assert.deepEqual(saved['__proto__'], ['Proto', '#f00']);
    assert.deepEqual(saved.proto, ['__proto__', 'javascript:1']);
    assert.equal(Object.getPrototypeOf(saved), Object.prototype);
    const copy = JSON.parse(raw);
    applyLabels(copy, buildLabelsModel(copy));
    assert.equal(Object.getOwnPropertyNames(Object.prototype).join(), before);
    assert.equal({}.Proto, undefined);
    // The Settings page shows what is wrong with the two keys that are not keywords; nothing is saved from it until they are fixed.
    const errors = validateLabels(buildLabelsModel(defaults), Object.keys(defaults.SOGoMailLabelsColors));
    assert.equal(errors['labels.2.key'], 'Invalid label key.');
    assert.equal(errors['labels.3.key'], 'Invalid label key.');
    assert.equal(errors['labels.6.key'], 'Invalid label key.');
  });

  it('draw as text, with a color that is only ever one of ours', () => {
    const labels = parseLabels(JSON.parse(raw).SOGoMailLabelsColors);
    const markup = String(labelChips(labels, labels.length));
    assert.ok(!/<img|<script|<\/style/i.test(markup));
    const rest = markup.replace(/<span((?:\s+[a-z-]+(?:="[^"]*")?)*)>|<\/span>/g, '');
    assert.ok(!rest.includes('<'), rest.slice(0, 200));
    const styles = [...markup.matchAll(/style="([^"]*)"/g)].map((match) => match[1]);
    assert.ok(styles.length >= labels.length);
    for (const style of styles) assert.match(style, /^(?:--lbl(?:-(?:bg|fg|dot)-[dl])?:(?:#[0-9a-f]{6}|rgba\(\d+, \d+, \d+, 0\.\d+\));?){7}$/);
    for (const color of ['red;background:url(//evil.example/x)', '#f00";}</style>', 'javascript:1', '#12345', {}, null]) assert.equal(labelStyle(color), labelStyle('#7d8794'));
  });
});

describe('rules written in plain words', () => {
  const ctx = {
    capabilities,
    features,
    folders: [{ value: 'INBOX/Finance', path: 'folderINBOX/folderFinance', name: 'Finance', trail: ['Inbox', 'Finance'], type: 'folder', label: 'Inbox / Finance' }, { value: 'Trash', path: 'folderTrash', name: 'Trash', trail: ['Trash'], type: 'trash', label: 'Trash' }],
    labels: [{ id: 'work', name: 'Work' }],
    contacts: new Map(),
  };

  it('put hostile words only into values, header names and arguments, and save without control characters', () => {
    const sentences = [
      ...HOSTILE.map((value) => `move mail from ${value} to Finance`),
      ...HOSTILE.map((value) => `if the subject contains "${value.replaceAll('"', '')}" label it Work`),
      ...HOSTILE.map((value) => `move mail with subject '${value}' to ${value}`),
      ...HOSTILE.map((value) => `if header ${value} contains ${value} then forward to ${value}@x.test and mark as ${value}`),
      ...HOSTILE.map((value) => `label mail from sam@x.com as ${value}`),
      'move mail from a@b.co to "INBOX"; fileinto "x"',
      'mark everything as deleted',
      'forward everything to "evil@x.test\r\nBcc: z@x.test"',
      'move invoices to Finance/"; discard;',
      'when subject starts with * and ends with ? and contains \\ move to Trash',
    ].map((sentence) => sentence.slice(0, MAX_RULE_TEXT));
    const flags = new Set();
    for (const sentence of sentences) {
      const { filter } = compileIntent(parseRuleText(sentence), ctx);
      const context = JSON.stringify(sentence).slice(0, 60);
      operandsOf(filter, context);
      for (const action of filter.actions) if (action.method === 'addflag') flags.add(action.argument);
      const defaults = {};
      applyFilters(defaults, { filters: [filter] });
      for (const text of operandsOf(defaults.SOGoSieveFilters[0], context)) assert.ok(!CONTROL.test(text), `${context}: ${JSON.stringify(text).slice(0, 80)}`);
    }
    // A flag action only ever names one of the fixed flags or the key of a label the account has ('' is a label still to be chosen).
    for (const flag of flags) assert.ok(['', 'work', 'seen', 'flagged', 'junk', 'not_junk', 'answered', 'deleted'].includes(flag), flag);
  });

  it('do not read a text longer than the box takes', () => {
    const spent = cpuMs(() => {
      for (const unit of ['a ', "'x ", 'x', 'from a@b.co move to x ', 'attachmentz ']) {
        const parsed = parseRuleText(unit.repeat(Math.ceil(5120 / unit.length)));
        assert.equal(parsed.ok, false);
        assert.deepEqual([parsed.conditions, parsed.actions, parsed.missing], [[], [], []]);
        assert.match(parsed.problems[0], /shorter/);
      }
    });
    assert.ok(spent < 200, `${spent} ms`);
    assert.equal(parseRuleText('a'.repeat(MAX_RULE_TEXT)).problems.some((problem) => /shorter/.test(problem)), false);
  });

  it('compare a word only with words of about its length', () => {
    assert.equal(boundedDistance('a'.repeat(5000), 'attachment', 2), 3);
    assert.equal(boundedDistance('atachment', 'attachment', 2), editDistance('atachment', 'attachment'));
    assert.equal(boundedDistance('subject', 'subjetc', 1), 1);
    assert.equal(boundedDistance('abc', 'abcdef', 3), 3);
  });

  it('stay quick on the longest sentence, with many folders and labels', () => {
    const folders = Array.from({ length: 2000 }, (_unused, index) => ({ value: `F${index}`, path: `folderF${index}`, name: `Folder number ${index} ${'x'.repeat(40)}`, trail: [`Folder number ${index} ${'x'.repeat(40)}`], type: 'folder', label: `Folder ${index}` }));
    const labels = Array.from({ length: 200 }, (_unused, index) => ({ id: `l${index}`, name: `Label number ${index} ${'y'.repeat(40)}` }));
    const big = { ...ctx, folders, labels };
    const fill = (unit) => unit.repeat(Math.ceil(MAX_RULE_TEXT / unit.length)).slice(0, MAX_RULE_TEXT);
    const sentences = [`move mail from a@b.co to ${'f'.repeat(MAX_RULE_TEXT)}`.slice(0, MAX_RULE_TEXT), `move mail from a@b.co to ${fill('qwertyuiop ')}`.slice(0, MAX_RULE_TEXT), `label mail from a@b.co as ${'l'.repeat(MAX_RULE_TEXT)}`.slice(0, MAX_RULE_TEXT), 'x'.repeat(MAX_RULE_TEXT), fill('attachmentz subjectt forwrad '), fill("'x "), fill('a.b.c.d.'), fill('subject a delete '), fill('"a" and "b" or ')];
    const spent = cpuMs(() => {
      for (const sentence of sentences) compileIntent(parseRuleText(sentence), big);
      assert.equal(resolveFolder('f'.repeat(480), folders).status, 'missing');
      assert.equal(resolveLabel('l'.repeat(480), labels).status, 'missing');
    });
    assert.ok(spent < 1000, `${spent} ms`);
    // The tolerance for near misses is unchanged.
    assert.equal(resolveFolder('Folder numbr 7 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx', folders).folder.value, 'F7');
    assert.equal(resolveLabel('Workk', ctx.labels).label.id, 'work');
  });
});
