/**
 * The full-screen attachment viewer: a dark overlay over the whole app with the file, Download, Open in new tab and Close,
 * Left and Right to step through the message's other previewable files, and zoom for pictures.
 *
 * Every file is loaded from this site's own proxy (never anywhere else): pictures and audio/video in plain elements, a
 * PDF in the browser's own viewer inside an <iframe>, text through fetch and shown as text in a <pre>, and CSV, TSV, Excel
 * (.xlsx and .xls), Word (.docx), PowerPoint (.pptx) and OpenDocument files through fetch, read in a worker and drawn as a table,
 * a page or slides in this page (nothing is sent to any other service). Names and file contents are only ever put into the page
 * with textContent, so nothing in a file is read as markup.
 */
import { request } from '../../core/api.js';
import { html } from '../../core/dom.js';
import { iconSvg, iconize } from '../../core/icons.js';
import { errorMessage } from '../../core/ui.js';
import { DOCUMENT_KINDS, SHEET_KINDS, SLIDE_KINDS, clampZoom, describeFile, noPreviewNote, readTextPreview, stepIndex, truncationNote } from './attachment-model.js';
import { createDocumentView } from './doc-view.js';
import { readWholeFile } from './file-load.js';
import { openInWorker } from './office-client.js';
import { OFFICE_MAX_BYTES } from './office-model.js';
import { createSlidesView } from './slides-view.js';
import { PreviewError } from './table-model.js';
import { tableFromResponse } from './table-source.js';
import { createTableView } from './table-view.js';

const ZOOM_STEP = 1.25;
const WHEEL_ZOOM_RATE = 0.01;
const FOCUSABLE = 'button:not([disabled]), a[href], iframe, audio[controls], video[controls], [tabindex]:not([tabindex="-1"])';
const KEY_ACTIONS = new Map([['ArrowLeft', 'prev'], ['ArrowRight', 'next'], ['+', 'zoom-in'], ['=', 'zoom-in'], ['-', 'zoom-out'], ['0', 'zoom-toggle']]);
let viewerCounter = 0;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** The page behind the viewer: kept out of reach of the keyboard and screen readers while it is open. */
const appShell = () => document.querySelector('.app-shell');

/**
 * Opens the viewer.
 * @param {{items: object[], start?: number, onClose?: (entry: object) => void}} options `items` come from viewerItems()
 * @returns {{close: () => void}}
 */
