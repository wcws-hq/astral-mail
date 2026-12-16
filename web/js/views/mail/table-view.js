/**
 * Draws a spreadsheet or CSV preview: a strip of sheet tabs when there are several, a note with the size of the sheet and anything
 * left out, and a scrolling table with a sticky header and row numbers. Cells are filled with textContent only, so nothing in a file
 * is ever read as markup. Big sheets are drawn in slices so the page stays responsive.
 */
import { PreviewError, columnLetters, columnWidths, limitNote, TABLE_MAX_COLUMNS, TABLE_MAX_ROWS } from './table-model.js';

const FIRST_SLICE = 120;
const SLICE = 200;
const TOOLTIP_FROM = 8;
const ROW_NUMBER_WIDTH = 56;
const LETTER_WIDTH = 64;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const plural = (count, one) => `${count.toLocaleString('en-US')} ${one}${count === 1 ? '' : 's'}`;

/**
 * @param {import('./table-source.js').TableSource} source
 * @param {string} label what the table is, for screen readers
 * @returns {{element: HTMLElement, destroy: () => void}}
 */
export function createTableView(source, label) {
  const root = element('div', 'av-sheet');
  const note = element('p', 'av-hint av-sheet-note');
  note.setAttribute('role', 'status');
  const wrap = element('div', 'av-grid-wrap');
  wrap.tabIndex = 0;
  wrap.setAttribute('role', 'region');
  wrap.setAttribute('aria-label', label);
  const tabs = [];
  let selected = -1;
  let timer = 0;
  let generation = 0;

  const stopDrawing = () => {
    window.clearTimeout(timer);
    timer = 0;
  };

  const message = (text) => {
    wrap.replaceChildren(element('p', 'av-status', text));
  };

  const draw = (data) => {
    const rows = source.firstRowHeader ? data.rows.slice(1) : data.rows;
    const first = source.firstRowHeader ? 1 : 0;
    const columns = data.columnCount;
    note.textContent = limitNote({ rowsCut: data.rowsCut, columnsCut: data.columnsCut, bytesCut: source.bytesCut, rows: TABLE_MAX_ROWS, columns: TABLE_MAX_COLUMNS }) || `${plural(data.rows.length, 'row')}, ${plural(columns, 'column')}`;
    if (data.rows.length === 0 || columns === 0) {
      message('This sheet is empty.');
      return;
    }
    const widths = columnWidths(data.rows, columns, LETTER_WIDTH);
    const table = element('table', 'av-grid');
    table.style.width = `${ROW_NUMBER_WIDTH + widths.reduce((sum, width) => sum + width, 0)}px`;
    const group = element('colgroup');
    for (const width of [ROW_NUMBER_WIDTH, ...widths]) {
      const col = element('col');
      col.style.width = `${width}px`;
      group.append(col);
    }
    const head = element('tr');
    head.append(element('th', 'av-corner'));
    for (let column = 0; column < columns; column += 1) {
      const text = source.firstRowHeader ? (data.rows[0]?.[column] ?? '') : columnLetters(column);
      const cell = element('th', source.firstRowHeader ? 'av-head' : 'av-letter', text);
      cell.scope = 'col';
      if (source.firstRowHeader && text.length > TOOLTIP_FROM) cell.title = text;
      head.append(cell);
    }
    const body = element('tbody');
    const thead = element('thead');
    thead.append(head);
    table.append(group, thead, body);
    wrap.replaceChildren(table);
    wrap.scrollTo(0, 0);

    const mine = generation;
    let at = 0;
    const slice = (count) => {
      if (mine !== generation) return;
      const fragment = document.createDocumentFragment();
      for (const end = Math.min(rows.length, at + count); at < end; at += 1) {
        const line = element('tr');
        const number = element('th', 'av-rn', String(at + 1 + first));
        number.scope = 'row';
        line.append(number);
        const cells = rows[at] ?? [];
        for (let column = 0; column < columns; column += 1) {
          const text = cells[column] ?? '';
          const cell = element('td', undefined, text);
          if (text.length > TOOLTIP_FROM) cell.title = text;
          line.append(cell);
        }
        fragment.append(line);
      }
      body.append(fragment);
      if (at < rows.length) timer = window.setTimeout(() => slice(SLICE), 0);
    };
    slice(FIRST_SLICE);
  };

  const select = (index) => {
    generation += 1;
    stopDrawing();
    selected = index;
    tabs.forEach((tab, at) => {
      tab.setAttribute('aria-selected', String(at === index));
      tab.tabIndex = at === index ? 0 : -1;
    });
    note.textContent = '';
    message('Loading sheet...');
    const mine = generation;
    source.loadSheet(index).then(
      (data) => {
        if (mine === generation) draw(data);
      },
      (error) => {
        if (mine === generation) message(error instanceof PreviewError ? error.message : 'This sheet could not be read.');
      },
    );
  };

  if (source.sheets.length > 1) {
    const strip = element('div', 'av-tabs');
    strip.setAttribute('role', 'tablist');
    strip.setAttribute('aria-label', 'Sheets');
    source.sheets.forEach((sheet, index) => {
      const tab = element('button', 'av-tab', sheet.name || `Sheet ${index + 1}`);
      tab.type = 'button';
      tab.setAttribute('role', 'tab');
      tab.title = tab.textContent;
      tab.addEventListener('click', () => select(index));
      tabs.push(tab);
      strip.append(tab);
    });
    strip.addEventListener('keydown', (event) => {
      const keys = { ArrowRight: selected + 1, ArrowLeft: selected - 1, Home: 0, End: tabs.length - 1 };
      if (!(event.key in keys)) return;
      event.preventDefault();
      const next = (keys[event.key] + tabs.length) % tabs.length;
      select(next);
      tabs[next]?.focus();
    });
    root.append(strip);
  }
  root.append(note, wrap);
  select(0);

  return {
    element: root,
    destroy() {
      generation += 1;
      stopDrawing();
    },
  };
}
