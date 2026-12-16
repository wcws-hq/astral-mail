/**
 * Reads a .docx into the block model of office-model.js for the preview: headings, paragraphs with bold, italic, underline and
 * strikethrough, bullet and numbered lists, tables (merged cells included), line and page breaks, links (as text only) and
 * pictures. A .docx is a zip, so this uses the small zip reader and the minimal XML walker: no library, no network, nothing run.
 *
 * Not read: headers, footers, footnotes, text boxes, comments, tracked deletions, fonts, colours, sizes, page layout, fields and
 * charts. A picture linked from outside the file is never fetched; only pictures stored inside it are shown. DOM-free.
 */
import { PreviewError } from './table-model.js';
import { DOC_MAX_PARAGRAPHS, MAX_TABLE_DEPTH, OFFICE_MAX_XML_BYTES, OFFICE_ZIP_LIMITS, addText, createImageLoader, dropEmptyParagraphs, listLabel, mainPartOf, newParagraph, readRelationships, requireZip, resolveImages, safeLink, spanOf } from './office-model.js';
import { walkXml } from './xml-lite.js';
import { openZip } from './zip-read.js';

const MAIN_PART = 'word/document.xml';
const MAX_STYLES = 5000;
const MAX_NUMBERINGS = 5000;
const MAX_STYLE_CHAIN = 8;
const EMU_PER_PIXEL = 9525;
const MAX_PICTURE_WIDTH = 4000;
const HEADING = /^heading\s*([1-9])$/i;

const isOn = (value) => value === undefined || !['0', 'false', 'off', 'none'].includes(value);

/** Heading kind of a style: 'h1'..'h6', 'title', or null. */
function kindOfStyle(id, name) {
  const heading = HEADING.exec(name) ?? HEADING.exec(id);
  if (heading !== null) return `h${Math.min(6, Number(heading[1]))}`;
  const lower = name.toLowerCase();
  if (lower === 'title') return 'title';
  return lower === 'subtitle' ? 'h2' : null;
}

/** word/styles.xml: for each style its heading kind, character formatting and list, with what it is based on. */
async function readStyles(zip, path) {
  const styles = new Map();
  if (path === null || !zip.has(path) || zip.sizeOf(path) > OFFICE_MAX_XML_BYTES) return styles;
  let current = null;
  let inParagraphProps = false;
  let inRunProps = false;
  walkXml(await zip.readText(path), {
    open(name, attributes) {
      const value = attributes['val'];
      if (name === 'style') {
        current = { id: attributes['styleId'] ?? '', name: '', basedOn: '', bold: undefined, italic: undefined, underline: undefined, strike: undefined, numId: undefined, ilvl: undefined };
      } else if (current === null) {
        return styles.size < MAX_STYLES;
      } else if (name === 'name') {
        current.name = value ?? '';
      } else if (name === 'basedOn') {
        current.basedOn = value ?? '';
      } else if (name === 'pPr') {
        inParagraphProps = true;
      } else if (name === 'rPr') {
        inRunProps = true;
      } else if (name === 'numId' && inParagraphProps) {
        current.numId = value;
      } else if (name === 'ilvl' && inParagraphProps) {
        current.ilvl = Number(value);
      } else if (inRunProps && !inParagraphProps) {
        if (name === 'b') current.bold = isOn(value);
        else if (name === 'i') current.italic = isOn(value);
        else if (name === 'u') current.underline = isOn(value);
        else if (name === 'strike' || name === 'dstrike') current.strike = isOn(value);
      }
      return undefined;
    },
    close(name) {
      if (name === 'style' && current !== null) {
        if (current.id !== '') styles.set(current.id, current);
        current = null;
      } else if (name === 'pPr') {
        inParagraphProps = false;
      } else if (name === 'rPr') {
        inRunProps = false;
      }
    },
  });
  return styles;
}

/** A style with what it is based on filled in: the first value found going up the chain, at most 8 steps (a loop of styles ends there). */
function resolveStyle(styles, id) {
  const resolved = { kind: null, bold: undefined, italic: undefined, underline: undefined, strike: undefined, numId: undefined, ilvl: undefined };
  const seen = new Set();
  let step = styles.get(id);
  for (let depth = 0; step !== undefined && depth < MAX_STYLE_CHAIN && !seen.has(step.id); depth += 1) {
    seen.add(step.id);
    resolved.kind ??= kindOfStyle(step.id, step.name);
    for (const key of ['bold', 'italic', 'underline', 'strike']) resolved[key] ??= step[key];
    resolved.numId ??= step.numId;
    resolved.ilvl ??= step.ilvl;
    step = styles.get(step.basedOn);
  }
  for (const key of ['bold', 'italic', 'underline', 'strike']) resolved[key] = resolved[key] === true;
  return resolved;
}

