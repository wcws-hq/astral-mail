/**
 * Reads a .pptx for the slide preview: the slides in their order, each one's title and text in reading order (the title first, then the
 * other shapes in the order the file lists them), bullet and numbered paragraphs, tables, pictures stored inside the file, and the speaker
 * notes. A .pptx is a zip of XML parts, read with the small zip reader and XML walker: no library, no network, nothing run.
 *
 * Slides are read one at a time, when asked for, so a big deck opens at once. Not read: layouts and masters, backgrounds, positions and
 * sizes, fonts, colours, animations, charts, SmartArt, and pictures linked from outside the file (those are never fetched). DOM-free.
 */
import { PreviewError } from './table-model.js';
import { OFFICE_MAX_XML_BYTES, OFFICE_ZIP_LIMITS, SLIDE_MAX_COUNT, SLIDE_IMAGE_LIMITS, SLIDE_MAX_PARAGRAPHS, addText, createImageLoader, dropEmptyParagraphs, listLabel, mainPartOf, newParagraph, paragraphText, readRelationships, requireZip, resolveImages, safeLink, spanOf } from './office-model.js';
import { walkXml } from './xml-lite.js';
import { openZip } from './zip-read.js';

const MAIN_PART = 'ppt/presentation.xml';
/** Placeholders that hold what repeats on every slide, not the slide's own content. */
const REPEATED = new Set(['sldNum', 'dt', 'ftr', 'hdr', 'sldImg']);
const TITLES = new Set(['title', 'ctrTitle']);
const MAX_LEVEL = 8;

const isOn = (value) => value === '1' || value === 'true';

/**
 * Walks one slide (or notes) part and returns the blocks in reading order.
 * @param {string} xml
 * @param {{relationships: Map<string, object>, notes: boolean}} context `notes` keeps only the notes text and leaves the rest out
 */
function readShapes(xml, { relationships, notes }) {
  const titles = [];
  const blocks = [];
  const images = [];
  let paragraphs = 0;
  let cut = false;
  let shape = null;
  let frame = null;
  let table = null;
  let row = null;
  let cell = null;
  let pic = null;
  let paragraph = null;
  let bullets = null;
  let level = 0;
  let run = null;
  let inText = false;
  let hidden = 0;
  let target = blocks;
  let counters = [];

  const finishParagraph = () => {
    if (paragraph === null) return;
    if (paragraph.runs.length > 0 && paragraphs < SLIDE_MAX_PARAGRAPHS) {
      const inShape = cell === null && shape !== null;
      const listed = inShape && (bullets.ordered || bullets.char || (!bullets.none && shape.role === 'body' && !notes));
      if (listed) {
        if (bullets.ordered) {
          counters.length = level + 1;
          counters[level] = (counters[level] ?? 0) + 1;
        } else {
          counters.length = Math.min(counters.length, level);
        }
        paragraph.list = { ordered: bullets.ordered, level, label: listLabel(bullets.ordered, level, counters[level] ?? 1) };
      } else {
        counters = [];
      }
      if (inShape && shape.role === 'title') paragraph.kind = 'title';
      paragraphs += 1;
      target.push(paragraph);
    } else if (paragraph.runs.length > 0) {
      cut = true;
    }
    paragraph = null;
    run = null;
  };

  walkXml(xml, {
    open(name, attributes) {
      if (hidden > 0) {
        if (name === 'Fallback') hidden += 1;
        return undefined;
      }
      switch (name) {
        case 'Fallback': hidden += 1; break;
        case 'sp': shape = { role: 'other', blocks: [], skip: false }; target = shape.blocks; counters = []; break;
        case 'ph': {
          if (shape === null) break;
          const type = attributes['type'];
          if (REPEATED.has(type)) shape.skip = true;
          else if (TITLES.has(type)) shape.role = 'title';
          else if (type === 'subTitle') shape.role = 'subtitle';
          else if (type === 'body' || type === 'obj' || type === undefined) shape.role = 'body';
          if (notes && shape.role !== 'body') shape.skip = true;
          break;
        }
        case 'graphicFrame': frame = []; target = frame; break;
        case 'tbl': if (frame !== null) table = { type: 'table', rows: [] }; break;
        case 'tr': if (table !== null) { row = { cells: [] }; table.rows.push(row); } break;
        case 'tc': {
          if (row === null) break;
          cell = { colSpan: spanOf(attributes['gridSpan']), rowSpan: spanOf(attributes['rowSpan']), blocks: [] };
          if (!isOn(attributes['hMerge']) && !isOn(attributes['vMerge'])) row.cells.push(cell);
          target = cell.blocks;
          break;
        }
        case 'pic': pic = { alt: '', id: undefined }; break;
        case 'cNvPr': if (pic !== null) pic.alt = attributes['descr'] || attributes['name'] || ''; break;
        case 'blip': if (pic !== null) pic.id = attributes['embed']; break;
        case 'p': {
          if (shape === null && cell === null) break;
          finishParagraph();
          paragraph = newParagraph();
          level = 0;
          bullets = { none: false, char: false, ordered: false };
          break;
        }
        case 'pPr': if (paragraph !== null) level = Math.min(MAX_LEVEL, Math.max(0, Number(attributes['lvl'] ?? 0) || 0)); break;
        case 'buNone': if (bullets !== null) bullets.none = true; break;
        case 'buChar': case 'buBlip': if (bullets !== null) bullets.char = true; break;
        case 'buAutoNum': if (bullets !== null) bullets.ordered = true; break;
        case 'r': case 'fld': if (paragraph !== null) run = { bold: false, italic: false, underline: false, strike: false, link: '' }; break;
        case 'rPr': {
          if (run === null) break;
          run.bold = isOn(attributes['b']);
          run.italic = isOn(attributes['i']);
          run.underline = attributes['u'] !== undefined && attributes['u'] !== 'none';
          run.strike = attributes['strike'] !== undefined && attributes['strike'] !== 'noStrike';
          break;
        }
        case 'hlinkClick': if (run !== null && attributes['id'] !== undefined) run.link = safeLink(relationships.get(attributes['id'])?.target ?? ''); break;
        case 't': inText = run !== null; break;
        case 'br': if (paragraph !== null) paragraph.runs.push({ lineBreak: true }); break;
        default: break;
      }
      return undefined;
    },
    text(text) {
      if (inText && paragraph !== null && run !== null && hidden === 0) addText(paragraph, text, run);
    },
    close(name) {
      if (hidden > 0) {
        if (name === 'Fallback') hidden -= 1;
        return undefined;
      }
      switch (name) {
        case 't': inText = false; break;
        case 'r': case 'fld': run = null; break;
        case 'tc': finishParagraph(); cell = null; target = frame ?? blocks; break;
        case 'tr': row = null; break;
        case 'tbl': if (table !== null && frame !== null) frame.push(table); table = null; break;
        case 'graphicFrame': finishParagraph(); if (frame !== null) blocks.push(...frame); frame = null; target = blocks; break;
        case 'pic': {
          if (pic !== null && pic.id !== undefined && !notes) {
            const holder = newParagraph();
            const image = { image: null };
            holder.runs.push(image);
            images.push({ run: image, paragraph: holder, id: pic.id, alt: pic.alt, width: 0 });
            blocks.push(holder);
          }
          pic = null;
          break;
        }
        case 'sp': {
          finishParagraph();
          if (shape !== null && !shape.skip) (shape.role === 'title' ? titles : blocks).push(...shape.blocks);
          shape = null;
          target = blocks;
          break;
        }
        default: break;
      }
      return undefined;
    },
  });
  return { blocks: [...titles, ...blocks], images, cut };
}

