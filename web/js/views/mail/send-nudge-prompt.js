/**
 * The "send later" prompt in the composer: decides whether to make an offer (settings, scheduled send readiness, the time)
 * and draws it above the footer. It never blocks sending: sending again, or "Send now", goes straight out. The rules for
 * what counts as a quiet time live in send-nudge.js.
 */
import { getAstralSetting, setAstralSetting } from '../../core/astral-settings.js';
import { html, on, render } from '../../core/dom.js';
import { makeFormatter } from '../../core/format.js';
import { iconize } from '../../core/icons.js';
import { effectiveTimeZone } from './compose-schedule.js';
import { NUDGE_PATH, describeNudge, normalizeNudge, suggestSendLater } from './send-nudge.js';
import { scheduleReadiness } from './scheduled-model.js';
import { scheduleCredential, scheduleMaxHours, scheduledSendEnabled } from './scheduled-store.js';

/** The time zone of this browser, which the quiet hours are read in. */
export const browserTimeZone = () => effectiveTimeZone(undefined);

/** The stored settings, complete and valid. */
export const readNudgeSettings = () => normalizeNudge(getAstralSetting(NUDGE_PATH, undefined));

/** Stops the suggestions for good (until they are turned on again in Settings). */
export function turnOffNudge() {
  setAstralSetting(NUDGE_PATH, { ...readNudgeSettings(), enabled: false });
}

/**
 * What to offer for a message sent right now, or null for nothing. Nothing is offered unless scheduled send works for this
 * account (the server offers it and the app password is set up and accepted), so the prompt never leads to a dead end.
 * Quiet hours are judged on this browser's clock (where the person is working now), not on the SOGo time zone preference,
 * which is often left at the server's default.
 * @param {object} defaults SOGo defaults, for the time format
 * @param {number} [now] epoch ms
 * @returns {{at: number, timeZone: string, message: string, actionLabel: string} | null}
 */
export function sendNudgeOffer(defaults, now = Date.now()) {
  if (!scheduledSendEnabled() || !scheduleReadiness(scheduleCredential()).ready) return null;
  const timeZone = browserTimeZone();
  const formatter = makeFormatter({ ...defaults, SOGoTimeZone: timeZone });
  const suggestion = suggestSendLater({ now, timeZone, config: readNudgeSettings(), maxHours: scheduleMaxHours() });
  if (suggestion === null) return null;
  return { at: suggestion.at, timeZone, ...describeNudge(suggestion, { now, timeZone, language: formatter.language, time: formatter.time }) };
}

/**
 * Draws the prompt into `host`, which is a polite live region so a screen reader announces it. Returns a function that
 * removes it (safe to call again).
 * @param {HTMLElement} host
 * @param {{message: string, actionLabel: string}} offer
 * @param {{onSchedule: () => void, onSend: () => void, onTurnOff: () => void}} handlers each also closes the prompt
 */
export function showSendNudge(host, offer, { onSchedule, onSend, onTurnOff }) {
  render(host, html`<div class="send-nudge" role="group" aria-label="Send later suggestion">
    <span class="send-nudge-icon" aria-hidden="true"><span data-icon="clock"></span></span>
    <p class="send-nudge-text">${offer.message}</p>
    <div class="send-nudge-actions">
      <button type="button" class="btn primary small" data-nudge="schedule">${offer.actionLabel}</button>
      <button type="button" class="btn small" data-nudge="send">Send now</button>
      <button type="button" class="btn ghost small" data-nudge="off">Turn off suggestions</button>
    </div>
  </div>`);
  iconize(host);
  const actions = { schedule: onSchedule, send: onSend, off: onTurnOff };
  const stop = on(host, 'click', '[data-nudge]', (_event, button) => {
    const action = actions[button.dataset.nudge];
    close();
    action();
  });
  function close() {
    stop();
    host.replaceChildren();
  }
  return close;
}
