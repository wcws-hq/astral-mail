/**
 * Draws a presentation preview (read by pptx-read.js or odf-read.js): a strip of numbered slides, Previous and Next, the slide's title
 * and text in reading order, its pictures, and a toggle for the speaker notes. A slide is read when it is chosen, and the last few
 * are kept so stepping back and forth is quick; only the slide on screen holds picture addresses, and they are revoked when it goes.
 * Text is only ever put in with textContent (see doc-view.js, which draws the blocks).
 */
import { createPictureStore, renderBlock } from './doc-view.js';
import { slidesNote } from './office-model.js';
import { PreviewError } from './table-model.js';

/** How many read slides are kept. */
const KEPT_SLIDES = 4;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * @param {{count: number, slidesCut: boolean, readSlide: (index: number) => Promise<{title: string, blocks: object[], notes: object[], cut: boolean, imagesSkipped: number}>}} source
 * @param {string} label what the presentation is, for screen readers
 * @returns {{element: HTMLElement, destroy: () => void}}
 */
export function createSlidesView(source, label) {
  const root = element('div', 'av-slides');
  const note = element('p', 'av-hint av-doc-note', slidesNote({ slidesCut: source.slidesCut }));
  note.setAttribute('role', 'status');
  const body = element('div', 'av-slides-body');
  const strip = element('div', 'av-slide-strip');
  strip.setAttribute('role', 'tablist');
  strip.setAttribute('aria-label', 'Slides');
  strip.setAttribute('aria-orientation', 'vertical');
  const main = element('div', 'av-slides-main');
  main.tabIndex = 0;
  main.setAttribute('role', 'region');
  main.setAttribute('aria-label', label);
  const bar = element('div', 'av-slide-bar');
  const previous = element('button', 'av-btn av-icon');
  previous.type = 'button';
  previous.textContent = '\u2039';
  previous.setAttribute('aria-label', 'Previous slide');
  previous.title = 'Previous slide';
  const next = element('button', 'av-btn av-icon');
  next.type = 'button';
  next.textContent = '\u203A';
  next.setAttribute('aria-label', 'Next slide');
  next.title = 'Next slide';
  const position = element('span', 'av-slide-position');
  position.setAttribute('aria-live', 'polite');
  const toggle = element('button', 'av-btn', 'Show notes');
  toggle.type = 'button';
  toggle.setAttribute('aria-pressed', 'false');
  bar.append(previous, position, next, toggle);
  const card = element('div', 'av-slide');
  const notes = element('section', 'av-slide-notes');
  notes.hidden = true;
  notes.setAttribute('aria-label', 'Speaker notes');
  main.append(bar, card, notes);
  body.append(strip, main);
  root.append(note, body);

  const tabs = [];
  const cache = new Map();
  let pictures = createPictureStore();
  let current = -1;
  let generation = 0;
  let showNotes = false;

  const paintNotes = (slide) => {
    notes.replaceChildren(element('h4', 'av-slide-notes-title', 'Speaker notes'));
    if (slide === null || slide.notes.length === 0) notes.append(element('p', 'av-status', 'No speaker notes on this slide.'));
    else notes.append(...slide.notes.map((block) => renderBlock(block, pictures)));
    notes.hidden = !showNotes;
  };

  const paint = (slide) => {
    pictures.release();
    pictures = createPictureStore();
    note.textContent = slidesNote({ slidesCut: source.slidesCut, cut: slide.cut, imagesSkipped: slide.imagesSkipped });
    card.setAttribute('aria-label', slide.title || `Slide ${current + 1}`);
    card.replaceChildren(...(slide.blocks.length > 0 ? slide.blocks.map((block) => renderBlock(block, pictures)) : [element('p', 'av-status', 'This slide has no text or pictures to show.')]));
    paintNotes(slide);
  };

  const remember = (index, slide) => {
    cache.delete(index);
    cache.set(index, slide);
    if (cache.size > KEPT_SLIDES) cache.delete(cache.keys().next().value);
  };

  const select = (index) => {
    if (index < 0 || index >= source.count) return;
    generation += 1;
    const mine = generation;
    current = index;
    tabs.forEach((tab, at) => {
      tab.setAttribute('aria-selected', String(at === index));
      tab.tabIndex = at === index ? 0 : -1;
    });
    tabs[index]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    position.textContent = `Slide ${index + 1} of ${source.count}`;
    previous.disabled = index === 0;
    next.disabled = index === source.count - 1;
    card.scrollTo(0, 0);
    const cached = cache.get(index);
    if (cached !== undefined) {
      paint(cached);
      return;
    }
    card.replaceChildren(element('p', 'av-status', 'Loading slide...'));
    source.readSlide(index).then(
      (slide) => {
        remember(index, slide);
        if (mine === generation) paint(slide);
      },
      (error) => {
        if (mine !== generation) return;
        card.replaceChildren(element('p', 'av-status', error instanceof PreviewError ? error.message : 'This slide could not be read.'));
        paintNotes(null);
      },
    );
  };

  for (let index = 0; index < source.count; index += 1) {
    const tab = element('button', 'av-slide-tab', String(index + 1));
    tab.type = 'button';
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-label', `Slide ${index + 1}`);
    tab.addEventListener('click', () => select(index));
    tabs.push(tab);
    strip.append(tab);
  }
  previous.addEventListener('click', () => select(current - 1));
  next.addEventListener('click', () => select(current + 1));
  toggle.addEventListener('click', () => {
    showNotes = !showNotes;
    toggle.textContent = showNotes ? 'Hide notes' : 'Show notes';
    toggle.setAttribute('aria-pressed', String(showNotes));
    notes.hidden = !showNotes;
  });
  // Left, Right, the page keys, Home and End step through the slides; Up and Down are left to scroll a tall slide.
  root.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const targets = { ArrowLeft: current - 1, PageUp: current - 1, ArrowRight: current + 1, PageDown: current + 1, Home: 0, End: source.count - 1 };
    if (!(event.key in targets)) return;
    event.preventDefault();
    const target = Math.min(Math.max(targets[event.key], 0), source.count - 1);
    select(target);
    if (event.target instanceof Element && event.target.closest('.av-slide-strip')) tabs[target]?.focus();
  });
  select(0);

  return {
    element: root,
    destroy() {
      generation += 1;
      pictures.release();
      cache.clear();
    },
  };
}
