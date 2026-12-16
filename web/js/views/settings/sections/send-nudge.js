/**
 * Send later card: the suggestion to schedule a message for the next working morning when it is sent late in the evening,
 * early in the morning or at the weekend. Stored per user in settings.AstralMail.sendNudge (core/astral-settings.js), so it
 * follows the account to other devices. Changes apply at once; there is no Save button.
 */
import { setAstralSetting } from '../../../core/astral-settings.js';
import { $, html, on, render } from '../../../core/dom.js';
import { makeFormatter } from '../../../core/format.js';
import { getPreferences } from '../../../core/prefs.js';
import { browserTimeZone, readNudgeSettings } from '../../mail/send-nudge-prompt.js';
import { END_CHOICES, MORNING_MINUTE, NUDGE_PATH, START_CHOICES, minuteLabel } from '../../mail/send-nudge.js';

const SWITCHES = { nudgeEnabled: 'enabled', nudgeWeekends: 'weekends' };
const TIMES = { nudgeStart: 'quietStart', nudgeEnd: 'quietEnd' };

const timeOptions = (choices, selected, language) => choices.map((minutes) => html`<option value="${minutes}" ${minutes === selected ? 'selected' : ''}>${minuteLabel(minutes, language)}</option>`);

/** Fills the Send later section. Returns a cleanup function. */
export function mountSendNudge(panel) {
  const { defaults } = getPreferences();
  const formatter = makeFormatter(defaults);
  const timeZone = browserTimeZone();
  const config = readNudgeSettings();
  render(
    panel,
    html`<div class="nudge-form">
        <div class="settings-row"><div><b><label for="nudgeEnabled">Suggest sending later</label></b><p>When you press Send outside your usual hours, offer to schedule the message for the next working morning. You can always send right away.</p></div><input type="checkbox" class="switch" id="nudgeEnabled" ${config.enabled ? 'checked' : ''}></div>
        <div class="form-grid two nudge-hours ${config.enabled ? '' : 'is-disabled'}" data-nudge-hours>
          <div class="field"><label class="field-label" for="nudgeStart">Quiet hours start</label>
            <select class="text-field" id="nudgeStart" ${config.enabled ? '' : 'disabled'}>${timeOptions(START_CHOICES, config.quietStart, formatter.language)}</select></div>
          <div class="field"><label class="field-label" for="nudgeEnd">Quiet hours end</label>
            <select class="text-field" id="nudgeEnd" ${config.enabled ? '' : 'disabled'}>${timeOptions(END_CHOICES, config.quietEnd, formatter.language)}</select></div>
        </div>
        <div class="settings-row"><div><b><label for="nudgeWeekends">Weekends are quiet</label></b><p>Saturday and Sunday count as time off, so a message sent then is offered for Monday morning.</p></div><input type="checkbox" class="switch" id="nudgeWeekends" ${config.weekends ? 'checked' : ''} ${config.enabled ? '' : 'disabled'}></div>
      </div>
      <p class="section-note">Quiet hours follow this browser's time zone, ${timeZone}. Messages are suggested for ${minuteLabel(MORNING_MINUTE, formatter.language)}, or for the end of quiet hours if that is later. The suggestion only appears when Scheduled send is set up.</p>`,
  );
  const save = (change) => setAstralSetting(NUDGE_PATH, { ...readNudgeSettings(), ...change });
  const offs = [
    on(panel, 'change', '.switch', (_event, input) => {
      save({ [SWITCHES[input.id]]: input.checked });
      const enabled = $('#nudgeEnabled', panel).checked;
      $('[data-nudge-hours]', panel).classList.toggle('is-disabled', !enabled);
      for (const control of [$('#nudgeStart', panel), $('#nudgeEnd', panel), $('#nudgeWeekends', panel)]) control.disabled = !enabled;
    }),
    on(panel, 'change', 'select', (_event, select) => save({ [TIMES[select.id]]: Number(select.value) })),
  ];
  return () => {
    for (const off of offs) off();
  };
}
