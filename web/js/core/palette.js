/**
 * Command palette (Ctrl or Cmd K). The ranking and grouping are pure and tested; openPalette() is the dialog.
 * An item is {id, label, group, hint?, icon?, keywords?: string[], run(): void}.
 */
import { esc } from './dom.js';
import { iconize, iconSvg } from './icons.js';

const GROUP_ORDER = ['Recent', 'Actions', 'Go to', 'Folders', 'Settings', 'Search'];
export const SEARCH_ID = 'search-mail';
const MAX_RECENT = 5;
const RECENT_KEY = 'astral-palette-recent';
const LABEL_WEIGHT = 1;
const KEYWORD_WEIGHT = 0.6;
const GROUP_WEIGHT = 0.3;
const SUBSTRING_BASE = 100;
const WORD_START_BONUS = 30;
const PREFIX_BONUS = 50;
const SUBSEQUENCE_BASE = 40;
const CONSECUTIVE_BONUS = 3;
const SUBSEQUENCE_WORD_BONUS = 5;
const SPACE = /\s+/;

const normalize = (text) => String(text ?? '').toLowerCase().trim().replace(SPACE, ' ');
const isWordStart = (text, index) => index === 0 || text[index - 1] === ' ' || text[index - 1] === '-' || text[index - 1] === '/';

/**
 * Fuzzy score of one query word against a text, or null when it does not match. A contiguous match beats a scattered
 * one, a match at the start of a word beats one in the middle, and shorter texts beat longer ones. With `wordsOnly` the
 * match must start a word and may not be scattered (used for keywords and group names).
 */
export function scoreWord(word, text, wordsOnly = false) {
  const query = normalize(word);
  const target = normalize(text);
  if (query === '') return 0;
  let at = target.indexOf(query);
  // Keywords and group names only count when the query starts a word, so "in" does not find every "settings".
  while (wordsOnly && at !== -1 && !isWordStart(target, at)) at = target.indexOf(query, at + 1);
  if (at !== -1) {
    let bonus = 0;
    if (at === 0) bonus = PREFIX_BONUS;
    else if (isWordStart(target, at)) bonus = WORD_START_BONUS;
    return SUBSTRING_BASE + bonus - at * 0.5 - (target.length - query.length) * 0.1;
  }
  if (wordsOnly) return null;
  let score = SUBSEQUENCE_BASE;
  let from = 0;
  let previous = -2;
  for (const char of query) {
    const found = target.indexOf(char, from);
    if (found === -1) return null;
    if (found === previous + 1) score += CONSECUTIVE_BONUS;
    if (isWordStart(target, found)) score += SUBSEQUENCE_WORD_BONUS;
    score -= (found - from) * 0.2;
    previous = found;
    from = found + 1;
  }
  return score;
}

/** Score of an item for a whole query: every word must match its label, keywords or group. Null when one does not. */
export function scoreItem(query, item) {
  const words = normalize(query).split(' ').filter(Boolean);
  if (words.length === 0) return 0;
  let total = 0;
  for (const word of words) {
    const candidates = [
      [scoreWord(word, item.label), LABEL_WEIGHT],
      ...(item.keywords ?? []).map((keyword) => [scoreWord(word, keyword, true), KEYWORD_WEIGHT]),
      [scoreWord(word, item.group, true), GROUP_WEIGHT],
    ].filter(([score]) => score !== null).map(([score, weight]) => score * weight);
    if (candidates.length === 0) return null;
    total += Math.max(...candidates);
  }
  return total;
}

/** Items that match the query, best first. Equal scores keep their original order. */
export function rankItems(items, query) {
  return items
    .map((item, index) => ({ item, index, score: scoreItem(query, item) }))
    .filter((entry) => entry.score !== null)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => ({ item: entry.item, score: entry.score }));
}

const groupRank = (title) => {
  const index = GROUP_ORDER.indexOf(title);
  return index === -1 ? GROUP_ORDER.length : index;
};

