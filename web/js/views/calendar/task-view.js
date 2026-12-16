/** The task list: filters, sorting, completion toggle and row actions. */
import { html } from '../../core/dom.js';
import { colorStyle } from './event-chip.js';
import { TASK_FILTERS, TASK_SORTS, applyTaskFilter, isTaskDone, priorityLabel, taskStatusText } from './tasks.js';

/**
 * Markup of the tasks view body.
 * @param {object} state calendar state
 */
export function taskMarkup(state) {
  const tasks = applyTaskFilter(state.tasks, state.taskFilter);
  const toolbar = html`<div class="task-toolbar">
    <div class="filter-row" role="group" aria-label="Task filter">${TASK_FILTERS.map(
      (filter) => html`<button type="button" class="filter-chip ${filter.id === state.taskFilter ? 'active' : ''}" data-task-filter="${filter.id}" aria-pressed="${filter.id === state.taskFilter}">${filter.label}</button>`,
    )}</div>
    <div class="task-sort">
      <label class="sr-only" for="taskSort">Sort tasks by</label>
      <select id="taskSort" class="text-field compact" data-task-sort>${TASK_SORTS.map((sort) => html`<option value="${sort.id}" ${sort.id === state.taskSort ? 'selected' : ''}>${sort.label}</option>`)}</select>
      <button type="button" class="icon-button outlined" data-task-direction aria-label="${state.taskAscending ? 'Sorted ascending, switch to descending' : 'Sorted descending, switch to ascending'}" title="${state.taskAscending ? 'Ascending' : 'Descending'}"><span data-icon="${state.taskAscending ? 'chevron-up' : 'chevron-down'}"></span></button>
    </div>
  </div>`;
  if (tasks.length === 0) {
    return html`${toolbar}<div class="empty-state"><span class="empty-icon"><span data-icon="check-square"></span></span><b>No tasks here</b><p>Tasks you add show up in this list.</p><p><button type="button" class="btn soft small" data-new-task><span data-icon="plus"></span> New task</button></p></div>`;
  }
  return html`${toolbar}<ul class="task-list">${tasks.map((task) => taskRow(state, task))}</ul>`;
}

function taskRow(state, task) {
  const done = isTaskDone(task);
  const status = taskStatusText(task);
  const priority = priorityLabel(task.priority);
  return html`<li class="task-row ${done ? 'done' : ''} ${task.flag === 'overdue' ? 'overdue' : ''}" style="${colorStyle(state, task)}">
    <input type="checkbox" class="task-check" data-task-toggle="${task.pid}/${task.id}" aria-label="Mark &quot;${task.title}&quot; as ${done ? 'not completed' : 'completed'}" ${done ? 'checked' : ''} ${task.editable ? '' : 'disabled'}>
    <button type="button" class="task-main" data-open-task="${task.pid}/${task.id}">
      <b>${task.title || '(no title)'}</b>
      <small>${[task.calendarName, task.location].filter(Boolean).join(' · ')}</small>
    </button>
    <span class="task-meta">
      ${task.categories.slice(0, 2).map((name) => html`<span class="contact-pill">${name}</span>`)}
      ${priority ? html`<span class="mail-tag ${priority === 'High' ? 'orange' : ''}">${priority}</span>` : ''}
      ${task.dueLabel ? html`<span class="task-due">${task.dueLabel}</span>` : ''}
      ${status ? html`<span class="task-status ${task.flag}">${status}</span>` : ''}
    </span>
  </li>`;
}
