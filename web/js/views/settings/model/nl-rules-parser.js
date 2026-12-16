/**
 * Plain-language rule parser: a sentence such as "move receipts to Finance" becomes an intent, a small structure that
 * names conditions and actions. It is a hand-written grammar over a fixed vocabulary (nl-rules-lexicon.js): no network,
 * no model, same answer every time. Nothing here knows about folders, contacts or the server; nl-rules.js turns an intent
 * into a filter once those are known.
 *
 * Intent: {
 *   conditions: [{field, op, negate, values: [{text, kind}], label?, header?, kb?}],  field: from|to|cc|subject|body|size|attachment|header,
 *                                                                                    op: contains|is|matches (wildcards) | over|under (size)
 *   match: 'all'|'any', everything: boolean,
 *   actions: [{type: move|forward|mark|flag|label|delete|keep|stop, ...}],
 * }
 * The parse result adds `understood`, `missing`, `problems`, `notes` (plain sentences) and `ignored` (words not used).
 */
import { AMBIGUOUS_VERBS, ALL_WORDS, FILLER, KEYWORD_ALIASES, KEYWORD_SETS, MAIL_NOUNS, RELATION_WORDS, STATUS_WORDS, TYPOS, VERBS } from './nl-rules-lexicon.js';

const EMAIL = /^[^\s@<>(),;:"']+@[^\s@<>(),;:"']+\.[A-Za-z0-9-]{2,}$/;
const DOMAIN_LABEL = /^[a-z0-9-]+$/i;
const TLD = /^[a-z]{2,}$/i;
const SIZE_WORD = /^(\d+|\d+\.\d+)(kb|k|mb|m|gb|g)$/i;
const WHOLE_NUMBER = /^\d+$/;
const DECIMAL_NUMBER = /^\d+\.\d+$/;
const CC_WORD = /^cc['’]?e?d$/;
const KB_PER_UNIT = { k: 1, kb: 1, m: 1024, mb: 1024, g: 1048576, gb: 1048576 };
const SEPARATORS = new Set([',', ';', '.', '!', '?', ':', '(', ')']);
const MAX_RUN = 6;
/** The longest sentence that is read as a rule. The box in Settings takes no more, and a longer text is not looked at. */
export const MAX_RULE_TEXT = 500;

/** Aliases that are worth repairing typos in. Others ("shopping" is not "shipping") only match exactly. */
const TYPO_SETS = new Set(['receipts', 'invoices', 'newsletters', 'statements', 'invitations', 'renewals']);
const FUZZY_VOCAB = [...new Set([
  ...[...VERBS.keys()].filter((word) => word.length >= 6),
  ...[...KEYWORD_ALIASES].filter(([word, key]) => word.length >= 6 && TYPO_SETS.has(key)).map(([word]) => word),
  'subject', 'subjects', 'containing', 'contains', 'mentions', 'mentioning', 'attachment', 'attachments', 'attached', 'larger', 'smaller', 'processing', 'permanently', 'important',
  'everything', 'sender', 'recipient', 'including', 'regarding', 'without', 'except', 'unless', 'excluding', 'starting', 'beginning', 'ending', 'exactly', 'bigger', 'greater', 'exceeding',
])];

const CONTENT_VERBS = new Set(['containing', 'contain', 'contains', 'mentioning', 'mention', 'mentions', 'mentioned', 'including', 'includes', 'include', 'saying', 'says', 'regarding', 'about', 'titled']);
const NEGATORS = new Set(['not', 'without', 'except', 'unless', 'excluding', 'never', 'no', "isn't", "aren't", "doesn't", "don't", "hasn't", "haven't", 'isnt', 'doesnt', 'dont', 'arent', 'hasnt', 'havent', 'nor']);
const OPERATOR_WORDS = new Set([
  'does', 'do', 'is', 'are', 'was', 'be', 'has', 'have', 'had', 'contain', 'contains', 'containing', 'includes', 'include', 'including', 'mention', 'mentions', 'mentioning', 'says', 'say', 'saying',
  'with', 'like', 'matching', 'matches', 'match', 'exactly', 'equals', 'equal', 'the', 'word', 'words', 'text', 'phrase', 'line', 'starts', 'start', 'starting', 'begins', 'begin', 'beginning', 'ends', 'end', 'ending',
  'a', 'an', 'in', ':', ...NEGATORS,
]);
/** Verbs that end a run of plain words even though they are ambiguous as verbs (they are also names and nouns). */
const ACTION_WORDS = new Set(['mark', 'flag', 'label', 'move', 'forward', 'redirect', 'delete', 'discard', 'stop', 'keep', 'archive']);
const STOP = new Set([
  'and', 'or', 'then', 'also', 'but', 'if', 'when', 'whenever', 'where', 'while', 'unless', 'except', 'excluding', 'without', 'not', 'it', 'they', 'them', 'that', 'which', 'who', 'whose',
  'as', 'with', 'into', 'onto', 'under', 'inside', 'from', 'subject', 'subjects', 'body', 'containing', 'contains', 'contain', 'mentioning', 'mentions', 'has', 'have', 'having', 'is', 'are',
  'folder', 'mailbox', 'directory', 'larger', 'bigger', 'smaller', 'cc', 'attachment', 'attachments', 'attached', 'sent', 'about', 'plus', 'afterwards', 'after', 'next', 'before', 'because', 'so',
  'stop', 'keep', 'thanks', 'thank', 'thx', 'cheers',
]);
const CLAUSE_LEADERS = new Set(['please', 'pls', 'also', 'then', 'and', 'but', 'to', 'you', 'can', 'could', 'will', 'would', 'just', 'now', 'always', 'automatically', 'rule', 'filter', 'create', 'make', 'i', 'want', 'need', 'like', 'it', 'them', 'so', 'next', 'after', 'that', 'finally', 'lastly', 'plus']);
const PRONOUNS = new Set(['it', 'them', 'these', 'those', 'all', 'messages', 'message', 'emails', 'email', 'mail', 'mails', 'the', 'those', 'this', 'that', 'everything', 'anything']);
const STOP_TAIL = new Set(['processing', 'filtering', 'here', 'after', 'that', 'this', 'there', 'further', 'rules', 'rule', 'filters', 'filter', 'other', 'more', 'any', 'now', 'running', 'checking', 'applying', 'the', 'all', 'it', 'going', 'afterwards', 'afterward', 'evaluating', 'remaining', 'rest', 'of', 'else', 'again', 'later', 'below', 'past']);
const SUBJECT_TARGETS = new Set(['subject', 'subjects', 'title', 'line']);
const BODY_TARGETS = new Set(['body', 'text', 'message', 'content', 'contents', 'email']);

/** Optimal-string-alignment distance (adjacent swaps count as one edit). */
export function editDistance(a, b) {
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j += 1) rows[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
    }
  }
  return rows[a.length][b.length];
}

