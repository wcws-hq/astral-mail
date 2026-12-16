/**
 * Tracker analysis of one message, DOM-free. The body renderer feeds it every remote image and link it meets while
 * sanitising; the result drives the banner and the privacy report.
 * Nothing here loads anything: it only looks at the text of addresses and at width, height and style attributes.
 */
import { cleanTrackingParams, findTracker, registrableDomain } from './tracker-list';

const MAX_PIXELS = 200;
const MAX_LINK_HOSTS = 50;
const MAX_SHOWN_URL = 72;
const DIGITS = /^\d{1,5}$/;

/** A width or height attribute or style value in pixels, or null when it is missing or not a plain pixel size. */
function pixels(value: unknown): number | null {
  const text = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/px$/, '')
    .trim();
  const [whole = '', fraction = '', extra] = text.split('.');
  return extra === undefined && DIGITS.test(whole) && (fraction === '' || DIGITS.test(fraction)) ? Number(text) : null;
}

/** The declarations of an inline style as a property -> value map (last one wins, !important dropped). */
function declarations(style: unknown): Map<string, string> {
  const found = new Map<string, string>();
  for (const declaration of String(style ?? '').split(';')) {
    const colon = declaration.indexOf(':');
    if (colon === -1) continue;
    found.set(
      declaration.slice(0, colon).trim().toLowerCase(),
      declaration
        .slice(colon + 1)
        .replace(/!important/i, '')
        .trim()
        .toLowerCase(),
    );
  }
  return found;
}

export interface ImageInfo {
  src?: string;
  width?: unknown;
  height?: unknown;
  style?: unknown;
  hidden?: boolean;
}

export type PixelKind = 'hidden' | 'pixel' | 'known';

export interface PixelEntry {
  domain: string;
  name: string;
  host: string;
  kind: PixelKind;
  url: string;
  loaded: boolean;
}

export interface ClickEntry {
  domain: string;
  name: string;
  links: number;
}

export interface ScanResult {
  pixels: PixelEntry[];
  extraPixels: number;
  clicks: ClickEntry[];
  taggedLinks: number;
  params: { name: string; count: number }[];
}

export interface Scan {
  image(info: ImageInfo, loaded: boolean): void;
  resource(url: string, loaded: boolean): void;
  link(href: string): void;
  result(): ScanResult;
}

/** True for an image too small to be seen (1x1, 0x0 or one side zero) or hidden by its own style. */
export function imageKind(info: ImageInfo): 'hidden' | 'pixel' | null {
  const style = declarations(info.style);
  if (
    info.hidden ||
    style.get('display') === 'none' ||
    style.get('visibility') === 'hidden' ||
    pixels(style.get('opacity')) === 0
  )
    return 'hidden';
  const width = pixels(info.width) ?? pixels(style.get('width'));
  const height = pixels(info.height) ?? pixels(style.get('height'));
  if (width === 0 || height === 0) return 'pixel';
  const given = width !== null || height !== null;
  return given && (width === null || width <= 1) && (height === null || height <= 1) ? 'pixel' : null;
}

/** The address without its query and with a long path cut: enough to see who, never something that identifies you. */
export function shortUrl(url: unknown): string {
  try {
    const parsed = new URL(String(url).startsWith('//') ? `https:${String(url)}` : String(url));
    const path = parsed.pathname === '/' ? '' : parsed.pathname;
    const text = `${parsed.hostname}${path}${parsed.search === '' ? '' : '?...'}`;
    return text.length > MAX_SHOWN_URL ? `${text.slice(0, MAX_SHOWN_URL - 3)}...` : text;
  } catch {
    return '';
  }
}