/** word/numbering.xml: which list ids are bullets and which are numbered, and each level's number format and start. */
async function readNumbering(zip, path) {
  const numbering = { abstracts: new Map(), nums: new Map() };
  if (path === null || !zip.has(path) || zip.sizeOf(path) > OFFICE_MAX_XML_BYTES) return numbering;
  let abstract = null;
  let level = null;
  let numId = null;
  walkXml(await zip.readText(path), {
    open(name, attributes) {
      const value = attributes['val'];
      if (name === 'abstractNum') {
        abstract = { id: attributes['abstractNumId'] ?? '', levels: new Map() };
      } else if (name === 'lvl' && abstract !== null) {
        level = { ilvl: Number(attributes['ilvl'] ?? 0), format: 'decimal', start: 1 };
      } else if (name === 'numFmt' && level !== null) {
        level.format = value ?? 'decimal';
      } else if (name === 'start' && level !== null && Number.isInteger(Number(value))) {
        level.start = Number(value);
      } else if (name === 'num' && abstract === null) {
        numId = attributes['numId'] ?? '';
      } else if (name === 'abstractNumId' && numId !== null) {
        numbering.nums.set(numId, value ?? '');
      }
      return numbering.abstracts.size + numbering.nums.size < MAX_NUMBERINGS;
    },
    close(name) {
      if (name === 'lvl' && level !== null && abstract !== null) {
        abstract.levels.set(level.ilvl, level);
        level = null;
      } else if (name === 'abstractNum' && abstract !== null) {
        numbering.abstracts.set(abstract.id, abstract);
        abstract = null;
      } else if (name === 'num') {
        numId = null;
      }
    },
  });
  return numbering;
}

/** Counts list items per list id and level, the way Word does: a level starts again when a shallower one comes. */
function createNumberer(numbering) {
  const counters = new Map();
  return (numId, ilvl) => {
    const level = Math.min(Math.max(Number.isInteger(ilvl) ? ilvl : 0, 0), 8);
    const definition = numbering.abstracts.get(numbering.nums.get(numId) ?? '')?.levels.get(level);
    const format = definition?.format ?? 'decimal';
    const ordered = definition !== undefined && format !== 'bullet' && format !== 'none';
    const counter = counters.get(numId) ?? [];
    counters.set(numId, counter);
    counter.length = level + 1;
    counter[level] = (counter[level] ?? (definition?.start ?? 1) - 1) + 1;
    return { ordered, level, label: listLabel(ordered, level, counter[level], format) };
  };
}

/**
 * Walks word/document.xml. The tree of blocks is built as the file is read, so stopping at the paragraph limit leaves a whole tree.
 * @returns {{blocks: object[], images: {run: object, paragraph: object, id: string, alt: string, width: number}[], cut: boolean}}
 */
