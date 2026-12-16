/**
 * Reads OpenDocument files for the preview: .ods spreadsheets as tables (the same result as the .xlsx reader, so the same table view
 * draws them), .odt text documents as the block model of office-model.js (the same one .docx uses), and .odp presentations as slides
 * (the same model .pptx uses). An OpenDocument file is a zip with a content.xml, read with the small zip reader and XML walker: no
 * library, no network, nothing run.
 *
 * Read: sheet names and cell text as displayed (repeated rows and columns are expanded within the limits), headings, paragraphs,
 * bold, italic, underline and strikethrough, links (as text), lists, tables, line breaks, pictures stored inside the file, slide
 * titles and text, and speaker notes. Not read: page layout, fonts, colours, headers and footers, footnotes, comments, tracked changes,
 * charts, formulas (only their shown result), and pictures linked from outside the file (never fetched). Encrypted files are refused.
 * DOM-free.
 */
import { PreviewError, TABLE_MAX_COLUMNS, TABLE_MAX_ROWS, XLSX_MAX_ENTRIES, capCell } from './table-model.js';
import { DOC_MAX_PARAGRAPHS, MAX_TABLE_DEPTH, OFFICE_MAX_XML_BYTES, OFFICE_ZIP_LIMITS, SHEET_MAX_XML_BYTES, SLIDE_IMAGE_LIMITS, SLIDE_MAX_COUNT, SLIDE_MAX_PARAGRAPHS, addText, cleanText, createImageLoader, dropEmptyParagraphs, listLabel, newParagraph, paragraphText, requireZip, resolveImages, resolvePart, safeLink, spanOf } from './office-model.js';
import { walkXml } from './xml-lite.js';
import { openZip } from './zip-read.js';

const MIME = {
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odt: 'application/vnd.oasis.opendocument.text',
  odp: 'application/vnd.oasis.opendocument.presentation',
};
const MANIFEST = 'META-INF/manifest.xml';
const MAX_SHEET_NAME = 100;
const MAX_STYLES = 20_000;
const MAX_STYLE_CHAIN = 8;
/** A run of spaces (text:s) and the most rows or columns one "repeated" attribute is believed. */
const MAX_SPACES = 100;
const MAX_REPEAT = 1_048_576;
const NUMBER_FORMATS = new Map([['1', 'decimal'], ['a', 'lowerLetter'], ['A', 'upperLetter'], ['i', 'lowerRoman'], ['I', 'upperRoman']]);
const HEADING = /^heading ?([1-9])/i;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const WHITESPACE = /[ \t\r\n]+/g;

/** Opens the zip and checks that it really is the OpenDocument type asked for, and not encrypted. @returns {Promise<{zip, content: string}>} */
async function openPackage(bytes, kind, maxContent) {
  requireZip(bytes, `.${kind}`, 'an older Office file');
  const zip = openZip(bytes, OFFICE_ZIP_LIMITS);
  const mimetype = zip.has('mimetype') ? (await zip.readText('mimetype')).trim() : '';
  if (mimetype !== MIME[kind] || !zip.has('content.xml')) throw new PreviewError(`This is not a valid .${kind} file.`);
  if (zip.has(MANIFEST) && zip.sizeOf(MANIFEST) <= OFFICE_MAX_XML_BYTES) {
    let encrypted = false;
    walkXml(await zip.readText(MANIFEST), {
      open(name) {
        if (name === 'encryption-data') encrypted = true;
        return !encrypted;
      },
    });
    if (encrypted) throw new PreviewError('This file is protected with a password, so it cannot be previewed. Download it to open it.');
  }
  if (zip.sizeOf('content.xml') > maxContent) throw new PreviewError('This file is too large to preview. Download it to open it.');
  return { zip, content: await zip.readText('content.xml') };
}

// ---------------------------------------------------------------- spreadsheets