/**
 * Opens a presentation. Throws PreviewError (with a message fit to show) for anything that is not a readable .pptx within the limits.
 * @param {Uint8Array} bytes
 * @returns {Promise<{count: number, slidesCut: boolean, readSlide: (index: number) => Promise<{title: string, blocks: object[], notes: object[], cut: boolean, imagesSkipped: number}>}>}
 */
export async function openPresentation(bytes) {
  requireZip(bytes, '.pptx', 'an older PowerPoint file');
  const zip = openZip(bytes, OFFICE_ZIP_LIMITS);
  const mainPart = await mainPartOf(zip, MAIN_PART);
  if (!zip.has(mainPart)) throw new PreviewError('This is not a valid .pptx file.');
  if (zip.sizeOf(mainPart) > OFFICE_MAX_XML_BYTES) throw new PreviewError('This presentation is too large to preview. Download it to open it.');
  const relationships = await readRelationships(zip, mainPart);
  const order = [];
  walkXml(await zip.readText(mainPart), {
    open(name, attributes) {
      if (name === 'sldId') order.push(attributes['id'] ?? '');
      return order.length <= SLIDE_MAX_COUNT;
    },
  });
  const slides = order.map((id) => relationships.get(id)).filter((entry) => entry !== undefined && entry.type === 'slide' && !entry.external && entry.target !== null && zip.has(entry.target)).map((entry) => entry.target);
  if (slides.length === 0) throw new PreviewError('This presentation has no slides to show.');

  return {
    count: Math.min(slides.length, SLIDE_MAX_COUNT),
    slidesCut: order.length > SLIDE_MAX_COUNT,
    async readSlide(index) {
      const path = slides[index];
      if (path === undefined) throw new PreviewError('That slide is not in the file.');
      // A fresh archive for every slide, so the unpacking budget is for this slide alone and not for everything looked at so far.
      const own = openZip(bytes, OFFICE_ZIP_LIMITS);
      if (own.sizeOf(path) > OFFICE_MAX_XML_BYTES) throw new PreviewError('This slide is too large to preview.');
      const slideRelationships = await readRelationships(own, path);
      const slide = readShapes(await own.readText(path), { relationships: slideRelationships, notes: false });
      const loader = createImageLoader(own, SLIDE_IMAGE_LIMITS);
      await resolveImages(slide.images, slideRelationships, loader);
      const content = dropEmptyParagraphs(slide.blocks);
      const notesPart = [...slideRelationships.values()].find((entry) => entry.type === 'notesSlide' && !entry.external && entry.target !== null && own.has(entry.target));
      let noteBlocks = [];
      if (notesPart !== undefined && own.sizeOf(notesPart.target) <= OFFICE_MAX_XML_BYTES) {
        noteBlocks = readShapes(await own.readText(notesPart.target), { relationships: new Map(), notes: true }).blocks;
      }
      const title = content.filter((block) => block.type === 'p' && block.kind === 'title').map(paragraphText).join(' ');
      return { title, blocks: content, notes: noteBlocks, cut: slide.cut, imagesSkipped: loader.skipped };
    },
  };
}