function readBody(xml, { styles, numbering, relationships }) {
  const blocks = [];
  const images = [];
  const numberer = createNumberer(numbering);
  const frames = [{ blocks }];
  let paragraphs = 0;
  let cut = false;
  let paragraph = null;
  let direct = null;
  let style = null;
  let run = null;
  let inParagraphProps = false;
  let inRunProps = false;
  let inText = false;
  let hidden = 0;
  let inDrawing = 0;
  let link = '';
  let drawing = { alt: '', width: 0 };
  let ignoredTables = 0;

  const container = () => frames[frames.length - 1].blocks;
  const startParagraph = () => {
    paragraph = newParagraph();
    paragraphs += 1;
    container().push(paragraph);
  };
  const formatOf = () => ({ ...style, ...run, link });
  const addImage = (id, alt, width) => {
    if (paragraph === null || id === undefined) return;
    const picture = { image: null };
    paragraph.runs.push(picture);
    images.push({ run: picture, paragraph, id, alt, width });
  };

  const attachCell = (frame) => {
    if (frame.attached) return;
    frame.attached = true;
    const { cell, row } = frame;
    const gridColumn = row.column;
    row.column += cell.colSpan;
    if (frame.vertical === 'continue') {
      const above = row.open.get(gridColumn);
      if (above !== undefined) above.rowSpan += 1;
      frame.blocks = [];
      return;
    }
    if (frame.vertical === 'restart') row.open.set(gridColumn, cell);
    else row.open.delete(gridColumn);
    row.element.cells.push(cell);
  };

  walkXml(xml, {
    open(name, attributes) {
      const value = attributes['val'];
      if (hidden > 0) {
        if (name === 'Fallback' || name === 'txbxContent') hidden += 1;
        return undefined;
      }
      switch (name) {
        case 'Fallback': case 'txbxContent': hidden += 1; return undefined;
        case 'drawing': case 'pict': inDrawing += 1; drawing = { alt: '', width: 0 }; return undefined;
        case 'docPr': drawing.alt = attributes['descr'] || attributes['title'] || ''; return undefined;
        case 'extent': {
          const width = Math.round(Number(attributes['cx']) / EMU_PER_PIXEL);
          drawing.width = Number.isFinite(width) ? Math.min(MAX_PICTURE_WIDTH, Math.max(0, width)) : 0;
          return undefined;
        }
        case 'blip': addImage(attributes['embed'], drawing.alt, drawing.width); return undefined;
        case 'imagedata': addImage(attributes['id'], attributes['title'] || drawing.alt, 0); return undefined;
        default: break;
      }
      if (inDrawing > 0) return undefined;
      switch (name) {
        case 'tbl': {
          if (ignoredTables > 0 || frames.filter((frame) => frame.table !== undefined).length >= MAX_TABLE_DEPTH) {
            ignoredTables += 1;
            return undefined;
          }
          const table = { type: 'table', rows: [] };
          container().push(table);
          frames.push({ blocks: container(), table, open: new Map() });
          return undefined;
        }
        case 'tr': {
          const tableFrame = frames[frames.length - 1];
          if (ignoredTables > 0 || tableFrame.table === undefined) return undefined;
          if (paragraphs >= DOC_MAX_PARAGRAPHS) {
            cut = true;
            return false;
          }
          const element = { cells: [] };
          tableFrame.table.rows.push(element);
          frames.push({ blocks: container(), row: { element, column: 0, open: tableFrame.open } });
          return undefined;
        }
        case 'tc': {
          const rowFrame = frames[frames.length - 1];
          if (ignoredTables > 0 || rowFrame.row === undefined) return undefined;
          const cell = { colSpan: 1, rowSpan: 1, blocks: [] };
          frames.push({ blocks: cell.blocks, cell, row: rowFrame.row, attached: false, vertical: '' });
          return undefined;
        }
        case 'gridSpan': {
          const frame = frames[frames.length - 1];
          if (frame.cell !== undefined) frame.cell.colSpan = spanOf(value);
          return undefined;
        }
        case 'vMerge': {
          const frame = frames[frames.length - 1];
          if (frame.cell !== undefined) frame.vertical = value === 'restart' ? 'restart' : 'continue';
          return undefined;
        }
        case 'p': {
          const frame = frames[frames.length - 1];
          if (frame.cell !== undefined) attachCell(frame);
          if (paragraphs >= DOC_MAX_PARAGRAPHS) {
            cut = true;
            return false;
          }
          startParagraph();
          direct = null;
          style = null;
          return undefined;
        }
        case 'pPr': inParagraphProps = paragraph !== null; return undefined;
        case 'pStyle': {
          if (!inParagraphProps || paragraph === null) return undefined;
          const resolved = resolveStyle(styles, value ?? '');
          if (resolved.kind !== null) paragraph.kind = resolved.kind;
          style = resolved;
          direct = { numId: resolved.numId, ilvl: resolved.ilvl };
          return undefined;
        }
        case 'numId': if (inParagraphProps) direct = { numId: value, ilvl: direct?.ilvl }; return undefined;
        case 'ilvl': if (inParagraphProps) direct = { numId: direct?.numId, ilvl: Number(value) }; return undefined;
        case 'pageBreakBefore': {
          if (inParagraphProps && paragraph !== null && isOn(value)) {
            const blocksHere = container();
            blocksHere.splice(blocksHere.indexOf(paragraph), 0, { type: 'pagebreak' });
          }
          return undefined;
        }
        case 'hyperlink': link = attributes['id'] === undefined ? '' : safeLink(relationships.get(attributes['id'])?.target ?? ''); return undefined;
        case 'r': run = { bold: style?.bold ?? false, italic: style?.italic ?? false, underline: style?.underline ?? false, strike: style?.strike ?? false }; return undefined;
        case 'rPr': inRunProps = true; return undefined;
        default: break;
      }
      if (inRunProps && run !== null && !inParagraphProps) {
        switch (name) {
          case 'b': run.bold = isOn(value); break;
          case 'i': run.italic = isOn(value); break;
          case 'u': run.underline = isOn(value); break;
          case 'strike': case 'dstrike': run.strike = isOn(value); break;
          case 'vanish': run.hidden = isOn(value); break;
          case 'rStyle': {
            const resolved = resolveStyle(styles, value ?? '');
            for (const key of ['bold', 'italic', 'underline', 'strike']) if (resolved[key]) run[key] = true;
            break;
          }
          default: break;
        }
        return undefined;
      }
      if (run === null || paragraph === null || run.hidden) return undefined;
      switch (name) {
        case 't': inText = true; break;
        case 'tab': addText(paragraph, '\t', formatOf()); break;
        case 'noBreakHyphen': addText(paragraph, '\u2011', formatOf()); break;
        case 'cr': paragraph.runs.push({ lineBreak: true }); break;
        case 'br': {
          if (attributes['type'] !== 'page') {
            paragraph.runs.push({ lineBreak: true });
            break;
          }
          const here = container();
          if (paragraph.runs.length === 0 && here[here.length - 1] === paragraph) {
            here.pop();
            paragraphs -= 1;
          }
          here.push({ type: 'pagebreak' });
          if (paragraphs >= DOC_MAX_PARAGRAPHS) {
            cut = true;
            return false;
          }
          startParagraph();
          break;
        }
        default: break;
      }
      return undefined;
    },
    text(text) {
      if (inText && inDrawing === 0 && hidden === 0 && paragraph !== null && run !== null && !run.hidden) addText(paragraph, text, formatOf());
    },
    close(name) {
      if (hidden > 0) {
        if (name === 'Fallback' || name === 'txbxContent') hidden -= 1;
        return undefined;
      }
      if (name === 'drawing' || name === 'pict') {
        inDrawing = Math.max(0, inDrawing - 1);
        return undefined;
      }
      if (inDrawing > 0) return undefined;
      switch (name) {
        case 't': inText = false; break;
        case 'r': run = null; break;
        case 'rPr': inRunProps = false; break;
        case 'hyperlink': link = ''; break;
        case 'pPr': {
          inParagraphProps = false;
          if (paragraph !== null && direct?.numId !== undefined && direct.numId !== '0') paragraph.list = numberer(direct.numId, direct.ilvl);
          break;
        }
        case 'p': {
          if (paragraph !== null && paragraph.runs.length === 0) {
            const here = container();
            if (here[here.length - 1] === paragraph) here.pop();
            paragraphs -= 1;
          }
          paragraph = null;
          style = null;
          direct = null;
          run = null;
          break;
        }
        case 'tc': {
          if (ignoredTables > 0) break;
          const frame = frames[frames.length - 1];
          if (frame.cell !== undefined) {
            attachCell(frame);
            frames.pop();
          }
          break;
        }
        case 'tr': {
          if (ignoredTables > 0) break;
          if (frames[frames.length - 1].row !== undefined) frames.pop();
          break;
        }
        case 'tbl': {
          if (ignoredTables > 0) {
            ignoredTables -= 1;
            break;
          }
          if (frames[frames.length - 1].table !== undefined) frames.pop();
          break;
        }
        default: break;
      }
      return undefined;
    },
  });
  return { blocks, images, cut };
}

