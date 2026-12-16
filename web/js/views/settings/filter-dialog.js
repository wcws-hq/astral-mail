/**
 * Filter editor (FiltersDialogController.js, UIxFilterEditor.wox). `createFilterEditor` is the editing surface: it edits a
 * draft filter in place and can sit in any dialog. `editFilter` wraps it in a dialog that edits a copy and resolves with it
 * on OK. Rules and actions can be added, removed and (for actions) reordered.
 */
import { html, render } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { openModal } from '../../core/ui.js';
import {
  ARGUMENT_FREE_METHODS, coerceAction, coerceRule, fieldChoices, filterHasErrors, FLAG_CHOICES, MATCH_MODES, methodChoices, moveItem, operatorChoices, validateFilter,
} from './model/filters.js';
import { clone, getPath, setPath } from './model/util.js';

const NEW_RULE = { field: 'subject', operator: 'contains', value: '' };
const NO_ERRORS = () => ({ name: '', rules: {}, actions: {}, general: '' });

function options(list, current) {
  return list.map((item) => html`<option value="${item.value}" ${String(item.value) === String(current) ? 'selected' : ''}>${item.label}</option>`);
}

/**
 * The editing surface of one filter. It changes `draft` in place (rule and action objects keep their identity) and calls
 * `onChange` after every edit.
 * @param {{draft: object, capabilities: string[], features: object, mailboxes: {value: string, label: string}[], labels: Record<string, string[]>, constraints: object, onChange?: () => void}} input
 * @returns {{element: HTMLElement, repaint: () => void, check: () => boolean}} `check` validates, shows the messages and says whether the filter is valid
 */
