/** Contacts preferences: categories. */
import { html } from '../../../core/dom.js';
import { applyContacts, buildContactsModel, validateContacts } from '../model/calendar.js';

const NEW_CATEGORY_PLACEHOLDER = '';

/** @param {{store: object, ctx: object}} env */
export function createContacts(env) {
  const { info } = env.store;
  const build = () => buildContactsModel(env.store.prefs.defaults);

  const section = {
    model: build(),
    reset() {
      section.model = build();
    },
    validate: () => validateContacts(section.model),
    apply: (defaults) => applyContacts(defaults, section.model),
    parts: { categories: () => categoriesMarkup() },
    actions: {
      addCategory(_button, _event, host) {
        if (!section.model.categories.includes(NEW_CATEGORY_PLACEHOLDER)) section.model.categories.push(NEW_CATEGORY_PLACEHOLDER);
        host.renderPart('categories');
        host.panel.querySelector(`[data-bind="categories.${section.model.categories.length - 1}"]`)?.focus();
      },
      removeCategory(button, _event, host) {
        section.model.categories.splice(Number(button.dataset.index), 1);
        host.renderPart('categories');
      },
      resetCategories(_button, _event, host) {
        section.model.categories = [...info.defaultContactsCategories];
        host.renderPart('categories');
      },
    },
    render() {
      return html`
        <p class="section-note">Categories label your contacts so you can filter them. Names must be different from each other. The address book that new recipients are added to is set under Mail.</p>
        <div class="item-grid" data-part="categories">${categoriesMarkup()}</div>
        <div class="list-actions">
          <button type="button" class="btn small" data-action="resetCategories">Reset to defaults</button>
          <button type="button" class="btn small soft" data-action="addCategory"><span data-icon="plus" class="sm"></span>Add category</button>
        </div>`;
    },
  };

  function categoriesMarkup() {
    if (section.model.categories.length === 0) return html`<p class="empty-note">No categories yet.</p>`;
    return section.model.categories.map((name, index) => html`<div class="item-row">
      <div class="field grow"><input class="text-field" type="text" aria-label="Category name" value="${name}" data-bind="categories.${index}" required><span class="field-error" role="alert" data-error-for="categories.${index}" hidden></span></div>
      <button type="button" class="icon-button" aria-label="Remove category ${name}" data-action="removeCategory" data-index="${index}"><span data-icon="trash"></span></button>
    </div>`);
  }

  return section;
}