/**
 * Reads a .docx. Throws PreviewError (with a message fit to show) for anything that is not a readable .docx within the limits.
 * @param {Uint8Array} bytes
 * @returns {Promise<{blocks: object[], cut: boolean, imagesSkipped: number}>}
 */
export async function readDocx(bytes) {
  requireZip(bytes, '.docx', 'an older Word file');
  const zip = openZip(bytes, OFFICE_ZIP_LIMITS);
  const mainPart = await mainPartOf(zip, MAIN_PART);
  if (!zip.has(mainPart)) throw new PreviewError('This is not a valid .docx file.');
  if (zip.sizeOf(mainPart) > OFFICE_MAX_XML_BYTES) throw new PreviewError('This document is too large to preview. Download it to open it.');
  const relationships = await readRelationships(zip, mainPart);
  const partOf = (type) => [...relationships.values()].find((entry) => entry.type === type && !entry.external)?.target ?? null;
  const styles = await readStyles(zip, partOf('styles'));
  const numbering = await readNumbering(zip, partOf('numbering'));
  const body = readBody(await zip.readText(mainPart), { styles, numbering, relationships });
  const loader = createImageLoader(zip);
  await resolveImages(body.images, relationships, loader);
  return { blocks: dropEmptyParagraphs(body.blocks), cut: body.cut, imagesSkipped: loader.skipped };
}
