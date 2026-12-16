/**
 * Plain-language rules, step two: an intent from nl-rules-parser.js becomes an entry of SOGoSieveFilters, in exactly
 * the shape the Settings filter editor writes ({name, active, match, rules, actions}, settings/model/filters.js).
 * Everything the intent only names (a folder, a label, a person) is looked up here against what the account really
 * has. All functions are pure; the context carries the facts (folders, labels, contacts, server capabilities).
 *
 * Context: {capabilities: string[], features: {forward, notification}, folders: FolderEntry[],
 *           labels: {id, name}[], contacts: Map<lowercase name, {name, email}[]>}
 */
import { buildRules as attachmentRules } from '../../mail/quick-filter.js';
import { boundedDistance } from './nl-rules-parser.js';
import { EXAMPLES } from './nl-rules-lexicon.js';

export { EXAMPLES };

/** Hash segment after #/settings/filters that puts the cursor in the plain-language box (the sidebar menu links to it). */
export const WRITE_RULE_SEGMENT = 'write';

const ADDRESS_FIELDS = new Set(['from', 'to', 'cc']);
const MAX_NAME = 80;
const SEEN = 'seen';
const TYPE_WORDS = new Map([
  ['trash', 'trash'], ['bin', 'trash'], ['deleted', 'trash'], ['deleted items', 'trash'], ['recycle bin', 'trash'], ['rubbish', 'trash'],
  ['spam', 'junk'], ['junk', 'junk'], ['junk mail', 'junk'], ['junk email', 'junk'], ['sent', 'sent'], ['sent items', 'sent'], ['sent mail', 'sent'],
  ['drafts', 'draft'], ['draft', 'draft'], ['inbox', 'inbox'],
]);
const FLAG_LABELS = { seen: 'read', flagged: 'flagged', junk: 'spam', not_junk: 'not spam', answered: 'answered', deleted: 'deleted' };
const SIEVE_ESCAPE = /[\\*?]/g;
const REGEX_SPECIAL = /[.^$*+?()[\]{}|\\]/g;

/**
 * @typedef {{value: string, path: string, name: string, trail: string[], type: string, label: string}} FolderEntry
 * value is what the Sieve action stores (sievePath), path the IMAP path, trail the names from the root down.
 */

/**
 * Flat list of every mailbox in a viewAll tree (GET Mail/0/viewAll; same value the Settings filter editor offers).
 * @returns {FolderEntry[]}
 */
export function folderList(tree, parents = []) {
  const out = [];
  for (const mailbox of tree ?? []) {
    const value = mailbox.sievePath ?? mailbox.path;
    const trail = [...parents, String(mailbox.name ?? value)];
    if (typeof value === 'string' && value !== '') {
      out.push({ value, path: String(mailbox.path ?? value), name: trail.at(-1), trail, type: mailbox.type || 'folder', label: trail.join(' / ') });
    }
    out.push(...folderList(mailbox.children, trail));
  }
  return out;
}

const fold = (text) => String(text ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9/]+/g, ' ').replace(/\s*\/\s*/g, '/').trim();
const stem = (text) => fold(text).split(' ').map((word) => (word.length > 3 ? word.replace(/(?:ies|es|s)$/, (end) => (end === 'ies' ? 'y' : '')) : word)).join(' ');

/**
 * Finds the folder a person meant. Case, punctuation and plural endings do not matter; near misses are offered, never
 * picked silently when two folders fit.
 * @returns {{status: 'exact'|'close'|'ambiguous'|'missing', folder?: FolderEntry, options: FolderEntry[]}}
 */