/**
 * The sections shown in the palette: {title, items}. With no query: recent items first, then every group in a fixed order.
 * With a query: matching groups ordered by their best match (so the first item is always the best one), then a final
 * "Search mail" item when `searchItem` is given.
 * @param {object[]} items
 * @param {string} query
 * @param {{recentIds?: string[], searchItem?: (text: string) => object}} [options]
 */
export function buildSections(items, query, { recentIds = [], searchItem } = {}) {
  const text = String(query ?? '').trim();
  const sections = [];
  if (text === '') {
    const byId = new Map(items.map((item) => [item.id, item]));
    const recent = recentIds.map((id) => byId.get(id)).filter(Boolean);
    if (recent.length > 0) sections.push({ title: 'Recent', items: recent });
    const taken = new Set(recent.map((item) => item.id));
    const titles = [...new Set(items.map((item) => item.group))].sort((a, b) => groupRank(a) - groupRank(b));
    for (const title of titles) {
      const members = items.filter((item) => item.group === title && !taken.has(item.id));
      if (members.length > 0) sections.push({ title, items: members });
    }
    return sections;
  }
  const best = new Map();
  const grouped = new Map();
  for (const { item, score } of rankItems(items, text)) {
    if (!grouped.has(item.group)) {
      grouped.set(item.group, []);
      best.set(item.group, score);
    }
    grouped.get(item.group).push(item);
  }
  const titles = [...grouped.keys()].sort((a, b) => best.get(b) - best.get(a) || groupRank(a) - groupRank(b));
  for (const title of titles) sections.push({ title, items: grouped.get(title) });
  if (searchItem) sections.push({ title: 'Search', items: [searchItem(text)] });
  return sections;
}

export const flattenSections = (sections) => sections.flatMap((section) => section.items);

/** Next active index when moving through `count` results, wrapping at both ends. */
export function moveActive(index, count, delta) {
  if (count <= 0) return -1;
  if (index < 0) return delta > 0 ? 0 : count - 1;
  return (index + delta + count) % count;
}

/** Recent ids from stored text: only strings, no repeats, at most MAX_RECENT. */
export function parseRecent(text) {
  try {
    const parsed = JSON.parse(String(text ?? '[]'));
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.filter((entry) => typeof entry === 'string'))].slice(0, MAX_RECENT);
  } catch {
    return [];
  }
}

/** The recent list with `id` moved to the front. */
export function pushRecent(list, id) {
  return [id, ...list.filter((entry) => entry !== id)].slice(0, MAX_RECENT);
}

export function readRecent(storage = globalThis.localStorage) {
  try {
    return parseRecent(storage?.getItem(RECENT_KEY));
  } catch {
    return [];
  }
}

export function writeRecent(list, storage = globalThis.localStorage) {
  try {
    storage?.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    // storage unavailable: recent items only last for this page view
  }
}

let instance = null;

export const isPaletteOpen = () => instance !== null;

/** Closes the palette if it is open. */
export function closePalette() {
  instance?.close();
}

/**
 * Opens the palette. `getItems()` is read again on every keystroke so folder counts and routes stay current.
 * `searchItem(text)` builds the "Search mail for ..." item shown for any query.
 * @param {{getItems: () => object[], searchItem: (text: string) => object}} options
 */
