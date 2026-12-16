/**
 * The tracker banner of the message view, its details panel, and the bookkeeping that feeds the privacy report.
 * Everything is computed in the browser from the sanitiser's analysis (trackers.js); no tracker address is ever loaded
 * and nothing is sent anywhere. Two things are stored in the person's SOGo settings (core/astral-settings.js):
 * settings.AstralMail.trackerPrefs.cleanLinks and settings.AstralMail.trackerStats (tracker-stats.js).
 */
import { getAstralSetting, setAstralSetting } from '../../core/astral-settings.js';
import { html } from '../../core/dom.js';
import { STATS_PATH, messageKey, normalizeStats, recordMessage } from './tracker-stats.js';
import { domainCounts, hasFindings, pixelTotal, trackerSummary } from './trackers.js';

const CLEAN_LINKS_PATH = 'trackerPrefs.cleanLinks';
const KIND_LABELS = { known: 'Known tracker', pixel: 'Tracking pixel (1 by 1)', hidden: 'Hidden image' };
const MAX_LISTED = 12;

/** Whether tracking parameters are taken out of link addresses. On unless the person turned it off. */
export const cleanLinksEnabled = () => getAstralSetting(CLEAN_LINKS_PATH, true) !== false;
export const setCleanLinks = (enabled) => setAstralSetting(CLEAN_LINKS_PATH, enabled);

/**
 * Adds an opened message to the privacy report. A message counts once, however often it is opened.
 * @param {object} scan the analysis from renderBodies()
 * @param {{folderId: string, uid: number, senderEmail: string}} message
 */
export function recordTrackers(scan, { folderId, uid, senderEmail }) {
  const hits = domainCounts(scan);
  if (hits.length === 0) return;
  const stats = normalizeStats(getAstralSetting(STATS_PATH, null));
  const sender = String(senderEmail).split('@')[1] ?? '';
  const next = recordMessage(stats, { key: messageKey(`${folderId}/${uid}`), sender, hits, now: Date.now() });
  if (next !== stats) setAstralSetting(STATS_PATH, next);
}

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

function pixelRows(scan) {
  const shown = scan.pixels.slice(0, MAX_LISTED);
  const hidden = pixelTotal(scan) - shown.length;
  return html`<ul class="tracker-list">${shown.map((pixel) => html`<li><span class="tracker-who">${pixel.name ? `${pixel.name} ` : ''}<small>${pixel.domain}</small></span><span class="tracker-what">${KIND_LABELS[pixel.kind]}<code>${pixel.url}</code></span><span class="tracker-state">${pixel.loaded ? 'Loaded' : 'Not loaded'}</span></li>`)}${hidden > 0 ? html`<li class="tracker-more">and ${hidden} more</li>` : ''}</ul>`;
}

function details(scan, { loaded, cleanLinks }) {
  const pixels = pixelTotal(scan);
  const reveal = pixels > 0 && !loaded
    ? html`<p class="tracker-note">If you load images, each of these tells its sender that you opened this message, when, your IP address (which shows roughly where you are) and what device and mail app you use.</p>`
    : '';
  const done = loaded
    ? html`<p class="tracker-note">You chose to load remote images for this message, so the images above were requested and their senders could see the details listed here.</p>`
    : html`<p class="tracker-note">Nothing listed here was loaded or contacted. This check ran in your browser and nothing was sent anywhere.</p>`;
  return html`<div class="tracker-popover" id="trackerDetails" role="group" aria-label="Tracker details">
    ${pixels > 0 ? html`<h4>Images that report back</h4>${pixelRows(scan)}${reveal}` : ''}
    ${scan.clicks.length > 0 ? html`<h4>Links that go through a tracker</h4><ul class="tracker-list">${scan.clicks.map((click) => html`<li><span class="tracker-who">${click.name || click.domain} <small>${click.domain}</small></span><span class="tracker-what">${plural(click.links, 'link', 'links')} record${click.links === 1 ? 's' : ''} that you clicked</span></li>`)}</ul>` : ''}
    ${scan.taggedLinks > 0 && scan.params.length > 0 ? html`<h4>Tracking parameters in links</h4><p class="tracker-params">${scan.params.slice(0, MAX_LISTED).map((param) => html`<span class="param-chip">${param.name}${param.count > 1 ? ` x${param.count}` : ''}</span>`)}</p>` : ''}
    <label class="inline-check tracker-option"><input type="checkbox" data-act="clean-links" ${cleanLinks ? 'checked' : ''}> Clean tracking parameters from links</label>
    <p class="tracker-note">Links keep their text. Only the address behind them is cleaned.</p>
    ${done}
    <div class="tracker-foot"><button type="button" class="btn small" data-act="trackers">Close</button></div>
  </div>`;
}

/**
 * The quiet banner and, when `open`, its details panel. Empty markup when the message has no trackers or tracked links.
 * @param {object} scan the analysis from renderBodies()
 * @param {{loaded: boolean, open: boolean, cleanLinks: boolean}} view
 */
export function trackerBanner(scan, { loaded, open, cleanLinks }) {
  if (!hasFindings(scan)) return '';
  const onlyParameters = pixelTotal(scan) === 0 && scan.clicks.length === 0;
  const line = trackerSummary(scan, loaded);
  const tail = onlyParameters ? (cleanLinks ? ' (removed from the links)' : '') : '';
  return html`<div class="tracker-wrap"><div class="banner tracker-banner" role="status"><span data-icon="eye-off"></span><span>${line}${tail}</span><span class="banner-actions"><button type="button" class="btn small" data-act="trackers" aria-expanded="${open}" aria-controls="trackerDetails">Details</button></span></div>${open ? details(scan, { loaded, cleanLinks }) : ''}</div>`;
}