export function resolveFolder(text, folders) {
  const key = fold(text);
  if (key === '') return { status: 'missing', options: [] };
  const single = (list, status) => (list.length === 1 ? { status, folder: list[0], options: list } : { status: 'ambiguous', options: list });
  const trailKey = (folder) => fold(folder.trail.join('/'));
  const exact = folders.filter((folder) => trailKey(folder) === key || fold(folder.path) === key || fold(folder.name) === key);
  const typed = TYPE_WORDS.has(key) ? folders.filter((folder) => folder.type === TYPE_WORDS.get(key)) : [];
  const direct = exact.length > 0 ? exact : typed;
  if (direct.length > 0) {
    const top = direct.filter((folder) => folder.trail.length === 1);
    return single(direct.length > 1 && top.length === 1 ? top : direct, 'exact');
  }
  const stemKey = stem(text);
  const stemmed = folders.filter((folder) => stem(folder.trail.join('/')) === stemKey || stem(folder.name) === stemKey);
  if (stemmed.length > 0) return single(stemmed, 'close');
  const limit = key.length >= 8 ? 2 : key.length >= 4 ? 1 : 0;
  const near = folders.map((folder) => [folder, Math.min(boundedDistance(key, fold(folder.name), limit), boundedDistance(key, trailKey(folder), limit))]).filter(([, distance]) => distance <= limit);
  const prefix = key.length >= 3 ? folders.filter((folder) => fold(folder.name).startsWith(`${key} `) || fold(folder.name).startsWith(key)) : [];
  const pool = near.length > 0 ? near.filter(([, distance]) => distance === Math.min(...near.map(([, d]) => d))).map(([folder]) => folder) : prefix;
  if (pool.length > 0) return single(pool, 'close');
  return { status: 'missing', options: [] };
}

/**
 * Steps that create a missing folder (and any missing parents) so `typed` exists afterwards.
 * @returns {{parentPath: string, name: string, path: string}[]}
 */
export function folderCreationPlan(typed, folders) {
  const parts = String(typed).split('/').map((part) => part.trim()).filter(Boolean);
  const plan = [];
  let parentPath = '';
  for (let depth = 0; depth < parts.length; depth += 1) {
    const trail = fold(parts.slice(0, depth + 1).join('/'));
    const found = folders.find((folder) => fold(folder.trail.join('/')) === trail);
    if (found) {
      parentPath = found.path;
    } else {
      const path = parentPath === '' ? parts[depth] : `${parentPath}/${parts[depth]}`;
      plan.push({ parentPath, name: parts[depth], path });
      parentPath = path;
    }
  }
  return plan;
}

/** Case-insensitive label lookup, with the same tolerance as folders. */
export function resolveLabel(text, labels) {
  const key = fold(text);
  const exact = labels.filter((label) => fold(label.name) === key);
  if (exact.length === 1) return { status: 'exact', label: exact[0], options: exact };
  const limit = key.length >= 8 ? 2 : key.length >= 4 ? 1 : 0;
  const stemKey = stem(text);
  const near = labels.filter((label) => stem(label.name) === stemKey || boundedDistance(key, fold(label.name), limit) <= limit);
  if (near.length === 1) return { status: 'close', label: near[0], options: near };
  return { status: near.length > 1 ? 'ambiguous' : 'missing', options: near };
}

/** Escapes what Sieve's :matches treats as wildcards. */
const escapeWildcards = (text) => text.replace(SIEVE_ESCAPE, '\\$&');

/** Regular expression pieces that ignore case, because SOGo's regex tests are case-sensitive. */
function caseless(text) {
  return [...text].map((char) => (char.toLowerCase() !== char.toUpperCase() ? `[${char.toLowerCase()}${char.toUpperCase()}]` : char.replace(REGEX_SPECIAL, '\\$&'))).join('');
}

/** One regex that matches any of the words, ignoring case. `exact` anchors each word. */
export function encodeAlternation(words, exact = false) {
  return words.map((word) => (exact ? `^${caseless(word)}$` : caseless(word))).join('|');
}

/** Reverses encodeAlternation; null when the pattern is not one of ours. */
export function decodeAlternation(value) {
  const words = [];
  for (const piece of String(value).split('|')) {
    let text = piece.replace(/^\^/, '').replace(/\$$/, '');
    let word = '';
    while (text !== '') {
      const pair = /^\[(.)(.)\]/u.exec(text);
      const escaped = /^\\(.)/u.exec(text);
      if (pair && pair[1].toUpperCase() === pair[2]) {
        word += pair[1];
        text = text.slice(pair[0].length);
      } else if (escaped) {
        word += escaped[1];
        text = text.slice(escaped[0].length);
      } else if (/^[^[\]\\.^$*+?(){}|]/u.test(text)) {
        word += text[0];
        text = text.slice(1);
      } else {
        return null;
      }
    }
    if (word === '') return null;
    words.push(word);
  }
  return words;
}

