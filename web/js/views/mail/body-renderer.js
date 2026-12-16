/**
 * Turns the HTML that SOGo renders for a message into a safe, self-contained document for a sandboxed iframe.
 * Layers: SOGo's own cleaning -> DOMPurify (scripts, forms, frames and embeds removed) -> remote content blocking
 * (unsafe-* attributes, remote URLs and CSS) -> local attachment images inlined as data: URLs, because a sandboxed
 * frame has no cookies and cannot load the session-protected images itself.
 */
import DOMPurify from '../../../vendor/dompurify/purify.es.mjs';
import { request } from '../../core/api.js';
import { isAttachmentProxyUrl, toProxyUrl } from './paths.js';
import { HELD_ATTRIBUTES, blockedSource, classifyUrlValue, cleanCss, heldAttributeTarget, holdUnsafeAttributes, isRemoteUrl } from './sanitize.js';
import { cleanTrackingParams } from './tracker-list.js';
import { createScan, imageKind } from './trackers.js';

const MAX_INLINE_IMAGES = 40;
const MAX_INLINE_BYTES = 8 * 1024 * 1024;
const FORBIDDEN_TAGS = ['form', 'input', 'button', 'textarea', 'select', 'option', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'link', 'meta', 'base', 'audio', 'video', 'source', 'track', 'svg', 'math', 'script', 'noscript', 'template', 'dialog', 'canvas', 'map', 'area'];
const FORBIDDEN_ATTRIBUTES = ['srcset', 'action', 'formaction', 'ping', 'xlink:href', 'autofocus'];
const SAFE_LINK = /^(?:https?:|mailto:|tel:|#)/i;
const EXCLUDED_IMAGE_TYPE = /svg|xml/i;

let session = { allowRemote: false, ownUid: '', blocked: 0, cleanLinks: false, scan: createScan() };

/** True when an enclosing element hides its content, so an image inside it cannot be seen. */
function hiddenByAncestor(node) {
  for (let parent = node.parentElement, depth = 0; parent && depth < 8; parent = parent.parentElement, depth += 1) {
    if (imageKind({ style: parent.getAttribute('style') }) === 'hidden') return true;
  }
  return false;
}

function restrictAttribute(node, name, value) {
  const decision = classifyUrlValue(name, value, session.allowRemote);
  if (decision === 'keep') return;
  session.blocked += 1;
  if (decision === 'block') {
    node.setAttribute(name, blockedSource());
    node.setAttribute('data-blocked', '1');
  } else {
    node.removeAttribute(name);
  }
}

const purify = DOMPurify(window);

purify.addHook('uponSanitizeElement', (node, data) => {
  if (data.tagName === 'style') {
    const cleaned = cleanCss(node.textContent ?? '', session.allowRemote);
    node.textContent = cleaned.css;
    session.blocked += cleaned.blocked;
    for (const url of cleaned.urls) session.scan.resource(url, session.allowRemote);
  }
});

purify.addHook('afterSanitizeAttributes', (node) => {
  if (!(node instanceof Element)) return;
  for (const attribute of [...node.attributes]) {
    const target = heldAttributeTarget(attribute.name);
    if (!target) continue;
    const value = attribute.value;
    node.removeAttribute(attribute.name);
    if (target === 'src' || target === 'background' || target === 'style') node.setAttribute(target, value);
    else session.blocked += 1;
  }
  for (const name of ['src', 'background']) {
    const value = node.getAttribute(name);
    if (value === null) continue;
    const proxy = toProxyUrl(value, session.ownUid);
    if (proxy !== null) {
      if (name === 'src' && isAttachmentProxyUrl(proxy)) node.setAttribute('src', proxy);
      else node.removeAttribute(name);
    } else if (/^data:image\//i.test(value) && !EXCLUDED_IMAGE_TYPE.test(value.slice(0, 24))) {
      continue;
    } else if (isRemoteUrl(value)) {
      const loaded = classifyUrlValue(name, value, session.allowRemote) === 'keep';
      if (node.tagName === 'IMG' && name === 'src') session.scan.image({ src: value, width: node.getAttribute('width'), height: node.getAttribute('height'), style: node.getAttribute('style'), hidden: hiddenByAncestor(node) }, loaded);
      else session.scan.resource(value, loaded);
      restrictAttribute(node, name, value);
    } else {
      node.removeAttribute(name);
    }
  }
  const style = node.getAttribute('style');
  if (style !== null) {
    const cleaned = cleanCss(style, session.allowRemote);
    session.blocked += cleaned.blocked;
    for (const url of cleaned.urls) session.scan.resource(url, session.allowRemote);
    node.setAttribute('style', cleaned.css);
  }
  if (node.tagName === 'A') {
    let link = node.getAttribute('href');
    if (link !== null && !SAFE_LINK.test(link)) {
      node.removeAttribute('href');
      link = null;
    }
    if (link !== null && /^https?:/i.test(link)) {
      session.scan.link(link);
      // The frame cannot run script, so a click cannot be intercepted: the address itself is cleaned. The text is untouched.
      if (session.cleanLinks) node.setAttribute('href', cleanTrackingParams(link).url);
    }
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});


function toDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => {
      resolve(String(reader.result));
    });
    reader.addEventListener('error', () => {
      reject(reader.error ?? new Error('read failed'));
    });
    reader.readAsDataURL(blob);
  });
}