/** The text a cell shows: its paragraphs, or when it has none, the value it stores. */
function cellText(cell) {
  if (cell.paragraphs.length > 0) return capCell(cleanText(cell.paragraphs.join('\n')));
  switch (cell.type) {
    case 'boolean': return cell.boolean === 'true' ? 'TRUE' : cell.boolean === 'false' ? 'FALSE' : '';
    case 'date': return cell.date.replace('T', ' ');
    case 'time': return /^PT(\d+)H(\d+)M(\d+)/.exec(cell.time)?.slice(1, 4).map((part) => part.padStart(2, '0')).join(':') ?? '';
    case 'string': return capCell(cleanText(cell.string));
    default: return cell.value;
  }
}

const repeatOf = (value) => {
  const count = Number.parseInt(value ?? '1', 10);
  return Number.isInteger(count) && count > 0 ? Math.min(count, MAX_REPEAT) : 1;
};

/** Reads every sheet of content.xml, each within the row and column limits. */
function readSheets(xml, { maxRows, maxColumns }) {
  const sheets = [];
  let depth = 0;
  let sheet = null;
  let row = null;
  let column = 0;
  let cell = null;
  let paragraph = null;
  let annotation = 0;

  walkXml(xml, {
    open(name, attributes) {
      if (name === 'table') {
        depth += 1;
        if (depth === 1) sheet = { name: (attributes['name'] ?? '').slice(0, MAX_SHEET_NAME), hidden: attributes['display'] === 'false', rows: [], rowIndex: 0, widest: 0, rowsCut: false, columnsCut: false, done: false };
        return sheets.length < XLSX_MAX_ENTRIES;
      }
      if (depth !== 1 || sheet === null || sheet.done) return undefined;
      if (annotation > 0) {
        if (name === 'annotation') annotation += 1;
        return undefined;
      }
      switch (name) {
        case 'annotation': annotation = 1; break;
        case 'table-row': row = { cells: [], repeat: repeatOf(attributes['number-rows-repeated']) }; column = 0; break;
        case 'table-cell': case 'covered-table-cell': {
          if (row === null) break;
          cell = { repeat: repeatOf(attributes['number-columns-repeated']), covered: name === 'covered-table-cell', type: attributes['value-type'] ?? '', value: attributes['value'] ?? '', boolean: attributes['boolean-value'] ?? '', date: attributes['date-value'] ?? '', time: attributes['time-value'] ?? '', string: attributes['string-value'] ?? '', paragraphs: [] };
          break;
        }
        case 'p': if (cell !== null) paragraph = ''; break;
        case 's': if (paragraph !== null) paragraph += ' '.repeat(Math.min(repeatOf(attributes['c']), MAX_SPACES)); break;
        case 'tab': if (paragraph !== null) paragraph += '\t'; break;
        case 'line-break': if (paragraph !== null) paragraph += '\n'; break;
        default: break;
      }
      return undefined;
    },
    text(text) {
      if (paragraph !== null && annotation === 0 && paragraph.length < 4096) paragraph += text.replace(WHITESPACE, ' ');
    },
    close(name) {
      if (name === 'table') {
        depth -= 1;
        if (depth === 0 && sheet !== null) {
          const shared = new Map();
          const lines = sheet.rows.length === 0 ? [] : Array.from(sheet.rows, (source) => {
            const cells = source ?? [];
            if (!shared.has(cells)) shared.set(cells, Array.from({ length: sheet.widest }, (_unused, at) => cells[at] ?? ''));
            return shared.get(cells);
          });
          sheets.push({ name: sheet.name, hidden: sheet.hidden, data: { rows: lines, columnCount: sheet.widest, rowsCut: sheet.rowsCut, columnsCut: sheet.columnsCut } });
          sheet = null;
        }
        return undefined;
      }
      if (depth !== 1 || sheet === null || sheet.done) return undefined;
      if (annotation > 0) {
        if (name === 'annotation') annotation -= 1;
        return undefined;
      }
      switch (name) {
        case 'p': if (cell !== null && paragraph !== null) cell.paragraphs.push(paragraph); paragraph = null; break;
        case 'table-cell': case 'covered-table-cell': {
          if (cell === null || row === null) break;
          const text = cell.covered ? '' : cellText(cell);
          if (text !== '') {
            for (let at = 0; at < cell.repeat; at += 1) {
              if (column + at >= maxColumns) {
                sheet.columnsCut = true;
                break;
              }
              row.cells[column + at] = text;
              if (column + at + 1 > sheet.widest) sheet.widest = column + at + 1;
            }
          }
          column += cell.repeat;
          cell = null;
          break;
        }
        case 'table-row': {
          if (row === null) break;
          if (row.cells.length > 0) {
            for (let at = 0; at < row.repeat; at += 1) {
              if (sheet.rowIndex + at >= maxRows) {
                sheet.rowsCut = true;
                sheet.done = true;
                break;
              }
              sheet.rows[sheet.rowIndex + at] = row.cells;
            }
          }
          sheet.rowIndex += row.repeat;
          row = null;
          break;
        }
        default: break;
      }
      return undefined;
    },
  });
  return sheets;
}