export function openPalette({ getItems, searchItem }) {
  if (instance) return;
  const host = document.getElementById('modalRoot') ?? document.body;
  const previous = document.activeElement;
  const backdrop = document.createElement('div');
  backdrop.className = 'palette-backdrop';
  backdrop.innerHTML = `<div class="palette-panel" role="dialog" aria-modal="true" aria-label="Quick actions">
    <div class="palette-input-row"><span data-icon="search"></span>
      <input class="palette-input" type="text" role="combobox" aria-expanded="true" aria-controls="paletteList" aria-autocomplete="list" aria-label="Search actions, folders and mail" placeholder="Type a command or search mail" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="go">
      <button type="button" class="icon-button palette-close" aria-label="Close"><span data-icon="x"></span></button></div>
    <div class="palette-list" id="paletteList" role="listbox" aria-label="Results"></div>
    <div class="palette-foot"><span class="palette-hints" aria-hidden="true"><kbd>&uarr;</kbd><kbd>&darr;</kbd> move <kbd>Enter</kbd> run <kbd>Esc</kbd> close</span><span class="palette-status" role="status" aria-live="polite"></span></div>
  </div>`;
  host.appendChild(backdrop);
  iconize(backdrop);
  const input = backdrop.querySelector('.palette-input');
  const list = backdrop.querySelector('.palette-list');
  const status = backdrop.querySelector('.palette-status');
  const recentIds = readRecent();
  let flat = [];
  let active = -1;

  function optionId(index) {
    return `paletteOption${index}`;
  }

  function setActive(index, scroll = true) {
    active = index;
    for (const node of list.querySelectorAll('[role="option"]')) node.setAttribute('aria-selected', String(Number(node.dataset.index) === index));
    if (index >= 0) {
      input.setAttribute('aria-activedescendant', optionId(index));
      if (scroll) document.getElementById(optionId(index))?.scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function draw() {
    const query = input.value;
    const items = getItems();
    const sections = buildSections(items, query, { recentIds, searchItem });
    flat = flattenSections(sections);
    const hasMatches = query.trim() === '' || sections.some((section) => section.title !== 'Search');
    let index = 0;
    const groups = sections.map((section, sectionIndex) => {
      const options = section.items.map((item) => {
        const current = index;
        index += 1;
        return `<div class="palette-option" role="option" id="${optionId(current)}" data-index="${current}" aria-selected="false"><span class="palette-icon" aria-hidden="true">${iconSvg(item.icon ?? 'zap')}</span><span class="palette-label">${esc(item.label)}</span>${item.hint ? `<span class="palette-hint">${esc(item.hint)}</span>` : ''}</div>`;
      }).join('');
      return `<div role="group" aria-labelledby="paletteGroup${sectionIndex}"><div class="palette-group" id="paletteGroup${sectionIndex}">${esc(section.title)}</div>${options}</div>`;
    }).join('');
    list.innerHTML = `${hasMatches ? '' : `<p class="palette-empty">No actions or folders match "${esc(query.trim())}".</p>`}${groups}`;
    setActive(flat.length > 0 ? 0 : -1, false);
    list.scrollTop = 0;
    const count = hasMatches ? flat.length - (query.trim() === '' ? 0 : 1) : 0;
    status.textContent = query.trim() === '' ? '' : count === 0 ? 'No matching actions. You can search mail instead.' : `${count} ${count === 1 ? 'result' : 'results'}`;
  }

  function close() {
    if (!instance) return;
    instance = null;
    backdrop.remove();
    document.removeEventListener('keydown', onKeydown, true);
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
  }

  function run(item) {
    if (!item) return;
    if (item.id !== SEARCH_ID) writeRecent(pushRecent(recentIds, item.id));
    close();
    item.run();
  }

  function onKeydown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setActive(moveActive(active, flat.length, event.key === 'ArrowDown' ? 1 : -1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      run(flat[active]);
    } else if (event.key === 'Tab') {
      event.preventDefault();
    }
  }

  input.addEventListener('input', draw);
  backdrop.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    const option = event.target.closest('.palette-option');
    if (option) run(flat[Number(option.dataset.index)]);
    else if (event.target === backdrop || event.target.closest('.palette-close')) close();
  });
  list.addEventListener('mousemove', (event) => {
    const option = event.target instanceof Element ? event.target.closest('.palette-option') : null;
    if (option && Number(option.dataset.index) !== active) setActive(Number(option.dataset.index), false);
  });
  document.addEventListener('keydown', onKeydown, true);
  instance = { close };
  draw();
  input.focus();
}