export function createFilterEditor({ draft, capabilities, features, mailboxes, labels, constraints, onChange }) {
  let errors = NO_ERRORS();
  const methods = methodChoices(capabilities, features);
  const labelFlags = Object.entries(labels ?? {}).map(([value, entry]) => ({ value, label: Array.isArray(entry) ? entry[0] : value }));
  const flags = [...FLAG_CHOICES, ...labelFlags];
  const element = document.createElement('div');
  element.className = 'filter-editor';

  const error = (message) => (message ? html`<span class="field-error" role="alert">${message}</span>` : '');

  const ruleRow = (rule, index) => html`<div class="rule-row">
    <div class="field"><select class="text-field" aria-label="Rule field" data-path="rules.${index}.field" data-rerender>${options(fieldChoices(capabilities), rule.field)}</select></div>
    ${rule.field === 'header' ? html`<div class="field"><input class="text-field" type="text" placeholder="Header name" aria-label="Header name" value="${rule.custom_header ?? ''}" data-path="rules.${index}.custom_header">${error(errors.rules[index]?.custom_header)}</div>` : ''}
    <div class="field"><select class="text-field" aria-label="Rule operator" data-path="rules.${index}.operator">${options(operatorChoices(rule.field, capabilities), rule.operator)}</select></div>
    <div class="field grow"><input class="text-field" type="${rule.field === 'size' ? 'number' : 'text'}" ${rule.field === 'size' ? 'min="0"' : ''} placeholder="Value" aria-label="Value" value="${rule.value ?? ''}" data-path="rules.${index}.value">${error(errors.rules[index]?.value)}</div>
    <button type="button" class="icon-button" aria-label="Remove condition" data-remove-rule="${index}"><span data-icon="trash"></span></button>
  </div>`;

  const argumentField = (action, index) => {
    const path = `actions.${index}.argument`;
    switch (action.method) {
      case 'fileinto':
        return html`<select class="text-field" aria-label="Mailbox" data-path="${path}">${action.argument ? '' : html`<option value="" selected disabled>Choose a mailbox...</option>`}${options(mailboxes.some((box) => box.value === action.argument) || !action.argument ? mailboxes : [...mailboxes, { value: action.argument, label: action.argument }], action.argument)}</select>`;
      case 'addflag':
        return html`<select class="text-field" aria-label="Flag" data-path="${path}">${action.argument ? '' : html`<option value="" selected disabled>Choose a flag...</option>`}${options(flags, action.argument)}</select>`;
      case 'reject':
        return html`<textarea class="text-field" rows="2" aria-label="Reject message" placeholder="Message" data-path="${path}">${action.argument ?? ''}</textarea>`;
      default:
        return html`<input class="text-field" type="email" placeholder="Email address" aria-label="Email address" value="${action.argument ?? ''}" data-path="${path}">`;
    }
  };

  const actionRow = (action, index, count) => html`<div class="rule-row action-row">
    <div class="reorder"><button type="button" class="icon-button tiny" aria-label="Move action up" data-move-action="${index}:-1" ${index === 0 ? 'disabled' : ''}><span data-icon="chevron-up" class="sm"></span></button><button type="button" class="icon-button tiny" aria-label="Move action down" data-move-action="${index}:1" ${index === count - 1 ? 'disabled' : ''}><span data-icon="chevron-down" class="sm"></span></button></div>
    <div class="field"><select class="text-field" aria-label="Action" data-path="actions.${index}.method" data-rerender>${options(methods.some((method) => method.value === action.method) ? methods : [...methods, { value: action.method, label: action.method }], action.method)}</select></div>
    ${ARGUMENT_FREE_METHODS.has(action.method) ? '' : html`<div class="field grow">${argumentField(action, index)}${error(errors.actions[index])}</div>`}
    <button type="button" class="icon-button" aria-label="Remove action" data-remove-action="${index}"><span data-icon="trash"></span></button>
  </div>`;

  const markup = () => html`
    <div class="field"><label class="field-label" for="filter-name">Filter name</label><input class="text-field" id="filter-name" type="text" value="${draft.name ?? ''}" data-path="name" placeholder="Filter name">${error(errors.name)}</div>
    <div class="field"><label class="field-label" for="filter-match">For incoming messages that</label><select class="text-field" id="filter-match" data-path="match" data-rerender>${options(MATCH_MODES, draft.match)}</select></div>
    ${draft.match === 'allmessages' ? '' : html`<div class="rule-block"><h4>Conditions</h4>${(draft.rules ?? []).map(ruleRow)}<button type="button" class="btn small soft" data-add-rule><span data-icon="plus" class="sm"></span>Add a condition</button></div>`}
    <div class="rule-block"><h4>Perform these actions</h4>${(draft.actions ?? []).map((action, index, list) => actionRow(action, index, list.length))}<button type="button" class="btn small soft" data-add-action><span data-icon="plus" class="sm"></span>Add an action</button></div>
    ${errors.general ? html`<p class="field-error" role="alert">${errors.general}</p>` : ''}`;

  function paint() {
    const focused = document.activeElement?.dataset?.path;
    render(element, markup());
    iconize(element);
    if (focused && element.contains(document.activeElement) === false) element.querySelector(`[data-path="${focused}"]`)?.focus();
  }

  const apply = (control) => {
    const path = control.dataset.path;
    setPath(draft, path, control.value);
    const [group, index] = path.split('.');
    if (group === 'rules') coerceRule(draft.rules[Number(index)], capabilities);
    if (group === 'actions' && path.endsWith('.method')) {
      draft.actions[Number(index)].argument = '';
      coerceAction(draft.actions[Number(index)]);
    }
  };
  element.addEventListener('input', (event) => {
    if (event.target instanceof HTMLElement && event.target.dataset.path && !('rerender' in event.target.dataset)) {
      setPath(draft, event.target.dataset.path, event.target.value);
      onChange?.();
    }
  });
  element.addEventListener('change', (event) => {
    const control = event.target;
    if (!(control instanceof HTMLElement) || !control.dataset.path) return;
    apply(control);
    if ('rerender' in control.dataset) paint();
    onChange?.();
  });
  element.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('button') : null;
    if (!button) return;
    if ('addRule' in button.dataset) draft.rules = [...(draft.rules ?? []), { ...NEW_RULE }];
    else if ('removeRule' in button.dataset) draft.rules.splice(Number(button.dataset.removeRule), 1);
    else if ('addAction' in button.dataset) draft.actions = [...(draft.actions ?? []), { method: methods[0]?.value ?? 'keep', argument: '' }].map((action) => {
      coerceAction(action);
      return action;
    });
    else if ('removeAction' in button.dataset) draft.actions.splice(Number(button.dataset.removeAction), 1);
    else if ('moveAction' in button.dataset) {
      const [from, step] = button.dataset.moveAction.split(':').map(Number);
      moveItem(draft.actions, from, from + step);
    } else return;
    event.preventDefault();
    errors = NO_ERRORS();
    paint();
    onChange?.();
  });
  paint();

  return {
    element,
    repaint: paint,
    check() {
      errors = validateFilter(draft, constraints);
      paint();
      return !filterHasErrors(errors);
    },
  };
}

/**
 * @param {{filter: object, isNew: boolean, capabilities: string[], features: object, mailboxes: {value: string, label: string}[], labels: Record<string, string[]>, constraints: object}} input
 * @returns {Promise<object|null>}
 */
export function editFilter({ filter, isNew, capabilities, features, mailboxes, labels, constraints }) {
  return new Promise((resolve) => {
    const draft = clone(filter);
    let settled = false;
    const finish = (value) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    const editor = createFilterEditor({ draft, capabilities, features, mailboxes, labels, constraints });
    openModal({
      title: isNew ? 'New filter' : 'Edit filter',
      size: 'wide',
      body: editor.element,
      actions: [
        { label: 'Cancel', onClick: () => finish(null) },
        {
          label: 'OK',
          kind: 'primary',
          onClick() {
            if (!editor.check()) throw new Error('Fix the highlighted fields.');
            finish(draft);
            return true;
          },
        },
      ],
      onClose: () => finish(null),
    });
    if (!getPath(draft, 'name')) editor.element.querySelector('#filter-name')?.focus();
  });
}