/**
 * Opens an .ods spreadsheet. Throws PreviewError (with a message fit to show) for anything that is not a readable one within the limits.
 * @param {Uint8Array} bytes
 * @returns {Promise<{sheets: {name: string}[], readSheet: (index: number) => Promise<{rows: string[][], columnCount: number, rowsCut: boolean, columnsCut: boolean}>}>}
 */
export async function openOds(bytes, limits = { maxRows: TABLE_MAX_ROWS, maxColumns: TABLE_MAX_COLUMNS }) {
  const { content } = await openPackage(bytes, 'ods', SHEET_MAX_XML_BYTES);
  const found = readSheets(content, limits);
  const visible = found.filter((sheet) => !sheet.hidden);
  const sheets = visible.length > 0 ? visible : found;
  if (sheets.length === 0) throw new PreviewError('This spreadsheet has no sheets to show.');
  return {
    sheets: sheets.map((sheet) => ({ name: sheet.name })),
    readSheet(index) {
      const sheet = sheets[index];
      return sheet === undefined ? Promise.reject(new PreviewError('That sheet is not in the file.')) : Promise.resolve(sheet.data);
    },
  };
}

// ---------------------------------------------------------------- text and slides

/** Character formatting and list styles by name, from the styles of a document (the named ones and the automatic ones). */
function createStyles() {
  const named = new Map();
  const lists = new Map();
  return {
    lists,
    /** Reads the styles out of one XML part. Stops at the document body. */
    collect(xml) {
      let style = null;
      let list = null;
      walkXml(xml, {
        open(name, attributes) {
          if (name === 'body') return false;
          if (name === 'style' && attributes['name'] !== undefined) {
            style = { name: attributes['name'], parent: attributes['parent-style-name'] ?? '', bold: undefined, italic: undefined, underline: undefined, strike: undefined, breakBefore: false };
          } else if (name === 'text-properties' && style !== null) {
            const weight = attributes['font-weight'];
            if (weight !== undefined) style.bold = weight === 'bold' || Number(weight) >= 600;
            if (attributes['font-style'] !== undefined) style.italic = attributes['font-style'] !== 'normal';
            if (attributes['text-underline-style'] !== undefined) style.underline = attributes['text-underline-style'] !== 'none';
            if (attributes['text-line-through-style'] !== undefined) style.strike = attributes['text-line-through-style'] !== 'none';
          } else if (name === 'paragraph-properties' && style !== null) {
            style.breakBefore = attributes['break-before'] === 'page';
          } else if (name === 'list-style' && attributes['name'] !== undefined) {
            list = new Map();
            lists.set(attributes['name'], list);
          } else if ((name === 'list-level-style-number' || name === 'list-level-style-bullet' || name === 'list-level-style-image') && list !== null) {
            list.set(Number(attributes['level']), { ordered: name === 'list-level-style-number', format: NUMBER_FORMATS.get(attributes['num-format'] ?? '1') ?? 'decimal' });
          }
          return named.size + lists.size < MAX_STYLES;
        },
        close(name) {
          if (name === 'list-style') list = null;
          if (name === 'style' && style !== null) {
            named.set(style.name, style);
            style = null;
          }
        },
      });
    },
    /** What a style name stands for, with the parents it is based on filled in (at most 8 steps). */
    resolve(styleName) {
      const resolved = { kind: null, bold: false, italic: false, underline: false, strike: false, breakBefore: false };
      const seen = new Set();
      const keys = ['bold', 'italic', 'underline', 'strike'];
      const found = { bold: undefined, italic: undefined, underline: undefined, strike: undefined };
      let name = styleName ?? '';
      for (let depth = 0; name !== '' && depth < MAX_STYLE_CHAIN && !seen.has(name); depth += 1) {
        seen.add(name);
        // The kind comes from the name itself, so "Title" and "Heading 1" count even when the style is defined in a part that is not read.
        const plain = name.replaceAll('_20_', ' ');
        const heading = HEADING.exec(plain);
        resolved.kind ??= heading === null ? (plain === 'Title' ? 'title' : plain === 'Subtitle' ? 'h2' : null) : `h${Math.min(6, Number(heading[1]))}`;
        const step = named.get(name);
        if (step === undefined) break;
        for (const key of keys) found[key] ??= step[key];
        resolved.breakBefore ||= step.breakBefore;
        name = step.parent;
      }
      for (const key of keys) resolved[key] = found[key] === true;
      return resolved;
    },
  };
}