/** editDistance when it can be `limit` or less, otherwise `limit + 1` without comparing: words whose lengths differ by more are further apart than that, so a very long word costs nothing. */
export const boundedDistance = (a, b, limit) => (Math.abs(a.length - b.length) > limit ? limit + 1 : editDistance(a, b));

function known(word) {
  return FILLER.has(word) || STOP.has(word) || VERBS.has(word) || KEYWORD_ALIASES.has(word) || FUZZY_VOCAB.includes(word) || STATUS_WORDS.has(word) || RELATION_WORDS.has(word) || CLAUSE_LEADERS.has(word);
}

/** The word the person most likely meant: a known typo, or a unique vocabulary word one edit away (two for long words). */
function canonical(word) {
  const typo = TYPOS.get(word);
  if (typo) return typo;
  if (word.length < 6 || known(word)) return word;
  const limit = word.length >= 9 ? 2 : 1;
  const scored = FUZZY_VOCAB.map((candidate) => [candidate, boundedDistance(word, candidate, limit)]).filter(([, distance]) => distance <= limit);
  if (scored.length === 0) return word;
  const best = Math.min(...scored.map(([, distance]) => distance));
  const winners = scored.filter(([, distance]) => distance === best);
  const sameSet = winners.every(([candidate]) => KEYWORD_ALIASES.get(candidate) !== undefined && KEYWORD_ALIASES.get(candidate) === KEYWORD_ALIASES.get(winners[0][0]));
  return winners.length === 1 || sameSet ? winners[0][0] : word;
}

/** "example.com" or "@example.com": dot-separated labels that end in letters. */
function isDomain(text) {
  const labels = text.replace(/^@/, '').split('.');
  return labels.length >= 2 && labels.every((label) => DOMAIN_LABEL.test(label) && !label.startsWith('-') && !label.endsWith('-')) && TLD.test(labels.at(-1));
}

const isNumber = (text) => WHOLE_NUMBER.test(text) || DECIMAL_NUMBER.test(text);

function classify(text) {
  if (EMAIL.test(text)) return 'email';
  if (isDomain(text)) return 'domain';
  return 'text';
}

/**
 * @typedef {{k: 'w'|'q'|'e'|'d'|'n'|'z'|'p', s: string, l: string, c: string}} Token
 * k: word, quoted text, email, domain, number, number with size unit, punctuation. `s` keeps the person's spelling,
 * `l` is lower case and `c` is the lower-case word with typos repaired (what the grammar looks at).
 */