async function inlineLocalImages(root) {
  const images = [...root.querySelectorAll('img[src^="/api/sogo/"]')].slice(0, MAX_INLINE_IMAGES);
  const cache = new Map();
  await Promise.all(
    images.map(async (image) => {
      const url = image.getAttribute('src') ?? '';
      if (!cache.has(url)) {
        cache.set(
          url,
          request(url, { expect: 'blob' }).then(async (blob) => {
            if (!blob.type.startsWith('image/') || EXCLUDED_IMAGE_TYPE.test(blob.type) || blob.size > MAX_INLINE_BYTES) throw new Error('unsupported image');
            return toDataUrl(blob);
          }),
        );
      }
      try {
        image.setAttribute('src', await cache.get(url));
      } catch {
        image.removeAttribute('src');
        image.setAttribute('alt', image.getAttribute('alt') ?? 'Image could not be loaded');
      }
    }),
  );
  for (const image of root.querySelectorAll('img[src^="/api/sogo/"]')) image.removeAttribute('src');
}

const INTER_URL = new URL('../../../vendor/fonts/inter/inter-latin-wght-normal.woff2', import.meta.url).href;
let interFace = null;

/**
 * The app's own Inter as a data: URL. The message frame is sandboxed and its policy only lets fonts in as data:, so it
 * cannot load Inter from the server like the app does; it carries a copy instead. This is the same file the app
 * already loaded, so the browser has it cached and nothing new is downloaded. Empty when it cannot be loaded (the
 * message then falls back to the system font).
 */
export function loadInterFace() {
  interFace ??= fetch(INTER_URL)
    .then((response) => (response.ok ? response.blob() : Promise.reject(new Error('font unavailable'))))
    .then(toDataUrl)
    .catch(() => {
      interFace = null;
      return '';
    });
  return interFace;
}

/**
 * Sanitises body parts for the message frame.
 * @param {{kind: 'html'|'text', html: string}[]} bodies parts from collectParts()
 * @param {{allowRemote: boolean, ownUid: string, cleanLinks?: boolean}} options `cleanLinks` takes known tracking parameters
 *   out of link addresses (never out of the text people read)
 * @returns {Promise<{markup: string, paper: boolean, blocked: number, trackers: object}>} `markup` goes into frameDocument()
 *   (sanitize.js); `blocked` counts remote items that were not loaded; `trackers` is the analysis (trackers.js result())
 */
export async function renderBodies(bodies, { allowRemote, ownUid, cleanLinks = false }) {
  session = { allowRemote, ownUid, blocked: 0, cleanLinks, scan: createScan() };
  const holder = document.createElement('div');
  for (const body of bodies) {
    const fragment = purify.sanitize(holdUnsafeAttributes(body.html), {
      ADD_ATTR: HELD_ATTRIBUTES,
      // A held inline style ("background:url(...)") starts like an address with an unknown scheme, so DOMPurify would drop
      // the attribute and the element would lose its styling for good. It is CSS, cleaned by cleanCss() like any style.
      ADD_URI_SAFE_ATTR: HELD_ATTRIBUTES.filter((name) => heldAttributeTarget(name) === 'style'),
      FORBID_TAGS: FORBIDDEN_TAGS,
      FORBID_ATTR: FORBIDDEN_ATTRIBUTES,
      ALLOW_DATA_ATTR: false,
      FORCE_BODY: true,
      RETURN_DOM_FRAGMENT: true,
    });
    const section = document.createElement('div');
    section.className = `message-part ${body.kind}`;
    section.appendChild(fragment);
    holder.appendChild(section);
  }
  const { blocked } = session;
  const trackers = session.scan.result();
  await inlineLocalImages(holder);
  const paper = bodies.some((body) => body.kind === 'html');
  return { markup: holder.innerHTML, paper, blocked, trackers };
}