/** Sieve operator for a base operator and a negation. */
const operatorFor = (op, negate) => `${op}${negate ? '_not' : ''}`;

/** The attachment test the other filter dialog uses (Content-Type is multipart/mixed). */
function attachmentRule(negate) {
  const [rule] = attachmentRules({ attachment: true });
  return negate ? { ...rule, operator: 'contains_not' } : rule;
}

let groupCounter = 0;

/**
 * Something the person has to look at: a folder or label that was guessed, a person that needs an address. `target` is the
 * rule or action object in the filter that the choice fills in (`value` for a rule, `argument` for an action).
 * @typedef {{type: 'folder'|'contact'|'label', kind: 'close'|'ambiguous'|'missing'|'relation'|'unknown', target: object, typed: string, options: {value: string, label: string}[]}} Assist
 */

/**
 * Compiles an intent into a filter.
 * @returns {{
 *   filter: object, notes: string[], problems: string[], assists: Assist[],
 *   sets: {id: string, field: string, label: string, words: string[], rules: object[], op: string}[],
 *   pendingFolders: {value: string, label: string, typed: string}[],
 * }}
 */
export function compileIntent(intent, ctx) {
  const notes = [...(intent.notes ?? [])];
  const problems = [...(intent.problems ?? [])];
  const assists = [];
  const pendingFolders = [];
  const capabilities = ctx.capabilities ?? [];
  const rules = [];
  const sets = [];
  const hasRegex = capabilities.includes('regex');

  /** The text for an address rule: contacts turn names into addresses; people we cannot resolve stay empty or flagged. */
  const addressValue = (value, target) => {
    if (value.kind === 'relation') {
      assists.push({ type: 'contact', kind: 'relation', target, typed: value.text, options: [] });
      return '';
    }
    if (value.kind !== 'name') return value.text;
    const found = ctx.contacts?.get(value.text.toLowerCase()) ?? [];
    if (found.length === 1) {
      notes.push(`I used ${found[0].email} for "${value.text}", from your contacts.`);
      return found[0].email;
    }
    if (found.length > 1) {
      assists.push({ type: 'contact', kind: 'ambiguous', target, typed: value.text, options: found.map((entry) => ({ value: entry.email, label: entry.name ? `${entry.name} <${entry.email}>` : entry.email })) });
      return '';
    }
    assists.push({ type: 'contact', kind: 'unknown', target, typed: value.text, options: [] });
    return value.text;
  };

  const ruleFor = (condition, value) => {
    let op = condition.op;
    let text = value.text;
    if (ADDRESS_FIELDS.has(condition.field) && op === 'is' && value.kind !== 'email') op = 'contains';
    if (op === 'matches') text = `${condition.affix === 'ends' ? '*' : ''}${escapeWildcards(text)}${condition.affix === 'starts' ? '*' : ''}`;
    const rule = { field: condition.field, operator: operatorFor(op, condition.negate), value: text };
    if (ADDRESS_FIELDS.has(condition.field)) rule.value = addressValue({ ...value, text }, rule);
    return rule;
  };

  const anyMode = intent.match === 'any';
  const onlyGroup = intent.conditions.length === 1 && (intent.conditions[0].values.length > 1 || Boolean(intent.conditions[0].label));
  for (const condition of intent.conditions) {
    if (condition.field === 'attachment') {
      rules.push(attachmentRule(condition.negate));
    } else if (condition.field === 'size') {
      const over = (condition.op === 'over') !== condition.negate;
      rules.push({ field: 'size', operator: over ? 'over' : 'under', value: String(condition.kb) });
    } else if (condition.field === 'body' && !capabilities.includes('body')) {
      problems.push('This mail server cannot filter on the text of a message, so that condition was left out.');
    } else if (condition.field === 'header') {
      rules.push({ field: 'header', custom_header: condition.header, operator: operatorFor(condition.op, condition.negate), value: condition.values[0].text });
    } else if (condition.values.length === 1 && !condition.label) {
      rules.push(ruleFor(condition, condition.values[0]));
    } else {
      const words = condition.values.map((value) => value.text);
      const set = { id: `set${(groupCounter += 1)}`, field: condition.field, label: condition.label ?? '', words, rules: [], op: operatorFor(condition.op, condition.negate) };
      sets.push(set);
      const together = condition.negate || anyMode || onlyGroup;
      if (together || !hasRegex) {
        const used = together ? condition.values : condition.values.slice(0, 1);
        for (const value of used) {
          const rule = ruleFor(condition, value);
          set.rules.push(rule);
          rules.push(rule);
        }
        if (used.length < condition.values.length) {
          set.words = used.map((value) => value.text);
          problems.push(`This mail server cannot match a list of words together with other conditions, so only "${words[0]}" is used. The other words (${words.slice(1).join(', ')}) were left out.`);
        }
        if (condition.negate && anyMode) problems.push('A rule that excludes several things needs "and", not "or". Describe it with "and".');
      } else {
        const rule = { field: condition.field, operator: 'regex', value: encodeAlternation(words, condition.op === 'is') };
        set.rules.push(rule);
        rules.push(rule);
        notes.push('Because this rule has other conditions too, the list of words is stored as one pattern. Edit the words and it is rewritten for you.');
      }
    }
  }

  const actions = compileActions(intent, ctx, { notes, problems, assists, pendingFolders });
  const negatedGroup = intent.conditions.some((condition) => condition.negate && (condition.values.length > 1 || condition.label));
  const match = intent.everything ? 'allmessages' : anyMode || (onlyGroup && !negatedGroup) ? 'any' : 'all';
  const filter = { name: '', active: 1, match, rules: intent.everything ? [] : rules, actions };
  filter.name = suggestName(intent, filter, ctx);
  return { filter, notes: [...new Set(notes)], problems, assists, sets, pendingFolders };
}

