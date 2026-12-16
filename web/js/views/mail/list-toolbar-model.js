/**
 * Pure rules for the list toolbar of the Modern layout: what each choice of the select menu picks, the state of
 * the select-all checkbox and the text of the counter on the right. DOM-free and unit tested.
 */

/** The choices of the small menu next to the select-all checkbox. */
export const SELECT_CHOICES = [
  { id: 'all', label: 'All' },
  { id: 'none', label: 'None' },
  { id: 'read', label: 'Read' },
  { id: 'unread', label: 'Unread' },
  { id: 'starred', label: 'Starred' },
  { id: 'unstarred', label: 'Unstarred' },
];

const PICKS = {
  all: () => true,
  none: () => false,
  read: (row) => row.read === true,
  unread: (row) => row.read === false,
  starred: (row) => row.flagged === true,
  unstarred: (row) => row.flagged === false,
};

/**
 * The keys a select menu choice picks. `rows` are the rows on screen as {key, read, flagged}; a row whose headers have
 * not arrived yet has no `read` or `flagged` and only the choice All picks it. An unknown choice picks nothing.
 * @param {string} choice an id of SELECT_CHOICES
 * @param {Array<{key: string, read?: boolean, flagged?: boolean}>} rows
 * @returns {string[]}
 */
export function selectKeys(choice, rows) {
  const pick = PICKS[choice] ?? PICKS.none;
  return rows.filter(pick).map((row) => row.key);
}

/** 'none', 'some' or 'all': how much of the rows on screen is selected (the checkbox is empty, dashed or ticked). */
export function selectionState(selected, total) {
  if (selected <= 0 || total <= 0) return 'none';
  return selected >= total ? 'all' : 'some';
}

const plural = (count) => `${count} ${count === 1 ? 'message' : 'messages'}`;

/**
 * The counter on the right of the toolbar. A list longer than one page reads "1-50 of 120" (and gets the older and
 * newer buttons); a short one is a plain count. With a selection the text is the number selected instead.
 * @param {{shown: number, total: number, pageSize: number, selected: number}} options
 * `shown` is how many rows are on screen, `total` how many the folder has for the current filter.
 * @returns {{text: string, paged: boolean}}
 */
export function pageCounter({ shown, total, pageSize, selected }) {
  const paged = total > pageSize;
  if (selected > 0) return { text: `${selected} selected`, paged };
  if (total <= 0) return { text: '', paged: false };
  return { text: paged ? `1-${Math.min(shown, total)} of ${total}` : plural(total), paged };
}
