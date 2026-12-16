/** Vacation auto-reply (defaults.Vacation). */
import { html } from '../../../core/dom.js';
import { controls, notice } from '../controls.js';
import { applyVacation, buildVacationModel, validateVacation } from '../model/vacation.js';
import { uniqueAddresses } from '../model/util.js';
import { externalSieveNotice, takeOverSieveAction } from './filters.js';

const SUBJECT_HINT = 'You can write ${subject} to insert the original subject.';

/** @param {{store: object}} env */
export function createVacation(env) {
  const { info } = env.store;
  const period = info.features.vacationPeriod;
  const options = (key) => info.options[key] ?? [];
  const build = () => buildVacationModel(env.store.prefs.defaults, info.defaultEmailAddresses);

  const section = {
    model: build(),
    reset() {
      section.model = build();
    },
    validate: () => validateVacation(section.model, period),
    apply: (defaults) => applyVacation(defaults, section.model, period),
    parts: { weekdays: () => weekdaysMarkup() },
    actions: {
      takeOverSieve: takeOverSieveAction(env),
      addDefaults(_button, _event, host) {
        section.model.addresses = uniqueAddresses([...info.defaultEmailAddresses, ...section.model.addresses]);
        host.rerender();
      },
      toggleDay(button, _event, host) {
        const day = Number(button.dataset.day);
        const days = section.model.days;
        if (days.includes(day)) days.splice(days.indexOf(day), 1);
        else days.push(day);
        days.sort((a, b) => a - b);
        host.renderPart('weekdays');
      },
    },
    render() {
      const c = controls(section.model);
      return html`
        ${externalSieveNotice(env)}
        ${c.toggle('enabled', { label: 'Enable vacation auto reply', description: 'Senders get your message when you write to them. Your normal filters still apply unless you discard mail below.' })}
        <div class="indented" data-show="enabled">
          <div class="field">
            <label class="inline-check" for="f-customSubjectEnabled"><input type="checkbox" id="f-customSubjectEnabled" data-bind="customSubjectEnabled" ${section.model.customSubjectEnabled ? 'checked' : ''}><span>Use a custom subject</span></label>
            ${c.text('customSubject', { label: 'Auto reply subject', enable: 'customSubjectEnabled', hint: info.sieveCapabilities.includes('variables') ? SUBJECT_HINT : undefined })}
          </div>
          <div class="field">
            <label class="field-label" for="f-autoReplyText">Auto reply message</label>
            ${info.vacationHeader ? html`<p class="text-preview">${info.vacationHeader}</p>` : ''}
            <textarea class="text-field" id="f-autoReplyText" rows="6" data-bind="autoReplyText">${section.model.autoReplyText}</textarea>
            ${info.vacationFooter ? html`<p class="text-preview">${info.vacationFooter}</p>` : ''}
            <span class="field-error" role="alert" data-error-for="autoReplyText" hidden></span>
          </div>
          ${c.chips('addresses', { label: 'Reply from these addresses', placeholder: 'Enter an email', hint: 'The auto reply is only sent for mail addressed to one of these.' })}
          <div class="list-actions start"><button type="button" class="btn small" data-action="addDefaults">Add default email addresses</button></div>
          ${c.select('daysBetweenResponse', options('Vacation.daysBetweenResponse'), { label: 'Days between responses', type: 'int', className: 'narrow' })}
          ${c.toggle('ignoreLists', { label: 'Do not send responses to mailing lists' })}
          ${c.toggle('alwaysSend', { label: 'Always send vacation message response', description: 'The vacation message is sent prior to applying your filters.' })}
          ${c.toggle('discardMails', { label: 'Discard incoming mails during vacation', description: 'The vacation message is sent but incoming messages are not delivered to your inbox.' })}
          ${period ? html`<div class="settings-subgroup">
            <h3 class="subgroup-title">Activation constraints</h3>
            <p class="section-note">Limit the auto reply to certain days, hours and weekdays.</p>
            <div class="form-grid two">
              <div>${c.check('startDateEnabled', { label: 'Enable auto reply on' })}${c.text('startDate', { label: 'First day of vacation', type: 'date', enable: 'startDateEnabled' })}</div>
              <div>${c.check('endDateEnabled', { label: 'Disable auto reply after' })}${c.text('endDate', { label: 'Last day of vacation', type: 'date', enable: 'endDateEnabled' })}</div>
              <div>${c.check('startTimeEnabled', { label: 'Enable auto reply at' })}${c.text('startTime', { label: 'Start time', type: 'time', enable: 'startTimeEnabled' })}</div>
              <div>${c.check('endTimeEnabled', { label: 'Disable auto reply at', enable: 'startTimeEnabled' })}${c.text('endTime', { label: 'End time', type: 'time', enable: 'startTimeEnabled&endTimeEnabled' })}</div>
            </div>
            ${c.toggle('weekdaysEnabled', { label: 'Enable auto reply on these days only' })}
            <div class="field" data-show="weekdaysEnabled">
              <span class="field-label" id="vacation-days-label">Days</span>
              <div class="day-grid" role="group" aria-labelledby="vacation-days-label" data-part="weekdays">${weekdaysMarkup()}</div>
              <span class="field-error" role="alert" data-error-for="days" hidden></span>
            </div>
          </div>` : notice('info', html`<span>The mail server does not offer date, time or weekday limits for the auto reply.</span>`)}
        </div>`;
    },
  };

  function weekdaysMarkup() {
    return options('Vacation.days').map((day) => html`<button type="button" class="day-chip" aria-pressed="${section.model.days.includes(Number(day.value)) ? 'true' : 'false'}" data-action="toggleDay" data-day="${day.value}">${day.label}</button>`);
  }

  return section;
}