function compileActions(intent, ctx, out) {
  const { notes, problems, assists, pendingFolders } = out;
  const capabilities = ctx.capabilities ?? [];
  const folders = ctx.folders ?? [];
  const flags = [];
  const moves = [];
  const forwards = [];
  const tail = [];
  const flagsOk = capabilities.includes('imap4flags') || capabilities.includes('imapflags');
  const needFlags = () => {
    if (!flagsOk && !problems.includes(NO_FLAGS)) problems.push(NO_FLAGS);
    return flagsOk;
  };
  const folderAction = (typed) => {
    if (!capabilities.includes('fileinto')) {
      problems.push('This mail server does not support moving mail to folders in filters.');
      return null;
    }
    const resolved = resolveFolder(typed, folders);
    const action = { method: 'fileinto', argument: '' };
    const choices = resolved.options.map((folder) => ({ value: folder.value, label: folder.label }));
    if (resolved.status === 'exact') {
      action.argument = resolved.folder.value;
    } else if (resolved.status === 'close') {
      action.argument = resolved.folder.value;
      notes.push(`I used the folder "${resolved.folder.label}" for "${typed}".`);
      assists.push({ type: 'folder', kind: 'close', target: action, typed, options: choices });
    } else if (resolved.status === 'ambiguous') {
      assists.push({ type: 'folder', kind: 'ambiguous', target: action, typed, options: choices });
    } else {
      const segments = typed.split('/').map((part) => part.trim()).filter(Boolean);
      action.argument = segments.join('/');
      pendingFolders.push({ value: action.argument, label: `${segments.join(' / ')} (new folder)`, typed: action.argument });
      assists.push({ type: 'folder', kind: 'missing', target: action, typed, options: [] });
    }
    return action;
  };

  for (const action of intent.actions) {
    if (action.type === 'move') {
      const built = folderAction(action.target);
      if (built) moves.push(built);
    } else if (action.type === 'forward') {
      if (!ctx.features?.forward) problems.push('Forwarding is not turned on for this mail server.');
      else forwards.push({ method: 'redirect', argument: action.address });
    } else if (action.type === 'mark') {
      if (needFlags()) flags.push({ method: 'addflag', argument: action.flag });
    } else if (action.type === 'flag') {
      if (needFlags()) flags.push({ method: 'addflag', argument: 'flagged' });
    } else if (action.type === 'label') {
      if (needFlags()) flags.push(labelAction(action, ctx, { notes, problems, assists }));
    } else if (action.type === 'delete') {
      const trash = action.permanent ? null : folders.find((folder) => folder.type === 'trash');
      if (trash && capabilities.includes('fileinto')) {
        moves.push({ method: 'fileinto', argument: trash.value });
        notes.push('Deleted messages go to your Trash folder, so you can still get them back. To delete them for good, say "delete permanently".');
      } else {
        tail.push({ method: 'discard' });
        if (!action.permanent) notes.push('There is no Trash folder to move messages to, so they would be deleted permanently.');
      }
    } else if (action.type === 'keep') {
      tail.push({ method: 'keep' });
    }
  }
  if (moves.length > 1) problems.push('A message can only be moved to one folder. Say which folder you want.');
  const discarding = tail.some((action) => action.method === 'discard');
  const kept = tail.some((action) => action.method === 'keep');
  if (discarding && (moves.length > 0 || forwards.length > 0 || kept)) problems.push('Permanently deleting cannot be combined with moving, forwarding or keeping the same message.');
  if (forwards.length > 0 && moves.length === 0 && !discarding && !kept) {
    tail.push({ method: 'keep' });
    notes.push('Forwarding alone would remove the message from your mailbox, so I added "Keep the message". Remove that action to forward without keeping a copy.');
  }
  const stop = intent.actions.some((action) => action.type === 'stop') ? [{ method: 'stop' }] : [];
  return [...flags, ...moves, ...forwards, ...tail, ...stop];
}