export function tokenize(input) {
  const text = String(input ?? '').replace(/[\u201c\u201d\u201e]/g, '"').replace(/[\u2018\u2019]/g, "'").replace(/\u2026/g, '...').replace(/\s+/g, ' ').trim();
  /** @type {Token[]} */
  const tokens = [];
  let i = 0;
  const push = (k, s) => {
    const l = s.toLowerCase();
    tokens.push({ k, s, l, c: k === 'w' ? canonical(l) : l });
  };
  while (i < text.length) {
    const char = text[i];
    if (char === ' ') {
      i += 1;
    } else if (char === '"' || (char === "'" && (i === 0 || /[\s(,;:]/.test(text[i - 1])))) {
      let end = text.indexOf(char, i + 1);
      while (char === "'" && end !== -1 && end + 1 < text.length && !/[\s.,;:!?)]/.test(text[end + 1])) end = text.indexOf(char, end + 1);
      if (end === -1) {
        i += 1;
      } else {
        push('q', text.slice(i + 1, end).trim());
        i = end + 1;
      }
    } else if (SEPARATORS.has(char)) {
      push('p', char);
      i += 1;
    } else {
      let end = i;
      while (end < text.length && !/[\s,;:!?()"]/.test(text[end])) end += 1;
      let run = text.slice(i, end);
      i = end;
      let trailing = '';
      while (run.length > 1 && /[.>]$/.test(run)) {
        if (run.endsWith('.')) trailing += '.';
        run = run.slice(0, -1);
      }
      run = run.replace(/^</, '');
      if (run !== '') {
        if (EMAIL.test(run)) push('e', run);
        else if (SIZE_WORD.test(run)) push('z', run);
        else if (isNumber(run)) push('n', run);
        else if (isDomain(run)) push('d', run);
        else push('w', run);
      }
      for (let n = 0; n < trailing.length; n += 1) push('p', '.');
    }
  }
  return tokens;
}

const wordIn = (token, set) => token?.k === 'w' && set.has(token.c);

function createState() {
  return { conditions: [], actions: [], events: [], connectors: new Set(), connector: null, negate: false, awaiting: null, allWord: false, ignored: [], missing: [], problems: [], notes: [], lastKind: null, boundary: -1, done: false, skips: [] };
}

/**
 * Parses one sentence.
 * @param {string} input
 */
export function parseRuleText(input) {
  if (String(input ?? '').length > MAX_RULE_TEXT) {
    return { conditions: [], actions: [], match: 'all', everything: false, understood: [], missing: [], problems: [`A shorter description, of at most ${MAX_RULE_TEXT} characters`], notes: [], ignored: [], ok: false };
  }
  const tokens = tokenize(input);
  const st = createState();
  const at = (index) => tokens[index];
  const isStart = (index) => {
    for (let j = index - 1; ; j -= 1) {
      if (j + 1 === st.boundary || j < 0) return true;
      const token = tokens[j];
      if (token.k === 'p') return true;
      if (token.k !== 'w' || !(CLAUSE_LEADERS.has(token.c) || MAIL_NOUNS.has(token.c) || ALL_WORDS.has(token.c))) return false;
    }
  };
  const isVerb = (index) => {
    const token = at(index);
    if (token?.k !== 'w' || !VERBS.has(token.c)) return false;
    return !AMBIGUOUS_VERBS.has(token.c) || isStart(index) || index === st.boundary;
  };
  /** True when a token begins something the grammar understands (a value must not run into it). */
  const isStructural = (index) => {
    const token = at(index);
    if (!token) return true;
    if (token.k === 'p') return true;
    if (token.k !== 'w') return false;
    return STOP.has(token.c) || ACTION_WORDS.has(token.c) || (VERBS.has(token.c) && !AMBIGUOUS_VERBS.has(token.c)) || CONTENT_VERBS.has(token.c) || (st.awaiting !== null && ['to', 'in', 'into', 'onto'].includes(token.c));
  };
  /** A bare "to" is a recipient condition only when an address, domain or quoted text follows ("emails to info@x.com"), never in "I want to move" or "go to Shopping". */
  const isRecipientStart = (index) => ['e', 'd', 'q'].includes(at(index)?.k);

  function addCondition(condition) {
    st.done = true;
    if (st.lastKind === 'c') st.connectors.add(st.connector ?? 'all');
    st.connector = null;
    st.conditions.push({ negate: st.negate, ...condition });
    st.negate = false;
    st.lastKind = 'c';
    st.events.push('c');
  }
  function addAction(action) {
    st.done = true;
    if (!st.actions.some((existing) => JSON.stringify(existing) === JSON.stringify(action))) st.actions.push(action);
    st.negate = false;
    st.lastKind = 'a';
    st.events.push('a');
  }

  /** Reads operator words after a field ("does not contain", "starts with", "is"). */
  function readOperator(start) {
    let j = start;
    const flags = { negate: false, exact: false, contain: false, starts: false, ends: false };
    while (j < tokens.length) {
      const token = at(j);
      if (token.k === 'p' && token.s === ':') {
        j += 1;
        continue;
      }
      if (token.k !== 'w' || !OPERATOR_WORDS.has(token.c)) break;
      if (token.c === 'in') break;
      if (NEGATORS.has(token.c)) flags.negate = true;
      else if (['is', 'are', 'equals', 'equal', 'exactly', 'was', 'be'].includes(token.c)) flags.exact = true;
      else if (['starts', 'start', 'starting', 'begins', 'begin', 'beginning'].includes(token.c)) flags.starts = true;
      else if (['ends', 'end', 'ending'].includes(token.c)) flags.ends = true;
      else if (['contain', 'contains', 'containing', 'includes', 'include', 'including', 'mention', 'mentions', 'mentioning', 'says', 'say', 'saying', 'has', 'have', 'had', 'with', 'like', 'match', 'matches', 'matching'].includes(token.c)) flags.contain = true;
      j += 1;
    }
    let op = 'contains';
    if (flags.starts || flags.ends) op = 'matches';
    else if (flags.exact && !flags.contain) op = 'is';
    return { next: j, op, negate: flags.negate, starts: flags.starts, ends: flags.ends };
  }

  /** Reads one value: quoted text, address, domain, "my boss", or a short run of plain words. */
  function readValue(start, { people }) {
    let j = start;
    while (j < tokens.length && tokens[j].k === 'w' && ['the', 'a', 'an', 'address', 'addresses', 'domain', 'anyone', 'someone', 'somebody', 'anybody', 'everyone', 'at', 'named', 'called', 'email', 'emails', 'mail', 'word', 'words', 'phrase', 'text'].includes(tokens[j].c) && at(j + 1)) {
      if (['anyone', 'someone', 'somebody', 'anybody', 'everyone'].includes(tokens[j].c) && !['at', 'named', 'called'].includes(at(j + 1)?.c)) return { value: null, next: j + 1 };
      j += 1;
    }
    const token = at(j);
    if (!token || token.k === 'p') return { value: null, next: j };
    if (token.k === 'q') return { value: { text: token.s, kind: people ? classify(token.s) : 'text' }, next: j + 1 };
    if (token.k === 'e') return { value: { text: token.s, kind: 'email' }, next: j + 1 };
    if (token.k === 'd') return { value: { text: token.s, kind: people ? 'domain' : 'text' }, next: j + 1 };
    if (token.k === 'n' || token.k === 'z') return { value: { text: token.s, kind: 'text' }, next: j + 1 };
    if (people && ['my', 'our', 'the'].includes(token.c) && wordIn(at(j + 1), RELATION_WORDS)) return { value: { text: `${token.s} ${at(j + 1).s}`, kind: 'relation' }, next: j + 2 };
    if (people && wordIn(token, RELATION_WORDS)) return { value: { text: token.s, kind: 'relation' }, next: j + 1 };
    if (token.k !== 'w' || STOP.has(token.c) || CONTENT_VERBS.has(token.c) || (VERBS.has(token.c) && !AMBIGUOUS_VERBS.has(token.c))) return { value: null, next: j };
    const words = [token.s];
    j += 1;
    while (j < tokens.length && words.length < MAX_RUN) {
      const next = at(j);
      if (next.k === 'p' || next.k === 'q' || next.k === 'e') break;
      if (next.k === 'w' && (isStructural(j) || (next.c === 'in' && isTargetPhrase(j)))) break;
      if (people && next.k === 'w' && ['my', 'our'].includes(next.c)) break;
      words.push(next.s);
      j += 1;
    }
    return { value: { text: words.join(' '), kind: people ? 'name' : 'text' }, next: j };
  }

  /** "in the subject" and friends after a value. */
  function isTargetPhrase(index) {
    let j = index + 1;
    while (wordIn(at(j), new Set(['the', 'its', 'their', 'this', 'each']))) j += 1;
    return wordIn(at(j), SUBJECT_TARGETS) || wordIn(at(j), BODY_TARGETS);
  }
  function readTargetPhrase(index) {
    if (!wordIn(at(index), new Set(['in', 'inside', 'within', 'on']))) return null;
    let j = index + 1;
    while (wordIn(at(j), new Set(['the', 'its', 'their', 'this', 'each', 'email', 'message']))) j += 1;
    const token = at(j);
    if (wordIn(token, SUBJECT_TARGETS)) return { field: 'subject', next: wordIn(at(j + 1), new Set(['line'])) ? j + 2 : j + 1 };
    if (wordIn(token, BODY_TARGETS)) return { field: 'body', next: j + 1 };
    return null;
  }

  /** The value list after a field: "a@x.com or b@y.com", with the connector words between them. */
  function readValues(start, field) {
    const people = field === 'from' || field === 'to' || field === 'cc';
    const first = readValue(start, { people });
    if (!first.value) return { values: [], next: first.next };
    const values = [first.value];
    let j = first.next;
    for (;;) {
      const sep = at(j);
      let after = j + 1;
      const isOr = sep && ((sep.k === 'w' && sep.c === 'or') || (sep.k === 'p' && sep.s === ','));
      const isAnd = sep && sep.k === 'w' && sep.c === 'and';
      if (!isOr && !isAnd) break;
      if (sep.k === 'p' && wordIn(at(after), new Set(['or', 'and']))) after += 1;
      const candidate = at(after);
      if (!candidate) break;
      const looksLikeValue = candidate.k === 'q' || candidate.k === 'e' || candidate.k === 'd' || (candidate.k === 'w' && !isStructural(after) && !FILLER.has(candidate.c) && !KEYWORD_ALIASES.has(candidate.c) && !wordIn(candidate, new Set(['my', 'our'])));
      if (!looksLikeValue) break;
      if (isAnd && !people) break;
      if (isAnd && !(candidate.k === 'e' || candidate.k === 'd')) break;
      const next = readValue(after, { people });
      if (!next.value) break;
      values.push(next.value);
      j = next.next;
    }
    return { values, next: j };
  }

  function contentCondition(start, field, { op = 'contains', negate = false } = {}) {
    const parsed = readValues(start, field);
    let { next } = parsed;
    const target = readTargetPhrase(next);
    let useField = field;
    if (target) {
      useField = target.field;
      next = target.next;
    }
    if (parsed.values.length === 0) {
      st.missing.push(`What to look for in the ${useField === 'body' ? 'message text' : useField === 'subject' ? 'subject' : useField}`);
      return next;
    }
    addCondition({ field: useField, op, negate: negate || st.negate, values: parsed.values });
    return next;
  }

  function addressCondition(start, field, label) {
    const operator = readOperator(start);
    const parsed = readValues(operator.next, field);
    if (parsed.values.length === 0) {
      if (at(operator.next)?.k === 'w' && ['anyone', 'someone', 'everyone', 'anybody', 'somebody'].includes(at(operator.next).c)) return operator.next + 1;
      st.missing.push(`${label}`);
      return Math.max(parsed.next, start);
    }
    addCondition({ field, op: operator.op, negate: operator.negate || st.negate, values: parsed.values, ...affixOf(operator) });
    return parsed.next;
  }

  /** "starts with" and "ends with" become wildcard matches; the grammar keeps which end the wildcard goes on. */
  function affixOf(operator) {
    if (operator.starts) return { affix: 'starts' };
    return operator.ends ? { affix: 'ends' } : {};
  }

  function textCondition(start, field) {
    const operator = readOperator(start);
    const parsed = readValues(operator.next, field);
    let { next } = parsed;
    const target = readTargetPhrase(next);
    let useField = field;
    if (target) {
      useField = target.field;
      next = target.next;
    }
    if (parsed.values.length === 0) {
      st.missing.push(`What to look for in the ${useField === 'body' ? 'message text' : 'subject'}`);
      return Math.max(next, start);
    }
    addCondition({ field: useField, op: operator.op, negate: operator.negate || st.negate, values: parsed.values, ...affixOf(operator) });
    return next;
  }

  /** "receipts and invoices" means either kind, so neighbouring kinds of mail share one list of words. */
  function categoryCondition(index, key, length) {
    const set = KEYWORD_SETS[key];
    const last = st.conditions.at(-1);
    if (last?.label && st.lastKind === 'c' && !last.negate && !st.negate) {
      for (const text of set.words) if (!last.values.some((value) => value.text.toLowerCase() === text.toLowerCase())) last.values.push({ text, kind: 'text' });
      last.label = `${last.label} and ${set.label}`;
      st.connector = null;
      st.done = true;
      return index + length;
    }
    addCondition({ field: 'subject', op: 'contains', values: set.words.map((text) => ({ text, kind: 'text' })), label: set.label });
    return index + length;
  }

  /** Where a folder, label or address starts and ends. */
  function readName(start) {
    let j = start;
    while (wordIn(at(j), new Set(['the', 'my', 'our', 'a', 'an', 'folder', 'mailbox', 'directory', 'label', 'called', 'named', 'tag', 'name']))) j += 1;
    const token = at(j);
    if (!token) return { text: '', next: j };
    if (token.k === 'q') return { text: token.s, next: j + 1 };
    if (token.k === 'e') return { text: token.s, next: j + 1, email: true };
    if (token.k === 'p') return { text: '', next: j };
    const words = [];
    while (j < tokens.length && words.length < MAX_RUN) {
      const next = at(j);
      if (next.k === 'p' || next.k === 'e') break;
      if (next.k === 'w' && (STOP.has(next.c) || ACTION_WORDS.has(next.c) || (VERBS.has(next.c) && !AMBIGUOUS_VERBS.has(next.c)) || CONTENT_VERBS.has(next.c)) && words.length > 0) break;
      if (next.k === 'w' && STOP.has(next.c) && words.length === 0) break;
      if (next.k === 'w' && ['to', 'if', 'when', 'on', 'for', 'at'].includes(next.c) && words.length > 0) break;
      words.push(next.s);
      j += 1;
    }
    while (wordIn(at(j), new Set(['folder', 'mailbox', 'directory', 'label']))) j += 1;
    return { text: words.join(' ').replace(/\s*(?:>|\/)\s*/g, '/'), next: j };
  }

  function readAddresses(start) {
    const found = [];
    let j = start;
    while (wordIn(at(j), new Set(['the', 'my', 'address', 'email', 'a', 'an']))) j += 1;
    for (;;) {
      const token = at(j);
      if (token?.k !== 'e' && !(token?.k === 'q' && EMAIL.test(token.s))) break;
      found.push(token.s);
      j += 1;
      const sep = at(j);
      if (sep && ((sep.k === 'w' && ['and', 'or'].includes(sep.c)) || (sep.k === 'p' && sep.s === ',')) && (at(j + 1)?.k === 'e' || (sep.k === 'p' && at(j + 2)?.k === 'e'))) j += sep.k === 'p' && wordIn(at(j + 1), new Set(['and', 'or'])) ? 2 : 1;
      else break;
    }
    return { found, next: j };
  }

  function finishAwaiting(next) {
    st.done = true;
    st.awaiting = null;
    return next;
  }

  /** The marker word that introduces what an action points at ("to Finance", "as read", "as Important"). */
  function takeTarget(index) {
    const awaiting = st.awaiting;
    const token = at(index);
    if (!awaiting || !token) return null;
    if (awaiting.kind === 'move' || awaiting.kind === 'send' || awaiting.kind === 'forward') {
      const marker = token.k === 'w' && ['to', 'into', 'onto', 'under', 'inside', 'in'].includes(token.c) && !(token.c === 'in' && isTargetPhrase(index)) && !(token.c === 'to' && wordIn(at(index - 1), new Set(['sent', 'addressed', 'emailed', 'mailed', 'directed'])));
      const direct = awaiting.kind !== 'move' && (token.k === 'e');
      if (!marker && !direct) return null;
      const start = marker ? index + 1 : index;
      const addresses = awaiting.kind === 'move' ? { found: [], next: start } : readAddresses(start);
      if (addresses.found.length > 0) {
        for (const address of addresses.found) addAction({ type: 'forward', address });
        return finishAwaiting(addresses.next);
      }
      const name = readName(start);
      if (name.email) {
        if (awaiting.kind === 'move') st.problems.push(`"${name.text}" is an address. To send mail on to an address, use "forward".`);
        else addAction({ type: 'forward', address: name.text });
        return finishAwaiting(name.next);
      }
      if (name.text === '') {
        st.missing.push(awaiting.kind === 'move' ? 'Which folder to move the messages to' : 'Which address to forward to');
        return finishAwaiting(Math.max(name.next, start));
      }
      if (awaiting.kind === 'forward') {
        st.problems.push(`"${name.text}" is not an email address, so I cannot forward to it.`);
        return finishAwaiting(name.next);
      }
      addAction({ type: 'move', target: name.text });
      return finishAwaiting(name.next);
    }
    if (awaiting.kind === 'label') {
      if (!(token.k === 'w' && ['as', 'with', 'to'].includes(token.c)) && !(token.k === 'p' && token.s === ':')) return null;
      const name = readName(index + 1);
      if (name.text === '') {
        st.missing.push('Which label to add');
        return finishAwaiting(Math.max(name.next, index + 1));
      }
      addAction({ type: 'label', name: name.text });
      return finishAwaiting(name.next);
    }
    if (awaiting.kind === 'mark') {
      const marker = token.k === 'w' && token.c === 'as';
      const start = marker ? index + 1 : index;
      const status = readStatus(start);
      if (!status) return null;
      applyStatus(status.value);
      return finishAwaiting(status.next);
    }
    return null;
  }

  function readStatus(start) {
    let j = start;
    while (wordIn(at(j), new Set(['being', 'a', 'an', 'the', 'as']))) j += 1;
    const token = at(j);
    if (!token || token.k !== 'w') return null;
    if (token.c === 'not' || token.c === 'no') {
      const after = at(j + 1);
      if (wordIn(after, new Set(['spam', 'junk', 'phishing']))) return { value: 'not_junk', next: j + 2 };
      if (wordIn(after, new Set(['read', 'seen']))) return { value: 'unread', next: j + 2 };
      return null;
    }
    const value = STATUS_WORDS.get(token.c);
    return value ? { value, next: j + 1 } : null;
  }

  function applyStatus(value) {
    if (value === 'unread') {
      st.problems.push('Filters can mark mail as read but not as unread.');
      st.events.push('a');
      st.lastKind = 'a';
    } else if (value === 'deleted') addAction({ type: 'delete', permanent: false });
    else if (value === 'flagged') addAction({ type: 'flag' });
    else addAction({ type: 'mark', flag: value });
  }

  /** "keep", "leave": only when it talks about keeping the message (a copy, in the inbox). */
  function keepVerb(index) {
    for (let j = index + 1; j < Math.min(tokens.length, index + 6); j += 1) {
      const token = at(j);
      if (token.k === 'p') break;
      if (token.k === 'w' && ['copy', 'copies', 'inbox', 'original', 'originals', 'it', 'them'].includes(token.c)) return true;
    }
    return false;
  }

  /** "permanently", "for good" or "forever" anywhere in the same clause. */
  function hasPermanent(index) {
    let from = index;
    let to = index;
    while (from > 0 && at(from - 1).k !== 'p') from -= 1;
    while (to < tokens.length - 1 && at(to + 1).k !== 'p') to += 1;
    const clause = tokens.slice(from, to + 1).filter((token) => token.k === 'w').map((token) => token.c);
    return clause.some((word) => ['permanently', 'forever', 'irreversibly'].includes(word)) || clause.join(' ').includes('for good');
  }

  function actionStep(index) {
    const token = at(index);
    const kind = VERBS.get(token.c);
    st.negate = false;
    if (kind === 'move') {
      st.awaiting = { kind: 'move' };
      if (token.c === 'archive') {
        const marker = at(index + 1);
        if (!(marker?.k === 'w' && ['to', 'into', 'in'].includes(marker.c)) && !(marker?.k === 'w' && ['it', 'them', 'those', 'these'].includes(marker.c) && wordIn(at(index + 2), new Set(['to', 'into', 'in'])))) {
          st.awaiting = null;
          addAction({ type: 'move', target: 'Archive' });
          return index + 1;
        }
      }
      return index + 1;
    }
    if (kind === 'forward') {
      st.awaiting = { kind: 'forward' };
      return index + 1;
    }
    if (kind === 'send') {
      let scan = index + 1;
      let looksLikeSending = false;
      while (at(scan) && at(scan).k !== 'p' && !wordIn(at(scan), new Set(['from']))) {
        if (wordIn(at(scan), new Set(['to', 'into']))) looksLikeSending = true;
        scan += 1;
      }
      if (!looksLikeSending) return index + 1;
      st.awaiting = { kind: 'send' };
      return index + 1;
    }
    if (kind === 'mark') {
      let j = index + 1;
      while (wordIn(at(j), PRONOUNS) || wordIn(at(j), new Set(['as', 'being']))) {
        if (wordIn(at(j), ALL_WORDS)) st.allWord = true;
        j += 1;
      }
      const status = readStatus(j);
      if (status) {
        applyStatus(status.value);
        return status.next;
      }
      st.awaiting = { kind: 'mark' };
      return index + 1;
    }
    if (kind === 'flag') {
      addAction({ type: 'flag' });
      let j = index + 1;
      if (wordIn(at(j), new Set(['as']))) {
        const status = readStatus(j + 1);
        if (status) j = status.next;
      }
      return j;
    }
    if (kind === 'label') {
      let j = index + 1;
      while (wordIn(at(j), PRONOUNS)) j += 1;
      const next = at(j);
      const direct = next && !(next.k === 'w' && (STOP.has(next.c) || KEYWORD_ALIASES.has(next.c) || CONTENT_VERBS.has(next.c) || VERBS.has(next.c) || ['as', 'with', 'to'].includes(next.c))) && next.k !== 'p' && next.k !== 'e' && next.k !== 'd';
      if (direct) {
        const name = readName(j);
        if (name.text !== '') {
          addAction({ type: 'label', name: name.text });
          return name.next;
        }
      }
      st.awaiting = { kind: 'label' };
      return index + 1;
    }
    if (kind === 'delete' || kind === 'discard') {
      addAction({ type: 'delete', permanent: kind === 'discard' || hasPermanent(index) });
      return index + 1;
    }
    if (kind === 'stop') {
      let j = index + 1;
      while (wordIn(at(j), STOP_TAIL)) j += 1;
      addAction({ type: 'stop' });
      return j;
    }
    if (kind === 'keep') {
      addAction({ type: 'keep' });
      return index + 1;
    }
    return index + 1;
  }

  /** Multi-word action openers: "get rid of", "throw away", "do not process", "add the Important label". */
  function phraseAction(index) {
    const token = at(index);
    if (token.k !== 'w') return null;
    const next = at(index + 1);
    if (token.c === 'get' && wordIn(next, new Set(['rid'])) && wordIn(at(index + 2), new Set(['of']))) {
      st.negate = false;
      addAction({ type: 'delete', permanent: hasPermanent(index) });
      return index + 3;
    }
    if (token.c === 'throw' && wordIn(next, new Set(['away', 'out']))) {
      st.negate = false;
      addAction({ type: 'delete', permanent: hasPermanent(index) });
      return index + 2;
    }
    if (['do', 'dont', "don't", 'never'].includes(token.c)) {
      let j = index + 1;
      if (wordIn(at(j), new Set(['not', 'ever']))) j += 1;
      if (wordIn(at(j), new Set(['process', 'run', 'apply', 'continue', 'check', 'filter', 'evaluate', 'go']))) {
        j += 1;
        while (wordIn(at(j), STOP_TAIL)) j += 1;
        st.negate = false;
        addAction({ type: 'stop' });
        return j;
      }
      if (token.c === 'do' && !wordIn(at(index + 1), new Set(['not']))) return null;
      return null;
    }
    if (token.c === 'no' && wordIn(next, new Set(['further', 'more', 'other'])) && wordIn(at(index + 2), new Set(['rules', 'filters', 'processing', 'filtering', 'checks']))) {
      addAction({ type: 'stop' });
      return index + 3;
    }
    if (token.c === 'skip' && wordIn(next, new Set(['other', 'remaining', 'further', 'the', 'all', 'any', 'more']))) {
      let j = index + 1;
      while (wordIn(at(j), new Set(['other', 'remaining', 'further', 'the', 'all', 'any', 'more', 'rest', 'of']))) j += 1;
      if (wordIn(at(j), new Set(['rules', 'filters', 'processing', 'rule', 'filter']))) {
        addAction({ type: 'stop' });
        return j + 1;
      }
      return null;
    }
    if (['add', 'apply', 'give', 'attach', 'set', 'assign', 'use'].includes(token.c)) {
      const isLabelWord = (t) => wordIn(t, new Set(['label', 'tag']));
      let j = index + 1;
      while (wordIn(at(j), new Set(['the', 'a', 'an', 'my', 'it', 'them', 'also', 'these', 'those']))) j += 1;
      if (isLabelWord(at(j))) {
        const name = readName(j + 1);
        if (name.text !== '' && !wordIn(at(j + 1), new Set(['to', 'on', 'for']))) {
          addAction({ type: 'label', name: name.text });
          return name.next;
        }
        if (name.text === '') {
          st.awaiting = { kind: 'label' };
          return j + 1;
        }
      } else {
        const nameTokens = [];
        let k = j;
        while (at(k) && !isLabelWord(at(k)) && nameTokens.length < 3 && at(k).k !== 'p' && !(at(k).k === 'w' && (STOP.has(at(k).c) || VERBS.has(at(k).c)))) {
          nameTokens.push(at(k));
          k += 1;
        }
        if (nameTokens.length > 0 && isLabelWord(at(k))) {
          addAction({ type: 'label', name: nameTokens.map((entry) => entry.s).join(' ') });
          return k + 1;
        }
        // "give emails from sam@x.com the Work label": the label comes later, after the conditions
        for (let probe = j; at(probe) && at(probe).k !== 'p'; probe += 1) {
          if (!wordIn(at(probe), new Set(['the', 'a', 'an']))) continue;
          let end = probe + 1;
          while (at(end) && end < probe + 4 && !isLabelWord(at(end)) && at(end).k !== 'p') end += 1;
          if (end > probe + 1 && isLabelWord(at(end))) {
            addAction({ type: 'label', name: tokens.slice(probe + 1, end).map((entry) => entry.s).join(' ') });
            st.skips.push([probe, end + 1]);
            return index + 1;
          }
        }
      }
    }
    return null;
  }

  function sizeCondition(index) {
    const token = at(index);
    const larger = ['larger', 'bigger', 'greater', 'over', 'above', 'exceeding', 'exceeds', 'heavier'].includes(token.c) || (token.c === 'more' && wordIn(at(index + 1), new Set(['than'])));
    const smaller = ['smaller', 'under', 'below', 'beneath', 'lighter'].includes(token.c) || (token.c === 'less' && wordIn(at(index + 1), new Set(['than']))) || (token.c === 'at' && wordIn(at(index + 1), new Set(['most'])));
    if (!larger && !smaller) return null;
    let j = index + 1;
    while (wordIn(at(j), new Set(['than', 'most', 'least', 'about', 'around', 'roughly', 'of', 'size', 'the']))) j += 1;
    const amount = at(j);
    let kb;
    let end = j + 1;
    if (amount?.k === 'z') {
      const parts = SIZE_WORD.exec(amount.s);
      kb = Math.ceil(Number(parts[1]) * KB_PER_UNIT[parts[2].toLowerCase()]);
    } else if (amount?.k === 'n') {
      const unit = at(j + 1)?.k === 'w' ? at(j + 1).l.replace(/s$/, '') : '';
      const factor = { kb: 1, k: 1, kilobyte: 1, mb: 1024, megabyte: 1024, meg: 1024, gb: 1048576, gigabyte: 1048576 }[unit];
      if (factor === undefined) {
        st.missing.push('A size unit for the size limit, such as KB or MB');
        return j + 1;
      }
      kb = Math.ceil(Number(amount.s) * factor);
      end = j + 2;
    } else {
      return null;
    }
    addCondition({ field: 'size', op: larger ? 'over' : 'under', values: [{ text: String(kb), kind: 'text' }], kb });
    return end;
  }

  function attachmentCondition(index) {
    const lookback = [at(index - 3), at(index - 2), at(index - 1)].filter(Boolean);
    const negate = st.negate || lookback.some((token) => token.k === 'w' && NEGATORS.has(token.c));
    if (!st.conditions.some((condition) => condition.field === 'attachment' && condition.negate === negate)) addCondition({ field: 'attachment', op: 'contains', negate, values: [] });
    st.negate = false;
    let next = index + 1;
    if (wordIn(at(next), new Set(['file', 'files', 'document', 'documents']))) next += 1;
    return next;
  }

  function conditionStep(index) {
    const token = at(index);
    const word = token.c;
    const prev = at(index - 1);
    if (token.k === 'w' && NEGATORS.has(word) && !(word === 'no' && wordIn(at(index + 1), new Set(['further', 'more', 'other'])))) {
      st.negate = true;
      return index + 1;
    }
    if (token.k !== 'w') return null;
    if (word === 'from' || word === 'sender' || word === 'senders' || (word === 'by' && wordIn(prev, new Set(['sent', 'written', 'emailed', 'mailed', 'received', 'authored', 'messages', 'emails', 'mail'])))) {
      return addressCondition(index + 1, 'from', 'Who the messages are from');
    }
    if (word === 'to' && st.awaiting === null && isRecipientStart(index + 1)) {
      return addressCondition(index + 1, 'to', 'Who the messages are sent to');
    }
    if (word === 'to' && wordIn(prev, new Set(['sent', 'addressed', 'emailed', 'mailed', 'directed']))) {
      return addressCondition(index + 1, 'to', 'Who the messages are sent to');
    }
    if (word === 'recipient' || word === 'recipients') return addressCondition(index + 1, 'to', 'Who the messages are sent to');
    if (CC_WORD.test(word) || word === 'cc' || word === 'copied') {
      return addressCondition(wordIn(at(index + 1), new Set(['on', 'in', 'to', 'with'])) ? index + 2 : index + 1, 'cc', 'Who is copied');
    }
    if (word === 'subject' || word === 'subjects') return textCondition(index + 1, 'subject');
    if (word === 'body') return textCondition(index + 1, 'body');
    if (BODY_TARGETS.has(word) && word !== 'email' && wordIn(at(index + 1), new Set(['contains', 'contain', 'has', 'mentions', 'says', 'includes', 'including', 'containing', 'mentioning']))) {
      return textCondition(index + 1, 'body');
    }
    if (word === 'header') {
      const name = at(index + 1);
      if (name?.k === 'w' || name?.k === 'q') {
        const operator = readOperator(index + 2);
        const parsed = readValues(operator.next, 'header');
        if (parsed.values.length === 0) {
          st.missing.push(`What the ${name.s} header should contain`);
          return Math.max(operator.next, index + 2);
        }
        addCondition({ field: 'header', op: operator.op, negate: operator.negate || st.negate, header: name.s, values: parsed.values });
        return parsed.next;
      }
      st.missing.push('The name of the header to check');
      return index + 1;
    }
    if (['attachment', 'attachments', 'attached', 'paperclip'].includes(word)) return attachmentCondition(index);
    const size = sizeCondition(index);
    if (size !== null) return size;
    if (word === 'with' || word === 'has' || word === 'have' || word === 'having') {
      const next = at(index + 1);
      if (!next) return index + 1;
      if (next.k === 'w' && ['attachment', 'attachments', 'attached'].includes(next.c)) return attachmentCondition(index + 1);
      if (next.k === 'w' && ['an', 'a', 'some', 'any'].includes(next.c) && wordIn(at(index + 2), new Set(['attachment', 'attachments', 'attached']))) return attachmentCondition(index + 2);
      let after = index + 1;
      while (wordIn(at(after), new Set(['the', 'a', 'an', 'word', 'words', 'phrase', 'text', 'term']))) after += 1;
      if (at(after)?.k === 'q') return contentCondition(after, 'subject');
      if (word === 'with' && next.k === 'w' && !isStructural(index + 1) && !KEYWORD_ALIASES.has(next.c) && !FILLER.has(next.c) && !RELATION_WORDS.has(next.c)) return contentCondition(index + 1, 'subject');
      return index + 1;
    }
    if (CONTENT_VERBS.has(word)) {
      const next = at(index + 1);
      if (next?.k === 'w' && ['subject', 'subjects', 'body'].includes(next.c)) return index + 1;
      if (word === 'about' || word === 'regarding') {
        const key = next?.k === 'w' ? KEYWORD_ALIASES.get(next.c) : undefined;
        if (key) return categoryCondition(index + 1, key, 1);
      }
      if (next?.k === 'w' && ['attachment', 'attachments', 'attached'].includes(next.c)) return attachmentCondition(index + 1);
      return contentCondition(index + 1, 'subject');
    }
    const key = KEYWORD_ALIASES.get(word);
    if (key) {
      if (word === 'order' && (wordIn(prev, new Set(['in', 'of'])) || wordIn(at(index + 1), new Set(['to', 'by', 'of'])))) return index + 1;
      if (word === 'delivery' && wordIn(at(index + 1), new Set(['to']))) return index + 1;
      return categoryCondition(index, key, 1);
    }
    if (word === 'password' && wordIn(at(index + 1), new Set(['reset', 'resets']))) return categoryCondition(index, 'resets', 2);
    if (word === 'verification' || word === 'security') {
      if (wordIn(at(index + 1), new Set(['code', 'codes']))) return categoryCondition(index, 'codes', 2);
      if (word === 'verification') return categoryCondition(index, 'codes', 1);
    }
    return null;
  }

  function sentenceStep(index) {
    const token = at(index);
    const skip = st.skips.find(([from, to]) => index >= from && index < to);
    if (skip) return skip[1];
    if (token.k === 'p') {
      if (token.s === '.' || token.s === ';' || token.s === '!' || token.s === '?') {
        if (st.awaiting) {
          st.awaiting = null;
        }
      }
      st.negate = false;
      return index + 1;
    }
    if (token.k !== 'w') {
      if (token.k === 'q' || token.k === 'e' || token.k === 'd' || token.k === 'n' || token.k === 'z') {
        if (st.awaiting) {
          const done = takeTarget(index);
          if (done !== null) return done;
        }
        if (token.k === 'e') {
          st.ignored.push(token.s);
        }
        return index + 1;
      }
      return index + 1;
    }
    const word = token.c;
    if (st.awaiting) {
      const done = takeTarget(index);
      if (done !== null) return done;
    }
    if (word === 'and' || word === 'plus' || word === 'or' || word === 'nor') {
      st.connector = word === 'or' ? 'any' : 'all';
      return index + 1;
    }
    if (word === 'then' || word === 'also' || word === 'finally' || word === 'lastly') return index + 1;
    const phrase = phraseAction(index);
    if (phrase !== null) {
      st.awaiting = st.awaiting && st.awaiting.kind === 'label' ? st.awaiting : null;
      return phrase;
    }
    if (isVerb(index)) {
      const kind = VERBS.get(word);
      if (kind === 'keep' && !keepVerb(index)) return index + 1;
      if (kind === 'stop' && !isStopMeaning(index)) return index + 1;
      return actionStep(index);
    }
    const condition = conditionStep(index);
    if (condition !== null) return condition;
    if (ALL_WORDS.has(word)) {
      const next = at(index + 1);
      if (word === 'everything' || word === 'anything' || (next?.k === 'w' && (MAIL_NOUNS.has(next.c) || next.c === 'incoming' || next.c === 'new'))) st.allWord = true;
    }
    if (!FILLER.has(word) && !STOP.has(word) && !STATUS_WORDS.has(word) && !CLAUSE_LEADERS.has(word) && !MAIL_NOUNS.has(word)) st.ignored.push(token.s);
    return index + 1;
  }

  /** "stop" only ends processing when it is about processing, not "stop sending me this". */
  function isStopMeaning(index) {
    const next = at(index + 1);
    if (!next || next.k === 'p') return true;
    return next.k === 'w' && (STOP_TAIL.has(next.c) || ['and', 'then', 'also'].includes(next.c));
  }

  let i = 0;
  while (i < tokens.length) {
    st.done = false;
    const next = sentenceStep(i);
    i = next > i ? next : i + 1;
    if (st.done) st.boundary = i;
  }

  return finish(st, tokens);
}

function finish(st, tokens) {
  const result = { conditions: st.conditions, actions: st.actions, match: 'all', everything: false, understood: [], missing: [...st.missing], problems: [...st.problems], notes: [], ignored: [...new Set(st.ignored)] };
  if (tokens.length === 0) {
    result.missing = ['A sentence describing which messages and what to do with them'];
    return { ...result, ok: false };
  }
  if (st.awaiting) {
    const kind = st.awaiting.kind;
    result.missing.push(kind === 'move' || kind === 'send' ? 'Which folder to move the messages to' : kind === 'forward' ? 'Which address to forward to' : kind === 'label' ? 'Which label to add' : 'What to mark the messages as, for example read or starred');
  }
  if (st.connectors.has('any') && st.connectors.has('all')) result.problems.push('I cannot mix "and" with "or" in one rule. Describe each rule on its own.');
  else if (st.connectors.has('any')) result.match = 'any';
  const compact = st.events.filter((event, index) => event !== st.events[index - 1]).join('');
  if (/c.*a.*c.*a/.test(compact)) result.problems.push('This reads like more than one rule. Describe one rule at a time.');
  if (result.conditions.length === 0 && st.allWord) result.everything = true;
  if (result.conditions.length === 0 && !result.everything) result.missing.push('Which messages this is about, for example from a sender, with a word in the subject, or with an attachment');
  if (result.actions.length === 0 && !st.awaiting && !result.missing.some((line) => /^(Which|What) (folder|address|label|to mark)/.test(line)) && !result.problems.some((problem) => problem.startsWith('Filters can mark'))) result.missing.push('What to do with them, for example move to a folder, mark as read, flag, label, forward or delete');
  const stopOnly = result.actions.length > 0 && result.actions.every((action) => action.type === 'stop');
  if (stopOnly) result.missing.push('What to do before stopping, for example move to a folder or mark as read');
  result.missing = [...new Set(result.missing)];
  result.understood = describeIntent(result);
  if (result.ignored.length > 0) result.notes.push(`I did not use: ${result.ignored.join(', ')}.`);
  return { ...result, ok: result.missing.length === 0 && result.problems.length === 0 && (result.conditions.length > 0 || result.everything) && result.actions.length > 0 && !stopOnly };
}

const FIELD_NAMES = { from: 'From', to: 'To', cc: 'Cc', subject: 'Subject', body: 'Message text' };

function quoteList(values) {
  const texts = values.map((value) => `"${value.text}"`);
  return texts.length <= 1 ? texts.join('') : `${texts.slice(0, -1).join(', ')} or ${texts.at(-1)}`;
}

function describeOperator(condition) {
  if (condition.affix === 'starts') return condition.negate ? 'does not start with' : 'starts with';
  if (condition.affix === 'ends') return condition.negate ? 'does not end with' : 'ends with';
  if (condition.op === 'is') return condition.negate ? 'is not' : 'is';
  return condition.negate ? 'does not contain' : 'contains';
}

/** What the parser understood, one short phrase per condition and action, for the "here is what I understood" list. */
export function describeIntent(intent) {
  const lines = [];
  if (intent.everything) lines.push('Applies to all incoming messages');
  for (const condition of intent.conditions) {
    if (condition.field === 'attachment') lines.push(condition.negate ? 'The message has no attachment' : 'The message has an attachment');
    else if (condition.field === 'size') lines.push(`The message is ${condition.negate ? 'not ' : ''}${condition.op === 'over' ? 'larger' : 'smaller'} than ${condition.kb} KB`);
    else if (condition.label) lines.push(`The subject ${condition.negate ? 'does not contain' : 'contains'} one of the ${condition.label} words: ${condition.values.map((value) => value.text).join(', ')}`);
    else if (condition.field === 'header') lines.push(`The ${condition.header} header ${condition.negate ? 'does not contain' : 'contains'} ${quoteList(condition.values)}`);
    else lines.push(`${FIELD_NAMES[condition.field] ?? condition.field} ${describeOperator(condition)} ${quoteList(condition.values)}`);
  }
  for (const action of intent.actions) {
    if (action.type === 'move') lines.push(`Move to "${action.target}"`);
    else if (action.type === 'forward') lines.push(`Forward to ${action.address}`);
    else if (action.type === 'mark') lines.push(action.flag === 'seen' ? 'Mark as read' : action.flag === 'junk' ? 'Mark as spam' : action.flag === 'not_junk' ? 'Mark as not spam' : `Mark as ${action.flag}`);
    else if (action.type === 'flag') lines.push('Flag (star)');
    else if (action.type === 'label') lines.push(`Add the label "${action.name}"`);
    else if (action.type === 'delete') lines.push(action.permanent ? 'Delete permanently' : 'Delete');
    else if (action.type === 'keep') lines.push('Keep in the inbox');
    else if (action.type === 'stop') lines.push('Stop checking other filters');
  }
  return lines;
}