/**
 * Builds blocks out of the text elements of an OpenDocument part. The callers walk the XML and pass every event along; the builder
 * knows paragraphs, headings, spans, links, line breaks, lists, tables (when asked), pictures, and leaves out comments, footnotes and
 * tracked changes. Where the blocks go is set with setTarget(), which is how a slide builder files text under a title or the notes.
 */
function createTextBuilder({ styles, tables, textBoxes, maxParagraphs }) {
  let target = [];
  let count = 0;
  let cut = false;
  let paragraph = null;
  let formats = [];
  let forceKind = null;
  let skip = 0;
  let breakBefore = false;
  let lastImage = null;
  let altCapture = null;
  let ignoredTables = 0;
  const listFrames = [];
  const tableFrames = [];
  const images = [];

  const top = () => formats[formats.length - 1] ?? {};
  const finish = () => {
    if (paragraph !== null && paragraph.runs.length > 0) {
      if (breakBefore) target.push({ type: 'pagebreak' });
      target.push(paragraph);
      count += 1;
    }
    paragraph = null;
    formats = [];
    breakBefore = false;
  };
  const addImage = (href) => {
    // A picture that is linked from outside, or not named, is never fetched: it goes through as a path of nothing, which counts it as not shown.
    const run = { image: null };
    const holder = paragraph ?? newParagraph();
    holder.runs.push(run);
    if (paragraph === null) target.push(holder);
    lastImage = { run, paragraph: holder, path: SCHEME.test(href) || href === '' ? null : resolvePart('', href), alt: '', width: 0 };
    images.push(lastImage);
  };

  return {
    get cut() {
      return cut;
    },
    images,
    /** Starts a new count of paragraphs and clears the "too many" mark, for the next slide. */
    reset() {
      count = 0;
      cut = false;
    },
    setTarget(blocks, kind = null) {
      finish();
      target = blocks;
      forceKind = kind;
    },
    open(name, attributes) {
      if (skip > 0) {
        skip += 1;
        return;
      }
      switch (name) {
        case 'annotation': case 'note': case 'tracked-changes': skip = 1; return;
        case 'text-box': if (!textBoxes) skip = 1; return;
        case 'h': case 'p': {
          finish();
          if (count >= maxParagraphs) {
            cut = true;
            return;
          }
          const style = styles.resolve(attributes['style-name']);
          const heading = name === 'h' ? `h${Math.min(6, Math.max(1, Number.parseInt(attributes['outline-level'] ?? '1', 10) || 1))}` : null;
          paragraph = newParagraph(forceKind ?? heading ?? style.kind ?? 'p');
          formats = [{ bold: style.bold, italic: style.italic, underline: style.underline, strike: style.strike, link: '' }];
          breakBefore = style.breakBefore;
          const frame = listFrames[listFrames.length - 1];
          if (frame !== undefined) {
            paragraph.list = { ordered: frame.ordered, level: frame.level, label: frame.labelled ? '' : listLabel(frame.ordered, frame.level, frame.counter, frame.format) };
            frame.labelled = true;
          }
          return;
        }
        case 'span': {
          const style = styles.resolve(attributes['style-name']);
          formats.push({ ...top(), bold: top().bold || style.bold, italic: top().italic || style.italic, underline: top().underline || style.underline, strike: top().strike || style.strike });
          return;
        }
        case 'a': formats.push({ ...top(), link: safeLink(attributes['href']) }); return;
        case 'line-break': paragraph?.runs.push({ lineBreak: true }); return;
        case 'tab': if (paragraph !== null) addText(paragraph, '\t', top()); return;
        case 's': if (paragraph !== null) addText(paragraph, ' '.repeat(Math.min(repeatOf(attributes['c']), MAX_SPACES)), top()); return;
        case 'list': {
          const parent = listFrames[listFrames.length - 1];
          const styleName = attributes['style-name'] ?? parent?.styleName ?? '';
          const level = listFrames.length;
          const definition = styles.lists.get(styleName)?.get(level + 1);
          listFrames.push({ styleName, level, ordered: definition?.ordered ?? false, format: definition?.format ?? 'decimal', counter: 0, labelled: false });
          return;
        }
        case 'list-item': case 'list-header': {
          const frame = listFrames[listFrames.length - 1];
          if (frame !== undefined) {
            frame.counter += 1;
            frame.labelled = false;
          }
          return;
        }
        case 'frame': lastImage = null; return;
        case 'image': addImage(attributes['href'] ?? ''); return;
        case 'title': case 'desc': altCapture = lastImage; return;
        case 'table': {
          if (!tables) return;
          if (ignoredTables > 0 || tableFrames.length >= MAX_TABLE_DEPTH) {
            ignoredTables += 1;
            return;
          }
          finish();
          const table = { type: 'table', rows: [] };
          target.push(table);
          tableFrames.push({ table, outer: target, row: null });
          return;
        }
        case 'table-row': {
          const frame = tableFrames[tableFrames.length - 1];
          if (tables && ignoredTables === 0 && frame !== undefined) {
            frame.row = { cells: [] };
            frame.table.rows.push(frame.row);
          }
          return;
        }
        case 'table-cell': case 'covered-table-cell': {
          const frame = tableFrames[tableFrames.length - 1];
          if (!tables || ignoredTables > 0 || frame === undefined || frame.row === null) return;
          finish();
          const cell = { colSpan: spanOf(attributes['number-columns-spanned']), rowSpan: spanOf(attributes['number-rows-spanned']), blocks: [] };
          if (name === 'table-cell') frame.row.cells.push(cell);
          target = cell.blocks;
          return;
        }
        default: return;
      }
    },
    text(text) {
      if (skip > 0) return;
      if (altCapture !== null) altCapture.alt = (altCapture.alt + text).slice(0, 200);
      else if (paragraph !== null) addText(paragraph, text.replace(WHITESPACE, ' '), top());
    },
    close(name) {
      if (skip > 0) {
        skip -= 1;
        return;
      }
      switch (name) {
        case 'h': case 'p': finish(); break;
        case 'span': case 'a': if (formats.length > 1) formats.pop(); break;
        case 'list': listFrames.pop(); break;
        case 'title': case 'desc': altCapture = null; break;
        case 'table-cell': case 'covered-table-cell': {
          const frame = tableFrames[tableFrames.length - 1];
          if (tables && ignoredTables === 0 && frame !== undefined) {
            finish();
            target = frame.outer;
          }
          break;
        }
        case 'table': {
          if (!tables) break;
          if (ignoredTables > 0) {
            ignoredTables -= 1;
          } else if (tableFrames.length > 0) {
            finish();
            target = tableFrames.pop().outer;
          }
          break;
        }
        default: break;
      }
    },
    /** Finishes the paragraph in hand, at the end of a part. */
    end: finish,
  };
}

