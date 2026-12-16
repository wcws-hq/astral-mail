/** Calendar preferences: week and day layout, defaults, categories, invitations. */
import { html } from '../../../core/dom.js';
import { controls } from '../controls.js';
import { applyCalendar, buildCalendarModel, DEFAULT_CATEGORY_COLOR, validateCalendar, whitelistLabel } from '../model/calendar.js';
import { attachUserSearch, userSearchBox } from '../user-search.js';

const NEW_CATEGORY_NAME = 'New category';

/** @param {{store: object}} env */
export function createCalendar(env) {
  const { info } = env.store;
  const options = (key) => info.options[key] ?? [];
  const build = () => buildCalendarModel(env.store.prefs.defaults, env.store.prefs.settings);

  const section = {
    model: build(),
    reset() {
      section.model = build();
    },
    validate: () => validateCalendar(section.model),
    apply: (defaults, settings) => applyCalendar(defaults, settings, section.model),
    parts: {
      categories: () => categoriesMarkup(),
      whitelist: () => whitelistMarkup(),
      weekdays: () => weekdaysMarkup(),
    },
    actions: {
      toggleDay(button, _event, host) {
        const day = button.dataset.day;
        const days = section.model.weekdays;
        if (days.includes(day)) days.splice(days.indexOf(day), 1);
        else days.push(day);
        host.renderPart('weekdays');
      },
      addCategory(_button, _event, host) {
        const names = section.model.categories.map((category) => category.name);
        if (!names.includes(NEW_CATEGORY_NAME)) section.model.categories.push({ name: NEW_CATEGORY_NAME, color: DEFAULT_CATEGORY_COLOR });
        host.renderPart('categories');
        host.panel.querySelector(`[data-bind="categories.${section.model.categories.length - 1}.name"]`)?.focus();
      },
      removeCategory(button, _event, host) {
        section.model.categories.splice(Number(button.dataset.index), 1);
        host.renderPart('categories');
      },
      resetCategories(_button, _event, host) {
        section.model.categories = Object.entries(info.defaultCalendarCategories).map(([name, color]) => ({ name, color }));
        host.renderPart('categories');
      },
      removeWhitelist(button, _event, host) {
        section.model.whitelist.splice(Number(button.dataset.index), 1);
        host.renderPart('whitelist');
      },
    },
    mounted(host) {
      attachUserSearch(host, 'whitelist', {
        exclude: () => section.model.whitelist.map((entry) => entry.uid),
        onPick(user) {
          section.model.whitelist.push({ uid: user.uid, name: user.name, email: user.email });
          host.renderPart('whitelist');
        },
      });
    },
    render() {
      const c = controls(section.model);
      return html`
        <div class="form-grid three">
          ${c.select('firstDayOfWeek', options('SOGoFirstDayOfWeek'), { label: 'Week begins on' })}
          ${c.select('dayStartTime', options('SOGoDayStartTime'), { label: 'Day start time' })}
          ${c.select('dayEndTime', options('SOGoDayEndTime'), { label: 'Day end time' })}
        </div>
        <div class="field">
          <span class="field-label" id="weekdays-label">Week days to display</span>
          <div class="day-grid" role="group" aria-labelledby="weekdays-label" data-part="weekdays">${weekdaysMarkup()}</div>
          <span class="field-error" role="alert" data-error-for="weekdays" hidden></span>
        </div>
        ${c.toggle('busyOffHours', { label: 'Show time as busy outside working hours', description: 'People who check your availability see your time off as busy.' })}
        <div class="form-grid two">
          ${c.select('firstWeekOfYear', options('SOGoFirstWeekOfYear'), { label: 'First week of year' })}
          ${c.select('defaultCalendar', options('SOGoDefaultCalendar'), { label: 'Default calendar' })}
        </div>
        <div class="form-grid three">
          ${c.select('eventsClassification', options('SOGoCalendarEventsDefaultClassification'), { label: 'Default events classification' })}
          ${c.select('tasksClassification', options('SOGoCalendarTasksDefaultClassification'), { label: 'Default tasks classification' })}
          ${c.select('defaultReminder', options('SOGoCalendarDefaultReminder'), { label: 'Default reminder' })}
        </div>
        <div class="settings-subgroup">
          <h3 class="subgroup-title">Categories</h3>
          <p class="section-note">Categories colour your events. Names must be different from each other.</p>
          <div class="item-grid" data-part="categories">${categoriesMarkup()}</div>
          <div class="list-actions">
            <button type="button" class="btn small" data-action="resetCategories">Reset to defaults</button>
            <button type="button" class="btn small soft" data-action="addCategory"><span data-icon="plus" class="sm"></span>Add category</button>
          </div>
        </div>
        <div class="settings-subgroup">
          <h3 class="subgroup-title">Invitations</h3>
          ${c.toggle('invitationNotificationsOnCalDavDisabled', { label: 'Disable email notifications on CalDAV', description: 'No invitation emails when events change from a calendar app that syncs over CalDAV.' })}
          ${c.toggle('preventInvitations', { label: 'Prevent from being invited to appointments', description: 'Other people cannot add you to events, except the users on the white list.' })}
          <div class="whitelist" data-show="preventInvitations">
            ${userSearchBox('whitelist', 'White list for appointment invitations')}
            <div class="whitelist-list" data-part="whitelist">${whitelistMarkup()}</div>
          </div>
        </div>`;
    },
  };

  function weekdaysMarkup() {
    return options('SOGoCalendarWeekdays').map((day) => html`<button type="button" class="day-chip" aria-pressed="${section.model.weekdays.includes(day.value) ? 'true' : 'false'}" data-action="toggleDay" data-day="${day.value}">${day.label}</button>`);
  }

  function categoriesMarkup() {
    const c = controls(section.model);
    if (section.model.categories.length === 0) return html`<p class="empty-note">No categories yet.</p>`;
    return section.model.categories.map((category, index) => html`<div class="item-row">
      ${c.colour(`categories.${index}.color`, { label: `Colour of ${category.name || 'category'}` })}
      <div class="field grow"><input class="text-field" type="text" aria-label="Category name" value="${category.name}" data-bind="categories.${index}.name" required><span class="field-error" role="alert" data-error-for="categories.${index}" hidden></span></div>
      <button type="button" class="icon-button" aria-label="Remove category ${category.name}" data-action="removeCategory" data-index="${index}"><span data-icon="trash"></span></button>
    </div>`);
  }

  function whitelistMarkup() {
    if (section.model.whitelist.length === 0) return html`<p class="empty-note">Nobody is on the white list.</p>`;
    return html`<ul class="chip-list">${section.model.whitelist.map((entry, index) => html`<li class="chip">${whitelistLabel(entry)}<button type="button" class="chip-remove" aria-label="Remove ${entry.name || entry.email}" data-action="removeWhitelist" data-index="${index}"><span data-icon="x" class="xs"></span></button></li>`)}</ul>`;
  }

  return section;
}


