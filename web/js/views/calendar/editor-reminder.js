/** The reminder (alarm) and web link parts of the editors. */
import { html } from '../../core/dom.js';
import { ALARM_RELATIONS, ALARM_REFERENCES, ALARM_UNITS, ALARM_UNIT_LABELS, describeAlarm } from './event-model.js';

const RELATION_LABELS = { START: 'the start', END: 'the end' };
const TASK_RELATION_LABELS = { START: 'the start date', END: 'the due date' };

function option(value, label, current) {
  return html`<option value="${value}" ${value === current ? 'selected' : ''}>${label}</option>`;
}

/**
 * @param {{model: object, caps: {emailAlarms: boolean}}} editor
 */
export function reminderMarkup(editor) {
  const { model, caps } = editor;
  const alarm = model.alarm;
  const relations = model.kind === 'task' ? TASK_RELATION_LABELS : RELATION_LABELS;
  return html`<div class="editor-section" data-section="reminder">
    <label class="inline-check"><input type="checkbox" data-field="alarm.enabled" data-refresh="reminder" ${alarm.enabled ? 'checked' : ''}> Remind me</label>
    ${
      alarm.enabled
        ? html`<div class="reminder-line">
            <input class="text-field narrow" type="number" min="0" step="1" data-type="number" data-field="alarm.quantity" data-refresh="reminder-summary" aria-label="Reminder amount" value="${alarm.quantity}">
            <select class="text-field compact" aria-label="Reminder unit" data-field="alarm.unit" data-refresh="reminder-summary">${ALARM_UNITS.map((unit) => option(unit, ALARM_UNIT_LABELS[unit], alarm.unit))}</select>
            <select class="text-field compact" aria-label="Before or after" data-field="alarm.reference" data-refresh="reminder-summary">${ALARM_REFERENCES.map((value) => option(value, value === 'BEFORE' ? 'before' : 'after', alarm.reference))}</select>
            <select class="text-field compact" aria-label="Relative to" data-field="alarm.relation" data-refresh="reminder-summary">${ALARM_RELATIONS.map((value) => option(value, relations[value], alarm.relation))}</select>
          </div>
          ${
            caps.emailAlarms
              ? html`<div class="radio-stack" role="radiogroup" aria-label="How to remind">
                  <label class="inline-check"><input type="radio" name="alarmAction" value="display" data-field="alarm.action" data-refresh="reminder" ${alarm.action === 'display' ? 'checked' : ''}> Show an alert</label>
                  <label class="inline-check"><input type="radio" name="alarmAction" value="email" data-field="alarm.action" data-refresh="reminder" ${alarm.action === 'email' ? 'checked' : ''}> Send an email</label>
                  ${
                    alarm.action === 'email' && model.attendees.length > 0
                      ? html`<div class="inline-line"><label class="inline-check"><input type="checkbox" data-type="flag" data-field="alarm.organizer" ${alarm.organizer ? 'checked' : ''}> Email the organizer</label>
                          <label class="inline-check"><input type="checkbox" data-type="flag" data-field="alarm.attendees" ${alarm.attendees ? 'checked' : ''}> Email attendees (internal users)</label></div>`
                      : ''
                  }
                </div>`
              : ''
          }
          <p class="field-hint" data-reminder-summary>${describeAlarm(alarm)}</p>`
        : ''
    }
    <span class="field-error" data-error="alarm" role="alert" hidden></span>
  </div>`;
}

/**
 * Web links attached to the item. SOGo stores them as ATTACH properties (UIxComponentEditor.m attachUrls).
 * @param {{model: object, caps: {jitsi: boolean}}} editor
 */
export function linksMarkup(editor) {
  const { model, caps } = editor;
  return html`<div class="editor-section" data-section="links">
    <span class="field-label">Links</span>
    ${model.attachUrls.map(
      (item, index) => html`<div class="inline-add"><input class="text-field" type="url" inputmode="url" placeholder="https://" aria-label="Link ${index + 1}" data-link="${index}" value="${item.value}">
        <button type="button" class="icon-button" data-remove-link="${index}" aria-label="Remove link ${index + 1}"><span data-icon="x"></span></button></div>`,
    )}
    <div class="inline-add">
      <button type="button" class="btn small" data-add-link><span data-icon="link"></span> Add a link</button>
      ${caps.jitsi ? html`<button type="button" class="btn small" data-add-jitsi><span data-icon="globe"></span> Create a Jitsi meeting</button>` : ''}
    </div>
    <span class="field-error" data-error="urls" role="alert" hidden></span>
  </div>`;
}