async function readStyleParts(zip, content) {
  const styles = createStyles();
  if (zip.has('styles.xml') && zip.sizeOf('styles.xml') <= OFFICE_MAX_XML_BYTES) styles.collect(await zip.readText('styles.xml'));
  styles.collect(content);
  return styles;
}

/**
 * Reads an .odt text document into blocks.
 * @param {Uint8Array} bytes
 * @returns {Promise<{blocks: object[], cut: boolean, imagesSkipped: number}>}
 */
export async function readOdt(bytes) {
  const { zip, content } = await openPackage(bytes, 'odt', OFFICE_MAX_XML_BYTES);
  const builder = createTextBuilder({ styles: await readStyleParts(zip, content), tables: true, textBoxes: false, maxParagraphs: DOC_MAX_PARAGRAPHS });
  const blocks = [];
  builder.setTarget(blocks);
  walkXml(content, {
    open: (name, attributes) => {
      builder.open(name, attributes);
      return !builder.cut;
    },
    close: (name) => builder.close(name),
    text: (text) => builder.text(text),
  });
  builder.end();
  const loader = createImageLoader(zip);
  await resolveImages(builder.images, new Map(), loader);
  return { blocks: dropEmptyParagraphs(blocks), cut: builder.cut, imagesSkipped: loader.skipped };
}

