/**
 * Mail filters (Sieve). The list lives in defaults.SOGoSieveFilters and is saved with the other preferences.
 * Mailboxes for the "file into" action come from GET Mail/0/viewAll (UIxMailAccountActions.m listAllMailboxesAction).
 */
import { sogo } from '../../../core/api.js';
import { html } from '../../../core/dom.js';
import { href, parseHash } from '../../../core/router.js';
import { confirmDialog, toast } from '../../../core/ui.js';
import { editFilter } from '../filter-dialog.js';
import { applyFilters, buildFiltersModel, describeFilter, flattenMailboxes, moveItem, newFilter } from '../model/filters.js';
import { truthy } from '../model/util.js';
import { createNlRules } from './nl-rules-ui.js';

/** Banner for an active Sieve script SOGo did not write; shared by filters, vacation and forward. */
export function externalSieveNotice(env) {
  if (!env.store.sieveExternal) return '';
  return html`<div class="notice warn" role="note"><div><b>An external Sieve script is active.</b><p>Sieve is a language for filtering email. If you let SOGo handle your filters, vacation and forward settings, your active script will be disabled.</p></div>
    <button type="button" class="btn small danger" data-action="takeOverSieve">Let SOGo handle everything</button></div>`;
}

/** Action shared by the three sections that write Sieve scripts. */
export function takeOverSieveAction(env) {
  return (_button, _event, host) => {
    env.store.sieveExternal = false;
    host.markDirty();
    host.rerender();
    toast('SOGo will replace the external script when you save.');
  };
}