const NO_FLAGS = 'This mail server does not support flagging or labelling in filters.';

function labelAction(action, ctx, { notes, problems, assists }) {
  const labels = ctx.labels ?? [];
  const resolved = resolveLabel(action.name, labels);
  const flag = { method: 'addflag', argument: resolved.label?.id ?? '' };
  if (resolved.status === 'close') notes.push(`I used the label "${resolved.label.name}" for "${action.name}".`);
  if (resolved.status === 'ambiguous') assists.push({ type: 'label', kind: 'ambiguous', target: flag, typed: action.name, options: resolved.options.map((label) => ({ value: label.id, label: label.name })) });
  if (resolved.status === 'missing') {
    assists.push({ type: 'label', kind: 'missing', target: flag, typed: action.name, options: labels.map((label) => ({ value: label.id, label: label.name })) });
    if (labels.length === 0) problems.push(`You have no labels yet, so "${action.name}" cannot be added. Create labels in Settings, Mail.`);
  }
  return flag;
}

const capitalize = (text) => (text === '' ? text : text[0].toUpperCase() + text.slice(1));
const clip = (text) => (text.length > MAX_NAME ? `${text.slice(0, MAX_NAME - 1).trimEnd()}...` : text);

function suggestName(intent, filter, ctx) {
  let when = 'Every message';
  const first = intent.conditions[0];
  if (first) {
    if (first.label) when = capitalize(first.label);
    else if (first.field === 'attachment') when = first.negate ? 'No attachment' : 'Has attachment';
    else if (first.field === 'size') when = `${first.op === 'over' ? 'Over' : 'Under'} ${formatSize(first.kb)}`;
    else if (first.field === 'header') when = `${first.header} ${first.values[0].text}`;
    else when = `${capitalize(first.field)} ${first.negate ? 'not ' : ''}${first.values.map((value) => value.text).join(' or ')}`;
  }
  const act = filter.actions[0];
  let what = '';
  if (act) {
    if (act.method === 'fileinto') {
      const folder = ctx.folders?.find((entry) => entry.value === act.argument);
      what = folder?.type === 'trash' ? 'delete' : `move to ${folder?.name ?? act.argument.split('/').at(-1)}`;
    }
    else if (act.method === 'redirect') what = `forward to ${act.argument}`;
    else if (act.method === 'discard') what = 'delete';
    else if (act.method === 'addflag') what = act.argument === SEEN ? 'mark read' : act.argument === 'flagged' ? 'flag' : findLabel(ctx, act.argument) ? `label ${findLabel(ctx, act.argument).name}` : FLAG_LABELS[act.argument] ?? 'flag';
    else what = act.method;
  }
  return clip(what ? `${when}: ${what}` : when);
}

function formatSize(kb) {
  if (kb >= 1048576) return `${Math.round((kb / 1048576) * 10) / 10} GB`;
  if (kb >= 1024) return `${Math.round((kb / 1024) * 10) / 10} MB`;
  return `${kb} KB`;
}