export function openAttachmentViewer({ items, start = 0, onClose }) {
  const root = document.getElementById('modalRoot') ?? document.body;
  viewerCounter += 1;
  const titleId = `avTitle${viewerCounter}`;
  const overlay = element('div', 'av-overlay');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', titleId);
  overlay.innerHTML = String(html`
    <div class="av-bar">
      <div class="av-heading"><span class="av-kind-icon icon"></span><div class="av-heading-text"><h2 class="av-name" id="${titleId}"></h2><span class="av-sub"></span></div></div>
      <span class="av-count"></span>
      <div class="av-tools" hidden>
        <button type="button" class="av-btn av-icon" data-av="zoom-out" aria-label="Zoom out" title="Zoom out (-)"><span data-icon="zoom-out"></span></button>
        <button type="button" class="av-btn av-zoom-level" data-av="zoom-toggle" title="Fit or actual size (0)"></button>
        <button type="button" class="av-btn av-icon" data-av="zoom-in" aria-label="Zoom in" title="Zoom in (+)"><span data-icon="zoom-in"></span></button>
      </div>
      <div class="av-actions">
        <a class="av-btn" data-av="download" href="#" download><span data-icon="download" class="sm"></span><span class="av-btn-text">Download</span></a>
        <a class="av-btn" data-av="open" href="#" target="_blank" rel="noopener noreferrer"><span data-icon="external-link" class="sm"></span><span class="av-btn-text">Open in new tab</span></a>
        <button type="button" class="av-btn" data-av="close"><span data-icon="x" class="sm"></span><span class="av-btn-text">Close</span></button>
      </div>
    </div>
    <button type="button" class="av-step av-prev" data-av="prev" aria-label="Previous attachment" title="Previous (Left arrow)"><span data-icon="chevron-left"></span></button>
    <div class="av-stage"></div>
    <button type="button" class="av-step av-next" data-av="next" aria-label="Next attachment" title="Next (Right arrow)"><span data-icon="chevron-right"></span></button>
    <div class="visually-hidden" role="status" aria-live="polite"></div>`);
  const part = (name) => overlay.querySelector(`[data-av="${name}"]`);
  const stage = overlay.querySelector('.av-stage');
  const live = overlay.querySelector('[role="status"]');
  const tools = overlay.querySelector('.av-tools');
  const zoomLabel = part('zoom-toggle');

  let index = Math.min(Math.max(start, 0), items.length - 1);
  let shown = 0;
  let cleanup = () => undefined;
  let picture = null;
  const zoom = { fit: true, scale: 1, natural: 0 };

  const fallback = (entry, heading, note) => {
    const panel = element('div', 'av-fallback');
    const icon = element('span', 'av-fallback-icon');
    icon.dataset.icon = entry.icon;
    const link = element('a', 'btn primary', 'Download');
    link.href = entry.downloadUrl;
    link.download = entry.filename;
    panel.append(icon, element('h3', '', heading), element('p', 'av-fallback-name', entry.label), element('p', 'av-fallback-meta', describeFile(entry)));
    if (note) panel.append(element('p', 'av-fallback-note', note));
    if (entry.downloadUrl) panel.append(link);
    stage.replaceChildren(panel);
    iconize(panel);
  };

  // ---- pictures: fit to the window or a zoom factor of their own size, with buttons, keys, wheel and pinch ----
  const shownScale = () => (zoom.fit ? (picture.offsetWidth || 1) / (zoom.natural || picture.offsetWidth || 1) : zoom.scale);

  const paintZoom = () => {
    zoomLabel.textContent = zoom.fit ? 'Fit' : `${Math.round(zoom.scale * 100)}%`;
    zoomLabel.setAttribute('aria-label', zoom.fit ? 'Show actual size' : 'Fit to window');
    stage.classList.toggle('is-zoomed', !zoom.fit);
    if (zoom.fit) picture.style.removeProperty('width');
    else picture.style.width = `${(zoom.natural || picture.offsetWidth) * zoom.scale}px`;
  };

  const setScale = (scale) => {
    if (picture === null) return;
    const before = { x: stage.scrollLeft + stage.clientWidth / 2, y: stage.scrollTop + stage.clientHeight / 2, width: picture.offsetWidth || 1 };
    zoom.natural ||= picture.offsetWidth;
    zoom.fit = false;
    zoom.scale = clampZoom(scale);
    paintZoom();
    const grown = picture.offsetWidth / before.width;
    stage.scrollLeft = before.x * grown - stage.clientWidth / 2;
    stage.scrollTop = before.y * grown - stage.clientHeight / 2;
  };

  const toggleFit = () => {
    if (picture === null) return;
    if (zoom.fit) {
      setScale(1);
    } else {
      zoom.fit = true;
      paintZoom();
    }
  };

  const zoomBy = (factor) => {
    if (picture !== null) setScale(shownScale() * factor);
  };

  const showPicture = (entry) => {
    const image = element('img', 'av-image');
    image.alt = entry.label;
    image.draggable = false;
    picture = image;
    zoom.fit = true;
    zoom.scale = 1;
    zoom.natural = 0;
    // A picture the viewer has already moved on from can still finish loading; it must not touch the next one.
    image.addEventListener('load', () => {
      if (!stage.contains(image)) return;
      zoom.natural = image.naturalWidth || image.offsetWidth;
      tools.hidden = false;
      paintZoom();
    }, { once: true });
    image.addEventListener('error', () => {
      if (!stage.contains(image)) return;
      picture = null;
      tools.hidden = true;
      fallback(entry, 'This picture could not be shown', 'The file may be damaged or in a format this browser cannot display.');
    }, { once: true });
    image.addEventListener('dblclick', toggleFit);
    image.src = entry.viewUrl;
    stage.replaceChildren(image);

    // Pinch with two fingers; a trackpad pinch arrives as a wheel event with ctrlKey held.
    const touches = new Map();
    let pinch = null;
    const onPointerDown = (event) => {
      if (event.pointerType !== 'touch') return;
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (touches.size === 2) {
        const [a, b] = [...touches.values()];
        pinch = { distance: Math.hypot(a.x - b.x, a.y - b.y), scale: shownScale() };
      }
    };
    const onPointerMove = (event) => {
      if (!touches.has(event.pointerId)) return;
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (touches.size !== 2 || pinch === null) return;
      const [a, b] = [...touches.values()];
      setScale(pinch.scale * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.distance));
    };
    const onPointerEnd = (event) => {
      touches.delete(event.pointerId);
      if (touches.size < 2) pinch = null;
    };
    const onWheel = (event) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      // A trackpad pinch sends many small events; a mouse wheel with Ctrl held sends big ones, so one event never zooms more than a step.
      zoomBy(Math.min(ZOOM_STEP, Math.max(1 / ZOOM_STEP, Math.exp(-event.deltaY * WHEEL_ZOOM_RATE))));
    };
    stage.addEventListener('pointerdown', onPointerDown);
    stage.addEventListener('pointermove', onPointerMove);
    stage.addEventListener('pointerup', onPointerEnd);
    stage.addEventListener('pointercancel', onPointerEnd);
    stage.addEventListener('wheel', onWheel, { passive: false });
    cleanup = () => {
      stage.removeEventListener('pointerdown', onPointerDown);
      stage.removeEventListener('pointermove', onPointerMove);
      stage.removeEventListener('pointerup', onPointerEnd);
      stage.removeEventListener('pointercancel', onPointerEnd);
      stage.removeEventListener('wheel', onWheel);
    };
  };

  // ---- the other kinds ----
  const showPdf = (entry) => {
    const frame = element('iframe', 'av-frame');
    frame.title = `${entry.label} (PDF)`;
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.src = entry.viewUrl;
    const hint = element('p', 'av-hint', 'Nothing showing? Some phones and browsers cannot show a PDF here. Use Download or Open in new tab.');
    stage.replaceChildren(frame, hint);
  };

  const showMedia = (entry) => {
    const media = element(entry.kind);
    media.controls = true;
    media.preload = 'metadata';
    media.className = `av-media av-${entry.kind}`;
    if (entry.kind === 'video') media.playsInline = true;
    media.addEventListener('error', () => {
      if (!stage.contains(media)) return;
      fallback(entry, 'This file could not be played', 'The file may be damaged or in a format this browser cannot play.');
    }, { once: true });
    media.src = entry.viewUrl;
    if (entry.kind === 'audio') {
      const panel = element('div', 'av-audio');
      const icon = element('span', 'av-fallback-icon');
      icon.dataset.icon = 'music';
      panel.append(icon, element('p', 'av-fallback-name', entry.label), media);
      stage.replaceChildren(panel);
      iconize(panel);
    } else {
      stage.replaceChildren(media);
    }
    cleanup = () => {
      media.pause();
      media.removeAttribute('src');
      media.load();
    };
  };

  const showText = (entry, current) => {
    const controller = new AbortController();
    cleanup = () => controller.abort();
    stage.replaceChildren(element('p', 'av-status', 'Loading preview...'));
    request(entry.viewUrl, { expect: 'response', signal: controller.signal })
      .then((response) => readTextPreview(response))
      .then(({ text, truncated, binary }) => {
        if (current !== shown) return;
        if (binary) {
          fallback(entry, 'No preview available', 'This file does not look like text.');
          return;
        }
        if (text === '') {
          fallback(entry, 'This file is empty', '');
          return;
        }
        const body = element('pre', 'av-text', text);
        body.tabIndex = 0;
        body.setAttribute('aria-label', `Contents of ${entry.label}`);
        // The note goes first: a megabyte of text is a long scroll to the bottom.
        stage.replaceChildren(...(truncated ? [element('p', 'av-hint', truncationNote()), body] : [body]));
      })
      .catch((error) => {
        if (current !== shown || controller.signal.aborted) return;
        fallback(entry, 'This file could not be loaded', errorMessage(error));
      });
  };

  /** Tables, documents and slides: the file is fetched, read in a worker, and drawn by the view for its kind. */
  const showOffice = (entry, current) => {
    const controller = new AbortController();
    let view = null;
    let opened = null;
    cleanup = () => {
      controller.abort();
      view?.destroy();
      opened?.destroy();
    };
    const build = async (response) => {
      const label = `Contents of ${entry.label}`;
      if (SHEET_KINDS.has(entry.kind)) {
        const source = await tableFromResponse(entry.kind, response, { extension: entry.extension, open: openInWorker });
        if (current !== shown) {
          source.destroy();
          return null;
        }
        opened = source;
        return createTableView(source, label);
      }
      const handle = await openInWorker(entry.kind, await readWholeFile(response, OFFICE_MAX_BYTES));
      if (current !== shown) {
        handle.destroy();
        return null;
      }
      if (handle.type !== 'document') {
        opened = handle;
        return createSlidesView(handle, label);
      }
      // A document is read whole, so the worker is not needed once it has answered.
      handle.destroy();
      return createDocumentView(handle, label);
    };
    stage.replaceChildren(element('p', 'av-status', 'Loading preview...'));
    request(entry.viewUrl, { expect: 'response', signal: controller.signal })
      .then(build)
      .then((built) => {
        if (built === null) return;
        if (current !== shown) {
          built.destroy();
          return;
        }
        view = built;
        stage.replaceChildren(view.element);
      })
      .catch((error) => {
        if (current !== shown || controller.signal.aborted) return;
        if (error instanceof PreviewError) fallback(entry, 'No preview available', error.message);
        else fallback(entry, 'This file could not be loaded', errorMessage(error));
      });
  };

  const show = (next) => {
    cleanup();
    cleanup = () => undefined;
    picture = null;
    shown += 1;
    index = next;
    const entry = items[index];
    overlay.querySelector('.av-name').textContent = entry.label;
    overlay.querySelector('.av-sub').textContent = describeFile(entry);
    overlay.querySelector('.av-kind-icon').innerHTML = iconSvg(entry.icon);
    overlay.querySelector('.av-count').textContent = items.length > 1 ? `${index + 1} of ${items.length}` : '';
    for (const name of ['prev', 'next']) part(name).hidden = items.length < 2;
    const download = part('download');
    download.hidden = !entry.downloadUrl;
    if (entry.downloadUrl) {
      download.href = entry.downloadUrl;
      download.setAttribute('download', entry.filename);
    }
    const open = part('open');
    open.hidden = !entry.canOpenInTab;
    if (entry.canOpenInTab) open.href = entry.viewUrl;
    tools.hidden = true;
    stage.className = 'av-stage';
    stage.scrollTo(0, 0);
    if (entry.kind === 'image') showPicture(entry);
    else if (entry.kind === 'pdf') showPdf(entry);
    else if (entry.kind === 'audio' || entry.kind === 'video') showMedia(entry);
    else if (entry.kind === 'text') showText(entry, shown);
    else if (SHEET_KINDS.has(entry.kind) || DOCUMENT_KINDS.has(entry.kind) || SLIDE_KINDS.has(entry.kind)) showOffice(entry, shown);
    else fallback(entry, 'No preview available', noPreviewNote(entry));
    live.textContent = `${entry.label}${items.length > 1 ? `, ${index + 1} of ${items.length}` : ''}`;
  };

  const step = (by) => {
    if (items.length > 1) show(stepIndex(index, items.length, by));
  };

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    // A file still being read when the viewer closes must not be drawn, or leave its worker running, when it is done.
    shown += 1;
    cleanup();
    document.removeEventListener('keydown', onKeydown, true);
    overlay.remove();
    appShell()?.removeAttribute('inert');
    onClose?.(items[index]);
  };

  const actions = new Map([
    ['prev', () => step(-1)],
    ['next', () => step(1)],
    ['zoom-in', () => zoomBy(ZOOM_STEP)],
    ['zoom-out', () => zoomBy(1 / ZOOM_STEP)],
    ['zoom-toggle', toggleFit],
    ['close', close],
  ]);

  function onKeydown(event) {
    if (overlay !== root.lastElementChild) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === 'Tab') {
      const stops = [...overlay.querySelectorAll(FOCUSABLE)].filter((node) => !node.hidden && node.getClientRects().length > 0);
      const first = stops[0];
      const last = stops[stops.length - 1];
      if (first === undefined || last === undefined) return;
      if (!overlay.contains(document.activeElement) || (event.shiftKey && document.activeElement === first)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
    // Arrow keys belong to a focused player (seeking), the text box, the sheet tabs and the table (scrolling).
    if (event.target instanceof Element && event.target.closest('audio, video, pre, .av-tabs, .av-grid-wrap, .av-doc-page, .av-slides')) return;
    const action = actions.get(KEY_ACTIONS.get(event.key));
    if (action) {
      event.preventDefault();
      event.stopPropagation();
      action();
    }
  }

  overlay.addEventListener('click', (event) => {
    const control = event.target instanceof Element ? event.target.closest('[data-av]') : null;
    actions.get(control?.dataset.av)?.();
  });

  root.appendChild(overlay);
  iconize(overlay);
  appShell()?.setAttribute('inert', '');
  document.addEventListener('keydown', onKeydown, true);
  show(index);
  part('close').focus();
  return { close };
}