/**
 * Opens an .odp presentation. The slides are read in one pass over content.xml; their pictures are loaded when a slide is asked for.
 * @param {Uint8Array} bytes
 * @returns {Promise<{count: number, slidesCut: boolean, readSlide: (index: number) => Promise<{title: string, blocks: object[], notes: object[], cut: boolean, imagesSkipped: number}>}>}
 */
export async function openOdp(bytes) {
  const { zip, content } = await openPackage(bytes, 'odp', OFFICE_MAX_XML_BYTES);
  const builder = createTextBuilder({ styles: await readStyleParts(zip, content), tables: false, textBoxes: true, maxParagraphs: SLIDE_MAX_PARAGRAPHS });
  const slides = [];
  let slide = null;
  let inNotes = false;
  let slidesCut = false;

  walkXml(content, {
    open(name, attributes) {
      if (name === 'page') {
        if (slides.length >= SLIDE_MAX_COUNT) {
          slidesCut = true;
          return false;
        }
        slide = { titles: [], blocks: [], notes: [], cut: false, images: [] };
        slides.push(slide);
        builder.reset();
        builder.setTarget(slide.blocks);
      } else if (slide !== null && name === 'notes') {
        inNotes = true;
        builder.setTarget(slide.notes);
      } else if (slide !== null && name === 'frame') {
        const role = attributes['class'];
        if (inNotes) builder.setTarget(role === 'notes' ? slide.notes : [], null);
        else if (role === 'title') builder.setTarget(slide.titles, 'title');
        else builder.setTarget(slide.blocks);
      }
      builder.open(name, attributes);
      return undefined;
    },
    close(name) {
      builder.close(name);
      if (slide === null) return;
      if (name === 'frame') {
        builder.setTarget(inNotes ? [] : slide.blocks);
      } else if (name === 'notes') {
        inNotes = false;
        builder.setTarget(slide.blocks);
      } else if (name === 'page') {
        slide.cut = builder.cut;
        slide.images = builder.images.splice(0);
        builder.setTarget([]);
        slide = null;
      }
    },
    text: (text) => builder.text(text),
  });
  builder.end();
  if (slides.length === 0) throw new PreviewError('This presentation has no slides to show.');

  return {
    count: slides.length,
    slidesCut,
    async readSlide(index) {
      if (slides[index] === undefined) throw new PreviewError('That slide is not in the file.');
      // A copy, so the pictures loaded for it are not kept inside the presentation once the viewer lets go of the slide.
      const found = structuredClone(slides[index]);
      // A fresh archive for every slide, so the unpacking budget is for this slide alone and not for everything looked at so far.
      const loader = createImageLoader(openZip(bytes, OFFICE_ZIP_LIMITS), SLIDE_IMAGE_LIMITS);
      await resolveImages(found.images, new Map(), loader);
      const titles = dropEmptyParagraphs(found.titles);
      const title = titles.map((block) => (block.type === 'p' ? paragraphText(block) : '')).join(' ');
      return { title, blocks: dropEmptyParagraphs([...titles, ...found.blocks]), notes: dropEmptyParagraphs(found.notes), cut: found.cut, imagesSkipped: loader.skipped };
    },
  };
}