/** Names the contacts lookup should resolve ("Sam"). */
export function namesToLookup(intent) {
  const names = [];
  for (const condition of intent.conditions) {
    for (const value of condition.values) if (value.kind === 'name' && !names.includes(value.text)) names.push(value.text);
  }
  return names;
}

/* ---- Reading a filter back as plain language (works on edited filters too) ---- */

const isAttachmentRule = (rule) => rule.field === 'header' && String(rule.custom_header).toLowerCase() === 'content-type' && String(rule.value).toLowerCase() === 'multipart/mixed';
const FIELD_PHRASES = { from: 'is from', to: 'is sent to', cc: 'is copied to', to_or_cc: 'is sent or copied to' };

function quoted(list) {
  const texts = list.map((text) => (text === '' ? '(not set)' : `"${text}"`));
  return texts.length <= 1 ? texts.join('') : `${texts.slice(0, -1).join(', ')} or ${texts.at(-1)}`;
}

/**
 * One condition as words: 'is from sam@example.com', 'has a subject containing "invoice"'. `words` lists the alternatives
 * of a regex rule when the caller already knows them (otherwise they are read back out of the pattern).
 */
export function describeRule(rule, words = null) {
  if (isAttachmentRule(rule)) return rule.operator === 'contains_not' ? 'has no attachment' : 'has an attachment';
  const negate = String(rule.operator).endsWith('_not');
  const op = String(rule.operator).replace(/_not$/, '');
  const value = String(rule.value ?? '');
  if (rule.field === 'size') return `is ${op === 'over' ? 'larger' : 'smaller'} than ${formatSize(Number(value) || 0)}`;
  const alternatives = op === 'regex' ? (words ?? decodeAlternation(value)) : null;
  const shown = alternatives ?? [value];
  const where = rule.field === 'header' ? `has a "${rule.custom_header ?? ''}" header` : rule.field === 'subject' ? 'has a subject' : rule.field === 'body' ? 'has text in the body' : FIELD_PHRASES[rule.field];
  const isAddress = FIELD_PHRASES[rule.field] !== undefined;
  if (isAddress) {
    const exact = op === 'is' ? 'exactly ' : '';
    const prefix = rule.field === 'from' ? (negate ? 'is not from' : 'is from') : negate ? `is not ${FIELD_PHRASES[rule.field].slice(3)}` : FIELD_PHRASES[rule.field];
    if (op === 'matches' || (op === 'regex' && !alternatives)) return `${prefix} addresses matching ${quoted([value])}`;
    return `${prefix} ${exact}${negate && shown.length > 1 ? 'any of ' : ''}${quoted(shown)}`;
  }
  if (op === 'is') return `${negate ? 'does not have' : 'has'} ${rule.field === 'subject' ? 'the subject' : 'the text'} ${quoted(shown)}`;
  if (op === 'matches' || (op === 'regex' && !alternatives)) {
    if (/^[^*?]+\*$/.test(value)) return `${where} ${negate ? 'not ' : ''}starting with ${quoted([value.slice(0, -1)])}`;
    if (/^\*[^*?]+$/.test(value)) return `${where} ${negate ? 'not ' : ''}ending with ${quoted([value.slice(1)])}`;
    return `${where} ${negate ? 'not ' : ''}matching ${quoted([value])}`;
  }
  const word = shown.length > 1 ? (negate ? 'that contains none of' : 'containing any of') : negate ? 'that does not contain' : 'containing';
  return `${where} ${word} ${quoted(shown)}`;
}

/** The label a flag action names (its IMAP key, in any case), whatever the key looks like: "$label1" or "work". */
function findLabel(ctx, argument) {
  return ctx.labels?.find((label) => label.id.toLowerCase() === String(argument ?? '').toLowerCase());
}

