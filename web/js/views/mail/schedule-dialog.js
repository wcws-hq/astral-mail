/** The "Schedule send" dialog: quick times, a custom date and time, and the exact time and zone that will apply. */
import { $, html, on } from '../../core/dom.js';
import { makeFormatter } from '../../core/format.js';
import { openModal } from '../../core/ui.js';
import { dateInputValue, describeSendTime, effectiveTimeZone, parseCustomTime, quickPicks, timeInputValue, validateSendTime } from './compose-schedule.js';
import { SCHEDULE_SETTINGS_HASH, scheduleReadiness, sentFolderNote } from './scheduled-model.js';
import { refreshScheduled, scheduleAutomatic, scheduleCredential } from './scheduled-store.js';

const CUSTOM = 'custom';
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const DEFAULT_PICK = 'tomorrow';
const SUGGESTED = 'suggested';

/**
 * Opens the dialog. `onSchedule(sendAt)` receives the chosen epoch ms, stores the send, and resolves to false to keep the
 * dialog open (it may also throw; the dialog shows the message). `suggestedAt` (epoch ms, optional) is selected when given:
 * it is the quick time with the same instant, or else a "Suggested time" choice at the top. `timeZone` (optional) shows
 * every time in that zone instead of the SOGo preference. When the app password for
 * scheduled send is not set up, the dialog says so in one sentence and links to Settings instead of offering times, so
 * nothing fails silently. While the server sets it up by itself after sign-in, the dialog says that, and does not ask for a password.
 * @param {{defaults: object, maxHours: number, suggestedAt?: number, timeZone?: string, onSchedule: (sendAt: number) => Promise<boolean | void>}} options
 */
export function openScheduleDialog(options) {
  if (scheduleCredential() !== null && scheduleAutomatic()?.state !== 'setting_up') {
    openChecked(options);
    return;
  }
  // The status has not arrived yet (for example the composer was opened directly), or the server was still setting it up: ask once, then decide.
  void refreshScheduled()
    .catch(() => undefined)
    .finally(() => {
      openChecked(options);
    });
}

function openChecked(options) {
  const readiness = scheduleReadiness(scheduleCredential(), scheduleAutomatic());
  if (readiness.ready) openTimes(options);
  else openNotReady(readiness.reason);
}

function openNotReady(reason) {
  const body = html`<div class="schedule-dialog"><p class="schedule-lead">${reason}</p></div>`;
  const dialog = openModal({
    title: 'Schedule send',
    body: String(body),
    actions: [{ label: 'Close' }],
  });
  const link = document.createElement('a');
  link.className = 'btn primary';
  link.href = SCHEDULE_SETTINGS_HASH;
  link.textContent = 'Open Settings';
  link.setAttribute('data-modal-dismiss', '');
  $('.form-actions', dialog.root).appendChild(link);
}

function openTimes({ defaults, maxHours, suggestedAt, timeZone: zone, onSchedule }) {
  const formatter = makeFormatter(zone ? { ...defaults, SOGoTimeZone: zone } : defaults);
  const timeZone = effectiveTimeZone(formatter.timeZone);
  const opened = Date.now();
  const picks = quickPicks(opened, timeZone);
  const suggested = suggestedAt === undefined ? undefined : (picks.find((pick) => pick.at === suggestedAt) ?? { id: SUGGESTED, label: 'Suggested time', at: suggestedAt });
  if (suggested && !picks.includes(suggested)) picks.unshift(suggested);
  const initial = suggested ?? picks.find((pick) => pick.id === DEFAULT_PICK) ?? picks[0];
  const tomorrow = opened + DAY_MS;
  const weekday = (date) => new Intl.DateTimeFormat(formatter.language, { timeZone, weekday: 'short' }).format(date);
  const sentNote = sentFolderNote(scheduleCredential());

  const body = html`<div class="schedule-dialog">
    <p class="schedule-lead">Pick a time to send this message. Times are in your time zone, ${timeZone}.</p>
    <fieldset class="schedule-options">
      <legend class="visually-hidden">Send time</legend>
      ${picks.map((pick) => html`<label class="schedule-option"><input type="radio" name="scheduleChoice" value="${pick.id}" ${pick === initial ? 'checked' : ''}><span class="schedule-option-label">${pick.label}</span><span class="schedule-option-time">${weekday(new Date(pick.at))} ${formatter.dateTime(new Date(pick.at))}</span></label>`)}
      <div class="schedule-option schedule-custom">
        <label class="schedule-custom-label"><input type="radio" name="scheduleChoice" value="${CUSTOM}" ${initial ? '' : 'checked'}><span class="schedule-option-label">Pick a date and time</span></label>
        <div class="schedule-custom-fields">
          <input class="text-field" type="date" id="scheduleDate" aria-label="Date" value="${dateInputValue(initial?.at ?? tomorrow, timeZone)}" min="${dateInputValue(opened, timeZone)}" max="${dateInputValue(opened + maxHours * HOUR_MS, timeZone)}">
          <input class="text-field" type="time" id="scheduleTime" aria-label="Time" value="${timeInputValue(initial?.at ?? tomorrow, timeZone)}">
        </div>
      </div>
    </fieldset>
    <p class="schedule-summary" id="scheduleSummary" role="status"></p>
    <p class="schedule-note">This webmail server sends the message at that time, even if you have signed out. The draft stays in Drafts; open it from Scheduled if you want to change the message. If it cannot be sent, Scheduled tells you why.${sentNote ? ` ${sentNote}` : ''}</p>
  </div>`;

  /** The chosen time as {at} or {error}. */
  const choice = (root) => {
    const selected = $('input[name="scheduleChoice"]:checked', root)?.value;
    if (selected !== CUSTOM) {
      const pick = picks.find((entry) => entry.id === selected);
      return pick ? { at: pick.at } : { error: 'Choose when to send this message.' };
    }
    return parseCustomTime($('#scheduleDate', root).value, $('#scheduleTime', root).value, timeZone);
  };
  const problem = (result) => ('error' in result ? result.error : validateSendTime(result.at, Date.now(), maxHours));

  const dialog = openModal({
    title: 'Schedule send',
    body: String(body),
    actions: [
      { label: 'Cancel' },
      {
        label: 'Schedule send',
        kind: 'primary',
        onClick: async () => {
          const result = choice(dialog.root);
          const error = problem(result);
          if (error) throw new Error(error);
          return (await onSchedule(result.at)) !== false;
        },
      },
    ],
  });

  const summary = $('#scheduleSummary', dialog.root);
  const refresh = () => {
    const result = choice(dialog.root);
    const error = problem(result);
    summary.classList.toggle('error', error !== null);
    summary.textContent = error ?? `Will be sent ${describeSendTime(result.at, formatter, timeZone)}.`;
  };
  const selectCustom = () => {
    $(`input[value="${CUSTOM}"]`, dialog.root).checked = true;
    refresh();
  };
  on(dialog.root, 'change', 'input[name="scheduleChoice"]', refresh);
  on(dialog.root, 'input', '#scheduleDate, #scheduleTime', selectCustom);
  refresh();
}