/** @param {{store: object}} env */
export function createFilters(env) {
  const { info } = env.store;
  const build = () => buildFiltersModel(env.store.prefs.defaults);
  let mailboxes = null;
  let dragFrom = -1;

  async function loadMailboxes() {
    if (mailboxes) return mailboxes;
    try {
      const response = await sogo.get(['Mail', 0, 'viewAll']);
      mailboxes = flattenMailboxes(response?.mailboxes);
    } catch {
      toast('The mailbox list could not be loaded, so "file into" actions may be limited.', 'error');
      mailboxes = [];
    }
    return mailboxes;
  }

  const dialogInput = async (filter, isNew) => ({
    filter,
    isNew,
    capabilities: info.sieveCapabilities,
    features: info.features,
    mailboxes: await loadMailboxes(),
    labels: env.store.prefs.defaults.SOGoMailLabelsColors,
    constraints: info,
  });

  const nl = createNlRules({
    env,
    foldersChanged: () => {
      mailboxes = null;
    },
    addFilter(filter, takeOver, host) {
      section.model.filters.push(filter);
      if (takeOver) takeOverSieveAction(env)(null, null, host);
      else host.renderPart('list');
    },
  });
  const section = {
    model: build(),
    reset() {
      section.model = build();
    },
    validate() {
      const errors = {};
      section.model.filters.forEach((filter, index) => {
        if ((filter.name ?? '').trim() === '') errors[`filters.${index}.name`] = 'Enter a name.';
      });
      return errors;
    },
    apply: (defaults) => applyFilters(defaults, section.model),
    parts: { list: () => listMarkup(), ...nl.parts },
    actions: {
      ...nl.actions,
      takeOverSieve: takeOverSieveAction(env),
      async newFilter(_button, _event, host) {
        const result = await editFilter(await dialogInput(newFilter(), true));
        if (result) {
          section.model.filters.push(result);
          host.renderPart('list');
        }
      },
      async editFilter(button, _event, host) {
        const index = Number(button.dataset.index);
        const result = await editFilter(await dialogInput(section.model.filters[index], false));
        if (result) {
          section.model.filters[index] = result;
          host.renderPart('list');
        }
      },
      async deleteFilter(button, _event, host) {
        const index = Number(button.dataset.index);
        const confirmed = await confirmDialog({ title: 'Delete this filter?', message: `"${section.model.filters[index].name}" will be deleted when you save.`, confirmLabel: 'Delete filter', danger: true });
        if (!confirmed) return;
        section.model.filters.splice(index, 1);
        host.renderPart('list');
      },
      moveFilter(button, _event, host) {
        const [from, step] = button.dataset.move.split(':').map(Number);
        moveItem(section.model.filters, from, from + step);
        host.renderPart('list');
        host.panel.querySelector(`[data-move="${from + step}:${step}"]`)?.focus();
      },
    },
    mounted(host) {
      nl.mounted(host);
      // #/settings/filters/edit/<index> (the Rules column of Settings, Labels) opens that filter.
      const [, verb, index] = parseHash().path;
      if (verb === 'edit' && section.model.filters[Number(index)]) {
        window.history.replaceState(null, '', href('settings', 'filters'));
        void section.actions.editFilter({ dataset: { index } }, null, host);
      }
      host.on('dragstart', '[data-drag-index]', (event, row) => {
        dragFrom = Number(row.dataset.dragIndex);
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', String(dragFrom));
        row.classList.add('dragging');
      });
      host.on('dragover', '[data-drag-index]', (event) => {
        if (dragFrom >= 0) event.preventDefault();
      });
      host.on('drop', '[data-drag-index]', (event, row) => {
        event.preventDefault();
        if (dragFrom < 0) return;
        moveItem(section.model.filters, dragFrom, Number(row.dataset.dragIndex));
        dragFrom = -1;
        host.renderPart('list');
      });
      host.on('dragend', '[data-drag-index]', (_event, row) => {
        dragFrom = -1;
        row.classList.remove('dragging');
      });
    },
    render() {
      return html`
        <div data-part-notice>${externalSieveNotice(env)}</div>
        ${nl.markup()}
        <p class="section-note">Filters run in order on incoming mail. Drag a filter, or use the arrows, to change the order.</p>
        <div data-part="list">${listMarkup()}</div>
        <div class="list-actions"><button type="button" class="btn small soft" data-action="newFilter"><span data-icon="plus" class="sm"></span>Create filter</button></div>`;
    },
  };

  function listMarkup() {
    const { filters } = section.model;
    if (filters.length === 0) return html`<p class="empty-note">No filters yet. Create one to sort or forward mail automatically.</p>`;
    return html`<ul class="row-list sortable">${filters.map((filter, index) => html`<li class="row-item filter-row" draggable="true" data-drag-index="${index}">
      <span class="drag-grip" aria-hidden="true"><span data-icon="menu" class="sm"></span></span>
      <input type="checkbox" class="switch" aria-label="Enable ${filter.name}" ${truthy(filter.active) ? 'checked' : ''} data-bind="filters.${index}.active">
      <div class="row-main"><div class="field"><input class="text-field" type="text" aria-label="Filter name" value="${filter.name ?? ''}" data-bind="filters.${index}.name"><span class="field-error" role="alert" data-error-for="filters.${index}.name" hidden></span></div><small class="row-preview">${describeFilter(filter, info.sieveCapabilities, info.features)}</small></div>
      <div class="row-actions">
        <button type="button" class="icon-button" aria-label="Move ${filter.name} up" data-action="moveFilter" data-move="${index}:-1" ${index === 0 ? 'disabled' : ''}><span data-icon="chevron-up"></span></button>
        <button type="button" class="icon-button" aria-label="Move ${filter.name} down" data-action="moveFilter" data-move="${index}:1" ${index === filters.length - 1 ? 'disabled' : ''}><span data-icon="chevron-down"></span></button>
        <button type="button" class="icon-button" aria-label="Edit ${filter.name}" data-action="editFilter" data-index="${index}"><span data-icon="edit"></span></button>
        <button type="button" class="icon-button" aria-label="Delete ${filter.name}" data-action="deleteFilter" data-index="${index}"><span data-icon="trash"></span></button>
      </div></li>`)}</ul>`;
  }

  return section;
}