/** One action as words: 'move it to Finance'. */
function describeAction(action, ctx) {
  const folder = ctx.folders?.find((entry) => entry.value === action.argument);
  switch (action.method) {
    case 'fileinto': return folder?.type === 'trash' ? `move it to ${folder.label} (this deletes it)` : `move it to ${folder?.label ?? (action.argument || 'a folder')}`;
    case 'redirect': return `forward it to ${action.argument || 'an address'}`;
    case 'discard': return 'delete it permanently';
    case 'keep': return 'keep it in your inbox';
    case 'stop': return 'stop checking other filters';
    case 'addflag': {
      const label = findLabel(ctx, action.argument);
      if (label || String(action.argument).startsWith('$')) return `label it "${label?.name ?? action.argument}"`;
      if (action.argument === 'flagged') return 'flag it';
      if (action.argument === SEEN) return 'mark it as read';
      return action.argument ? `mark it as ${FLAG_LABELS[action.argument] ?? action.argument}` : 'add a flag or label';
    }
    case 'reject': return 'reject it';
    case 'notify': return `send a notification to ${action.argument || 'an address'}`;
    default: return action.method;
  }
}

function joinWords(parts, word = 'and') {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} ${word} ${parts.at(-1)}`;
}

/**
 * Conditions as phrases. Neighbouring "contains" rules on the same field read as one list: three subject rules joined by
 * "or" become 'has a subject containing any of "a", "b" or "c"' (and negated ones joined by "and", 'containing none of').
 */
function describeRules(rules, match) {
  const phrases = [];
  for (let index = 0; index < rules.length; index += 1) {
    const rule = rules[index];
    const listable = (match === 'any' && rule.operator === 'contains') || (match === 'all' && rule.operator === 'contains_not');
    const same = (other) => other.field === rule.field && other.operator === rule.operator && other.custom_header === rule.custom_header && !isAttachmentRule(other) && other.field !== 'size';
    let end = index + 1;
    while (listable && !isAttachmentRule(rule) && rule.field !== 'size' && end < rules.length && same(rules[end])) end += 1;
    if (end - index > 1) {
      const words = rules.slice(index, end).map((entry) => String(entry.value ?? ''));
      phrases.push(describeRule({ ...rule, operator: rule.operator === 'contains' ? 'regex' : 'regex_not', value: '' }, words));
      index = end - 1;
    } else {
      phrases.push(describeRule(rule));
    }
  }
  return phrases;
}

/** The whole filter as one sentence: 'When a message is from sam@x.com and has an attachment, move it to Billing.' */
export function summarizeFilter(filter, ctx) {
  const actions = (filter.actions ?? []).map((action) => describeAction(action, ctx));
  const then = actions.length > 0 ? joinWords(actions) : 'do nothing yet';
  if (filter.match === 'allmessages') return `For every incoming message, ${then}.`;
  const rules = describeRules(filter.rules ?? [], filter.match);
  if (rules.length === 0) return `Add a condition to see what this filter will do. It will ${then}.`;
  return `When a message ${joinWords(rules, filter.match === 'any' ? 'or' : 'and')}, ${then}.`;
}

/** What could cause loss or leave your mailbox. The preview needs an explicit tick when this is not empty. */
export function riskyEffects(filter, ctx) {
  const effects = [];
  for (const action of filter.actions ?? []) {
    if (action.method === 'discard') effects.push('delete matching messages permanently');
    else if (action.method === 'redirect') effects.push(`forward matching messages to ${action.argument || 'another address'}`);
    else if (action.method === 'fileinto' && ctx.folders?.find((folder) => folder.value === action.argument)?.type === 'trash') effects.push('move matching messages to Trash');
    else if (action.method === 'addflag' && action.argument === 'deleted') effects.push('mark matching messages as deleted');
    else if (action.method === 'reject') effects.push('reject matching messages');
  }
  if (effects.length > 0 && filter.match === 'allmessages') effects.push('apply to every incoming message');
  return [...new Set(effects)];
}

/** Problems specific to rules written from words: a sender must be an address or domain, since Sieve only compares addresses. */
export function addressProblems(filter) {
  const problems = {};
  (filter.rules ?? []).forEach((rule, index) => {
    if (!ADDRESS_FIELDS.has(rule.field) && rule.field !== 'to_or_cc') return;
    const value = String(rule.value ?? '').trim();
    if (value === '' || String(rule.operator).startsWith('regex') || String(rule.operator).startsWith('matches')) return;
    if (!value.includes('@') && !value.includes('.')) problems[index] = `Use an address or domain for "${value}", such as name@example.com or example.com. Filters compare addresses, not display names.`;
  });
  return problems;
}

/* ---- Alternatives: the editable word lists ---- */

/** Words of a set, parsed from the box the person edits ("receipt, invoice"). */
export function parseWordList(text) {
  const seen = new Set();
  const words = [];
  for (const piece of String(text ?? '').split(/[,;\n]/)) {
    const word = piece.trim();
    if (word !== '' && !seen.has(word.toLowerCase())) {
      seen.add(word.toLowerCase());
      words.push(word);
    }
  }
  return words;
}

/**
 * Rewrites the rules that belong to a word set after its words changed. `owned` is the set's current rule objects
 * (still present in filter.rules); the new rules take the place of the first of them.
 * @returns {{rules: object[], note: string}}
 */
export function rulesForWords(set, words, filter, capabilities) {
  const others = filter.rules.filter((rule) => !set.rules.includes(rule));
  const together = filter.match === 'any' || others.length === 0;
  const op = String(set.op).replace(/_not$/, '');
  if (words.length === 0) return { rules: [], note: 'Add at least one word.' };
  if (words.length === 1 || together) return { rules: words.map((word) => ({ field: set.field, operator: set.op, value: word })), note: '' };
  if (capabilities.includes('regex')) return { rules: [{ field: set.field, operator: 'regex', value: encodeAlternation(words, op === 'is') }], note: '' };
  return { rules: [{ field: set.field, operator: set.op, value: words[0] }], note: `This server cannot match a list of words together with other conditions, so only "${words[0]}" is used.` };
}

/* ---- Dry run ---- */

function wildcardPattern(pattern) {
  // eslint-disable-next-line security/detect-non-literal-regexp -- every other character is escaped; only * and ? stay wildcards
  return new RegExp(`^${[...pattern].map((char) => (char === '*' ? '.*' : char === '?' ? '.' : char.replace(REGEX_SPECIAL, '\\$&'))).join('')}$`, 'i');
}

function textMatches(operator, haystacks, needle) {
  const op = operator.replace(/_not$/, '');
  const lowerNeedle = needle.toLowerCase();
  let hit;
  if (op === 'contains') hit = haystacks.some((text) => text.toLowerCase().includes(lowerNeedle));
  else if (op === 'is') hit = haystacks.some((text) => text.toLowerCase() === lowerNeedle);
  else if (op === 'matches') hit = haystacks.some((text) => wildcardPattern(needle).test(text));
  else if (op === 'regex') {
    try {
      // eslint-disable-next-line security/detect-non-literal-regexp -- the person's own regex rule, tried against their own messages; an invalid one is skipped
      const pattern = new RegExp(needle);
      hit = haystacks.some((text) => pattern.test(text));
    } catch {
      return undefined;
    }
  } else return undefined;
  return operator.endsWith('_not') ? !hit : hit;
}

/** True, false, or undefined when the message list does not carry enough to tell (cc, body, size, other headers). */
function ruleMatches(rule, message) {
  if (isAttachmentRule(rule)) return rule.operator === 'contains_not' ? !message.hasAttachment : message.hasAttachment;
  const value = String(rule.value ?? '');
  if (rule.field === 'subject') return textMatches(rule.operator, [message.subject], value);
  if (rule.field === 'from') return textMatches(rule.operator, message.from.map((address) => address.email), value);
  if (rule.field === 'to') return textMatches(rule.operator, message.to.map((address) => address.email), value);
  return undefined;
}

/**
 * How many of the given messages the filter would act on, using only what the message list loads (sender, recipient,
 * subject, attachment flag). Returns null when a rule needs something else, so the preview can say it cannot count.
 * @returns {{matched: number, total: number}|null}
 */
export function dryRun(filter, messages) {
  if (!Array.isArray(messages) || messages.length === 0) return null;
  if (filter.match === 'allmessages') return { matched: messages.length, total: messages.length };
  const rules = filter.rules ?? [];
  if (rules.length === 0 || rules.some((rule) => String(rule.value ?? '').trim() === '')) return null;
  let matched = 0;
  for (const message of messages) {
    const results = rules.map((rule) => ruleMatches(rule, message));
    if (results.includes(undefined)) return null;
    if (filter.match === 'any' ? results.some(Boolean) : results.every(Boolean)) matched += 1;
  }
  return { matched, total: messages.length };
}
