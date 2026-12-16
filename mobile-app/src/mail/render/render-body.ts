/**
 * Turns the HTML that SOGo renders for a message into safe markup for a WebView. Layers: SOGo's own cleaning ->
 * allowlist sanitiser (sanitize-html.ts: scripts, forms, frames and embeds removed) -> remote content blocking
 * (unsafe-* attributes, remote URLs and CSS) -> local attachment images. A WebView has no session, so it cannot load
 * the protected images itself: renderBodies() lists them in `localImages`, the caller fetches them with its
 * authenticated client and inlineLocalImages() puts them in as data: URLs.
 */
import { isAttachmentProxyUrl, toProxyUrl } from '../paths';
import {
  blockedSource,
  classifyUrlValue,
  cleanCss,
  heldAttributeTarget,
  holdUnsafeAttributes,
  isRemoteUrl,
} from '../sanitize-rules';
import { cleanTrackingParams } from '../tracker-list';
import { createScan, imageKind } from '../trackers';
import type { ScanResult } from '../trackers';
import { isAllowedAttribute, sanitizeHtml } from './sanitize-html';
import type { Attributes } from './sanitize-html';

export const MAX_INLINE_IMAGES = 40;
const SAFE_LINK = /^(?:https?:|mailto:|tel:|#)/i;
const EXCLUDED_IMAGE_TYPE = /svg|xml/i;
const LOCAL_SOURCE = 'data-local-src';
const BLOCKED_MARK = 'data-blocked';
const FAILED_ALT = 'Image could not be loaded';

export interface BodyPart {
  kind: 'html' | 'text';
  html: string;
}

export interface RenderOptions {
  allowRemote: boolean;
  ownUid: string;
  cleanLinks?: boolean;
}

export interface RenderedBodies {
  /** Goes into frameDocument() (document.ts) after inlineLocalImages(). */
  markup: string;
  paper: boolean;
  /** Remote items that were not loaded. */
  blocked: number;
  trackers: ScanResult;
  /** Distinct attachment proxy URLs (at most MAX_INLINE_IMAGES) the caller fetches and hands to inlineLocalImages(). */
  localImages: string[];
}

function isDataImage(value: string): boolean {
  return /^data:image\//i.test(value) && !EXCLUDED_IMAGE_TYPE.test(value.slice(0, 24));
}

/**
 * Sanitises body parts for the message frame.
 * `cleanLinks` takes known tracking parameters out of link addresses (never out of the text people read).
 */
export function renderBodies(bodies: readonly BodyPart[], options: RenderOptions): RenderedBodies {
  const { allowRemote, ownUid, cleanLinks = false } = options;
  const scan = createScan();
  const localImages: string[] = [];
  let blocked = 0;

  const element = (tag: string, raw: Attributes, ancestorStyles: readonly string[]): Attributes => {
    const attributes: Attributes = {};
    // Names the app writes itself are never taken from the message.
    for (const [name, value] of Object.entries(raw)) {
      if (name !== LOCAL_SOURCE && name !== BLOCKED_MARK) attributes[name] = value;
    }
    for (const name of Object.keys(attributes)) {
      const target = heldAttributeTarget(name);
      if (target === null) continue;
      const value = attributes[name] ?? '';
      delete attributes[name];
      if (target === 'src' || target === 'background' || target === 'style') attributes[target] = value;
      else blocked += 1;
    }
    for (const name of Object.keys(attributes)) {
      if (!isAllowedAttribute(tag, name)) delete attributes[name];
    }

    for (const name of ['src', 'background']) {
      const value = attributes[name];
      if (value === undefined) continue;
      const proxy = toProxyUrl(value, ownUid);
      if (proxy !== null) {
        delete attributes[name];
        if (name === 'src' && isAttachmentProxyUrl(proxy)) {
          attributes[name] = blockedSource();
          attributes[LOCAL_SOURCE] = proxy;
          if (!localImages.includes(proxy) && localImages.length < MAX_INLINE_IMAGES) localImages.push(proxy);
        }
      } else if (isDataImage(value)) {
        continue;
      } else if (isRemoteUrl(value)) {
        const decision = classifyUrlValue(name, value, allowRemote);
        const loaded = decision === 'keep';
        if (tag === 'img' && name === 'src') {
          scan.image(
            {
              src: value,
              width: attributes.width,
              height: attributes.height,
              style: attributes.style,
              hidden: ancestorStyles.some((ancestor) => imageKind({ style: ancestor }) === 'hidden'),
            },
            loaded,
          );
        } else {
          scan.resource(value, loaded);
        }
        if (!loaded) {
          blocked += 1;
          if (decision === 'block') {
            attributes[name] = blockedSource();
            attributes[BLOCKED_MARK] = '1';
          } else {
            delete attributes[name];
          }
        }
      } else {
        delete attributes[name];
      }
    }

    const style = attributes.style;
    if (style !== undefined) {
      const cleaned = cleanCss(style, allowRemote);
      blocked += cleaned.blocked;
      for (const url of cleaned.urls) scan.resource(url, allowRemote);
      attributes.style = cleaned.css;
    }

    if (tag === 'a') {
      const link = attributes.href;
      if (link !== undefined && !SAFE_LINK.test(link)) {
        delete attributes.href;
      } else if (link !== undefined && /^https?:/i.test(link)) {
        scan.link(link);
        // The address itself is cleaned: the app has no script in the frame to intercept a click. The text is untouched.
        if (cleanLinks) attributes.href = cleanTrackingParams(link).url;
      }
    }
    return attributes;
  };

  const style = (css: string): string => {
    const cleaned = cleanCss(css, allowRemote);
    blocked += cleaned.blocked;
    for (const url of cleaned.urls) scan.resource(url, allowRemote);
    return cleaned.css;
  };

  const sections = bodies.map(
    (body) => `<div>${sanitizeHtml(holdUnsafeAttributes(body.html), { element, style })}</div>`,
  );
  return {
    markup: `<div>${sections.join('')}</div>`,
    paper: bodies.some((body) => body.kind === 'html'),
    blocked,
    trackers: scan.result(),
    localImages,
  };
}

/**
 * Puts fetched attachment images into markup from renderBodies(). `resolved` maps a proxy URL from `localImages` to a
 * `data:image/...` URL; an image that has no (valid) entry loses its src and gets the alt text 'Image could not be loaded'.
 * The markup is parsed and written out again, so nothing is found or replaced by pattern matching on raw HTML.
 */
export function inlineLocalImages(markup: string, resolved: ReadonlyMap<string, string>): string {
  return sanitizeHtml(markup, {
    style: (css) => css,
    element: (tag, raw) => {
      const url = raw[LOCAL_SOURCE];
      if (tag !== 'img' || url === undefined) return raw;
      const { [LOCAL_SOURCE]: _held, src: _placeholder, ...attributes } = raw;
      const data = resolved.get(url);
      if (data !== undefined && isDataImage(data)) return { ...attributes, src: data };
      return { ...attributes, alt: attributes.alt ?? FAILED_ALT };
    },
  });
}
