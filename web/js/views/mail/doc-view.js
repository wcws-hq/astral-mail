/**
 * Draws a document preview (a .docx or .odt read by docx-read.js or odf-read.js) and the blocks of a slide: headings, paragraphs with
 * bold, italic, underline and strikethrough, list markers, line and page breaks, tables and pictures. Every piece of text goes in with
 * textContent or a text node, so nothing in a file is ever read as markup, and a link is only text with the address in a tooltip: it is
 * never an <a>, so nothing in a file can be clicked through to somewhere. Pictures are <img> elements pointing at blob addresses made
 * from the picture bytes that came out of the file (a PNG, JPEG, GIF or WebP checked by its first bytes), and those addresses are
 * revoked when the view is closed. Big documents are drawn in slices so the page stays responsive.
 */
import { documentNote } from './office-model.js';

const FIRST_SLICE = 60;
const SLICE = 120;
/** How wide a picture may be drawn, in pixels, whatever size the file gave it. */
const MAX_PICTURE_WIDTH = 960;
const HEADING_TAGS = { title: 'h3', h1: 'h3', h2: 'h4', h3: 'h5', h4: 'h6', h5: 'h6', h6: 'h6' };

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Blob addresses for the pictures on screen, so all of them can be let go of at once. */
export function createPictureStore() {
  const urls = new Map();
  return {
    urlFor(image) {
      let url = urls.get(image.bytes);
      if (url === undefined) {
        url = URL.createObjectURL(new Blob([image.bytes], { type: image.type }));
        urls.set(image.bytes, url);
      }
      return url;
    },
    release() {
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
    },
  };
}

function renderRuns(parent, runs, pictures) {
  for (const run of runs) {
    if (run.lineBreak) {
      parent.append(element('br'));
    } else if (run.image) {
      const image = element('img', 'doc-image');
      image.src = pictures.urlFor(run.image);
      image.alt = run.image.alt;
      image.decoding = 'async';
      image.draggable = false;
      image.referrerPolicy = 'no-referrer';
      if (run.image.width > 0) image.style.width = `${Math.min(run.image.width, MAX_PICTURE_WIDTH)}px`;
      parent.append(image);
    } else if (run.bold || run.italic || run.underline || run.strike || run.link) {
      const classes = [run.bold && 'doc-b', run.italic && 'doc-i', run.underline && 'doc-u', run.strike && 'doc-s', run.link && 'doc-link'].filter(Boolean).join(' ');
      const span = element('span', classes, run.text);
      if (run.link) span.title = run.link;
      parent.append(span);
    } else {
      parent.append(document.createTextNode(run.text ?? ''));
    }
  }
}

/**
 * One block as a DOM node.
 * @param {object} block a paragraph, table or page break from the block model (office-model.js)
 * @param {ReturnType<typeof createPictureStore>} pictures
 */
export function renderBlock(block, pictures) {
  if (block.type === 'pagebreak') {
    const rule = element('hr', 'doc-pagebreak');
    rule.setAttribute('aria-label', 'Page break');
    return rule;
  }
  if (block.type === 'table') {
    const wrap = element('div', 'doc-table-wrap');
    const table = element('table', 'doc-table');
    const body = element('tbody');
    for (const row of block.rows) {
      const line = element('tr');
      for (const cell of row.cells) {
        const td = element('td');
        if (cell.colSpan > 1) td.colSpan = cell.colSpan;
        if (cell.rowSpan > 1) td.rowSpan = cell.rowSpan;
        td.append(...cell.blocks.map((inner) => renderBlock(inner, pictures)));
        line.append(td);
      }
      body.append(line);
    }
    table.append(body);
    wrap.append(table);
    return wrap;
  }
  const heading = HEADING_TAGS[block.kind];
  const node = element(heading ?? 'p', `doc-p${block.kind === 'p' ? '' : ` doc-${block.kind}`}`);
  if (block.list === null) {
    renderRuns(node, block.runs, pictures);
    return node;
  }
  node.classList.add('doc-li');
  node.style.setProperty('--level', String(block.list.level));
  const text = element('span', 'doc-li-text');
  renderRuns(text, block.runs, pictures);
  node.append(element('span', 'doc-marker', block.list.label), text);
  return node;
}

/**
 * @param {{blocks: object[], cut: boolean, imagesSkipped: number}} model from readDocx() or readOdt()
 * @param {string} label what the document is, for screen readers
 * @returns {{element: HTMLElement, destroy: () => void}}
 */
export function createDocumentView(model, label) {
  const root = element('div', 'av-doc');
  const page = element('article', 'av-doc-page');
  page.tabIndex = 0;
  page.setAttribute('role', 'region');
  page.setAttribute('aria-label', label);
  root.append(element('p', 'av-hint av-doc-note', documentNote(model)), page);
  const pictures = createPictureStore();
  let timer = 0;

  if (model.blocks.length === 0) {
    page.append(element('p', 'av-status', 'This document has no text to show.'));
  } else {
    let at = 0;
    const slice = (count) => {
      const fragment = document.createDocumentFragment();
      for (const end = Math.min(model.blocks.length, at + count); at < end; at += 1) fragment.append(renderBlock(model.blocks[at], pictures));
      page.append(fragment);
      if (at < model.blocks.length) timer = window.setTimeout(() => slice(SLICE), 0);
    };
    slice(FIRST_SLICE);
  }

  return {
    element: root,
    destroy() {
      window.clearTimeout(timer);
      pictures.release();
    },
  };
}
