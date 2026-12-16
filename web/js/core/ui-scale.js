/**
 * The app text size is a CSS `zoom` on <html> (the CSS is written in px, so there is nothing else to scale), with the
 * factor kept in the --ui-zoom variable. Zoom has three side effects this module takes care of, so the rest of the app
 * can keep thinking in plain CSS pixels:
 *  - media queries still read the real window width, so the width breakpoints in the loaded stylesheets are rewritten
 *    (scaleWidthQuery) and JS media queries go through widthQuery();
 *  - getBoundingClientRect(), pointer coordinates and window.innerWidth/innerHeight are in screen pixels while
 *    offsetWidth, scrollTop and the px values written to element.style are in zoomed pixels: screenToCss(),
 *    cssRect() and viewportSize() convert the first kind;
 *  - vh and vw units come out larger by the zoom, which the stylesheet cancels with calc(... / var(--ui-zoom, 1)).
 */
import { scaleWidthQuery } from './text-prefs.js';

let zoom = 1;

/** Whether this browser can zoom a page with CSS (Chrome, Safari, Firefox 126 and later). Without it text size is left out. */
export const zoomSupported = () => typeof CSS !== 'undefined' && CSS.supports('zoom', '1.5');

/** The width queries as they were written, per media rule. */
const written = new WeakMap();

function scaleRules(rules) {
  for (const rule of rules) {
    if (rule instanceof CSSImportRule) {
      if (rule.styleSheet) scaleSheet(rule.styleSheet);
      continue;
    }
    if (rule instanceof CSSMediaRule) {
      if (!written.has(rule)) written.set(rule, rule.media.mediaText);
      const next = scaleWidthQuery(written.get(rule), zoom);
      if (rule.media.mediaText !== next) rule.media.mediaText = next;
    }
    if ('cssRules' in rule) scaleRules(rule.cssRules);
  }
}

function scaleSheet(sheet) {
  try {
    scaleRules(sheet.cssRules);
  } catch {
    // a sheet from another origin cannot be read, and has no breakpoints of ours
  }
}

/** Makes the page zoom `factor` (1 is no zoom). Safe to call again whenever the style sheets may have changed. */
export function setUiZoom(factor) {
  zoom = zoomSupported() ? factor : 1;
  const root = document.documentElement;
  if (zoom === 1) root.style.removeProperty('--ui-zoom');
  else root.style.setProperty('--ui-zoom', String(zoom));
  for (const sheet of document.styleSheets) scaleSheet(sheet);
}

/** A screen distance (a pointer movement, a bounding box) in the page's own CSS pixels. */
export function screenToCss(px) {
  return px / zoom;
}

/** The bounding box of `element` in the page's CSS pixels, the unit that style.left, offsetWidth and scrollTop use. */
export function cssRect(element) {
  const box = element.getBoundingClientRect();
  return { left: box.left / zoom, right: box.right / zoom, top: box.top / zoom, bottom: box.bottom / zoom, width: box.width / zoom, height: box.height / zoom };
}

/** The window size in the page's CSS pixels. */
export function viewportSize() {
  return { width: window.innerWidth / zoom, height: window.innerHeight / zoom };
}

/** window.matchMedia for a query with width breakpoints, moved for the current zoom. */
export function widthQuery(query) {
  return window.matchMedia(scaleWidthQuery(query, zoom));
}
