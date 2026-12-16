/**
 * Makes the message frame as tall as the message, so the page scrolls instead of a box inside the page.
 *
 * The frame is sandboxed without allow-scripts and its document carries a Content-Security-Policy of default-src 'none', so
 * nothing in a message can run. allow-same-origin only lets this page read the finished document's height. The height follows the
 * document from then on (images and fonts that arrive late, a window or a text size that changes).
 */

/** A little extra so a rounding difference never leaves a scrollbar of one pixel. */
const SLACK_PX = 1;
const fitted = new WeakSet();

/**
 * Keeps `frame` as tall as its message. Safe to call again for the same element, and the frame may load any number of documents.
 * @param {HTMLIFrameElement} frame
 */
export function fitFrame(frame) {
  if (fitted.has(frame)) return;
  fitted.add(frame);
  let observer = null;

  const resize = () => {
    const body = frame.contentDocument?.body;
    if (body) frame.style.height = `${Math.ceil(body.scrollHeight) + SLACK_PX}px`;
  };
  const attach = () => {
    observer?.disconnect();
    const body = frame.contentDocument?.body;
    if (!body) return;
    resize();
    observer = new ResizeObserver(resize);
    observer.observe(body);
  };
  frame.addEventListener('load', attach);
  if (frame.contentDocument?.readyState === 'complete') attach();
}