function hostOf(url: unknown): string {
  try {
    return new URL(String(url).startsWith('//') ? `https:${String(url)}` : String(url)).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * One scan per message.
 *   image({src, width, height, style, hidden}, loaded)  a remote <img>; counted when it is a pixel, hidden or from a known tracker
 *   resource(url, loaded)                               a remote CSS or attribute resource; counted only for a known tracker
 *   link(href)                                          a web link; counts click-tracking hosts and tracking parameters
 * `loaded` is true when the person allowed remote content, so the request really went out.
 */
export function createScan(): Scan {
  const pixelList: PixelEntry[] = [];
  const clickHosts = new Map<string, ClickEntry>();
  const params = new Map<string, number>();
  let taggedLinks = 0;
  let overflow = 0;

  const addPixel = (url: string, kind: PixelKind, loaded: boolean): void => {
    const host = hostOf(url);
    if (host === '') return;
    if (pixelList.length >= MAX_PIXELS) {
      overflow += 1;
      return;
    }
    const known = findTracker(host);
    pixelList.push({
      domain: known?.domain ?? registrableDomain(host),
      name: known?.name ?? '',
      host,
      kind,
      url: shortUrl(url),
      loaded,
    });
  };

  return {
    image(info, loaded) {
      const size = imageKind(info);
      const kind: PixelKind | null = size ?? (findTracker(hostOf(info.src)) ? 'known' : null);
      if (kind) addPixel(info.src ?? '', kind, loaded);
    },
    resource(url, loaded) {
      if (findTracker(hostOf(url))) addPixel(url, 'known', loaded);
    },
    link(href) {
      const host = hostOf(href);
      if (host === '') return;
      const known = findTracker(host);
      let tagged = false;
      if (known && !known.imageOnly && (clickHosts.has(known.domain) || clickHosts.size < MAX_LINK_HOSTS)) {
        const entry = clickHosts.get(known.domain) ?? { domain: known.domain, name: known.name, links: 0 };
        entry.links += 1;
        clickHosts.set(known.domain, entry);
        tagged = true;
      }
      const { removed } = cleanTrackingParams(href);
      for (const name of new Set(removed)) params.set(name, (params.get(name) ?? 0) + 1);
      if (removed.length > 0) tagged = true;
      if (tagged) taggedLinks += 1;
    },
    result() {
      return {
        pixels: pixelList,
        extraPixels: overflow,
        clicks: [...clickHosts.values()],
        taggedLinks,
        params: [...params]
          .map(([name, count]) => ({ name, count }))
          .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
      };
    },
  };
}

/** Number of tracking pixels found (the list is capped, the overflow is only counted). */
export const pixelTotal = (scan: ScanResult): number => scan.pixels.length + scan.extraPixels;

/** {domain, count} per domain, biggest first. */
function tally(entries: { domain: string }[]): { domain: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(entry.domain, (counts.get(entry.domain) ?? 0) + 1);
  return [...counts]
    .map(([domain, count]) => ({ domain, count }))
    .sort((a, b) => b.count - a.count || a.domain.localeCompare(b.domain));
}

/** What the privacy report counts: each pixel, and each tracking service that links go through once per message. */
export function domainCounts(scan: ScanResult): { domain: string; count: number }[] {
  return tally([...scan.pixels, ...scan.clicks]);
}

/** True when the scan found anything worth telling the reader about. */
export const hasFindings = (scan: ScanResult): boolean =>
  pixelTotal(scan) > 0 || scan.clicks.length > 0 || scan.taggedLinks > 0;

/**
 * The quiet one-line summary: "Blocked 3 trackers from mailchimp.com and 1 more". `loaded` says remote images were
 * allowed, so the pixels were fetched. With no pixels it names the services links go through, then link parameters.
 * Returns an empty string when nothing was found.
 */
export function trackerSummary(scan: ScanResult, loaded: boolean): string {
  const total = pixelTotal(scan);
  if (total > 0) {
    const first = tally(scan.pixels)[0] ?? { domain: '', count: 0 };
    const others = total - first.count;
    return `${loaded ? 'Loaded' : 'Blocked'} ${first.count} ${first.count === 1 ? 'tracker' : 'trackers'} from ${first.domain}${others > 0 ? ` and ${others} more` : ''}`;
  }
  if (scan.clicks.length > 0) {
    const first = tally(scan.clicks)[0] ?? { domain: '' };
    const others = scan.clicks.length - 1;
    return `Links go through ${first.domain}${others > 0 ? ` and ${others} more` : ''}, which can see that you clicked`;
  }
  return scan.taggedLinks > 0
    ? `${scan.taggedLinks} ${scan.taggedLinks === 1 ? 'link carries' : 'links carry'} tracking parameters`
    : '';
}
