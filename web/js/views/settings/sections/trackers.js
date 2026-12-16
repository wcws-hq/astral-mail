/**
 * Privacy report card: which tracking services showed up in the mail this person opened in the last 90 days, how many
 * times, and which senders embed them. Everything comes from settings.AstralMail.trackerStats (mail/tracker-stats.js),
 * which the message view fills in as mail is opened. It is computed in the browser; nothing is sent anywhere.
 * The reset button empties it. The link cleaning switch is the same one as in a message's tracker details.
 */
import { getAstralSetting, setAstralSetting } from '../../../core/astral-settings.js';
import { $, html, on, render } from '../../../core/dom.js';
import { confirmDialog, toast } from '../../../core/ui.js';
import { STATS_PATH, WINDOW_DAYS, emptyStats, normalizeStats, summarize } from '../../mail/tracker-stats.js';
import { cleanLinksEnabled, setCleanLinks } from '../../mail/trackers-ui.js';
import { cardImagesEnabled, setCardImages } from '../../mail/cards/settings.js';

const MAX_ROWS = 15;

function bars(rows, unit) {
  const top = rows[0]?.count ?? 1;
  return html`<ol class="report-rows">${rows.slice(0, MAX_ROWS).map((row) => html`<li><span class="report-name">${row.domain}</span><span class="report-bar" aria-hidden="true"><i style="width:${Math.max(4, Math.round((row.count / top) * 100))}%"></i></span><span class="report-count">${row.count}<small> ${row.count === 1 ? unit[0] : unit[1]}</small></span></li>`)}${rows.length > MAX_ROWS ? html`<li class="report-more">and ${rows.length - MAX_ROWS} more</li>` : ''}</ol>`;
}

function paint(panel) {
  const report = summarize(normalizeStats(getAstralSetting(STATS_PATH, null)), Date.now());
  const empty = report.messages === 0;
  render(
    panel,
    html`<div class="privacy-report">
      <div class="settings-row"><div><b><label for="cleanLinks">Clean tracking parameters from links</label></b><p>Takes utm_source, fbclid, gclid and similar parameters out of the address behind a link, so the sender sees less about where a click came from. The text of the link never changes.</p></div><input type="checkbox" class="switch" id="cleanLinks" ${cleanLinksEnabled() ? 'checked' : ''}></div>
      <div class="settings-row"><div><b><label for="cardImages">Show images in email cards</label></b><p>The summary card above an order shows a picture of the product. When this is on, that picture loads even if the message's own images are blocked. This server fetches it, so the sender does not see your address, but it does see a request coming from the server.</p></div><input type="checkbox" class="switch" id="cardImages" ${cardImagesEnabled() ? 'checked' : ''}></div>
      ${empty
        ? html`<div class="report-empty"><b>Nothing to report yet</b><p>Trackers are counted when you open a message that contains them. Images are blocked by default, so none of them were loaded.</p></div>`
        : html`<div class="report-totals"><div><b>${report.hits}</b><span>tracker ${report.hits === 1 ? 'hit' : 'hits'} blocked</span></div><div><b>${report.messages}</b><span>${report.messages === 1 ? 'message' : 'messages'} with trackers</span></div><div><b>${report.trackers.length}</b><span>tracking ${report.trackers.length === 1 ? 'service' : 'services'}</span></div></div>
          <h4>Who tried to track you</h4>${bars(report.trackers, ['time', 'times'])}
          <h4>Senders that embed trackers</h4>${bars(report.senders, ['message', 'messages'])}`}
      <div class="report-foot"><button type="button" class="btn small danger" data-reset ${empty ? 'disabled' : ''}>Reset report</button></div>
    </div>
    <p class="section-note">Covers the last ${WINDOW_DAYS} days, counted in weekly steps. It only includes mail you opened here. It is worked out in this browser and stored in your own mail settings, so it follows you to other devices. Nothing is sent to anyone else. A hit is one image or one tracking service behind the links of a message; remote images stay blocked unless you load them.</p>`,
  );
}

/** Fills the Privacy report section. Returns a cleanup function. */
export function mountTrackers(panel) {
  paint(panel);
  const offs = [
    on(panel, 'change', '#cleanLinks', (_event, input) => {
      setCleanLinks(input.checked);
    }),
    on(panel, 'change', '#cardImages', (_event, input) => {
      setCardImages(input.checked);
    }),
    on(panel, 'click', '[data-reset]', async () => {
      const ok = await confirmDialog({ title: 'Reset the privacy report?', message: 'The counts are deleted from your settings. Trackers you meet from now on are counted again.', confirmLabel: 'Reset', danger: true });
      if (!ok) return;
      setAstralSetting(STATS_PATH, emptyStats());
      paint(panel);
      $('[data-reset]', panel)?.focus();
      toast('Report reset');
    }),
  ];
  return () => {
    for (const off of offs) off();
  };
}
