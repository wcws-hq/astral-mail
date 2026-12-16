/**
 * Task list logic: filters, sorting and labels. The filters map to the `filterpopup` and `show_completed`
 * parameters of taskslist (UI/Scheduler/UIxCalListingActions.m tasksListAction, js/Scheduler/Component.service.js).
 */

/**
 * Filters of the task list. `query` is sent to taskslist; `keep` filters the answer further, because the
 * server has no "completed only" filter (it either hides or shows completed tasks).
 */
export const TASK_FILTERS = [
  { id: 'open', label: 'Open', query: { filterpopup: 'view_incomplete', show_completed: 0 } },
  { id: 'notstarted', label: 'Not started', query: { filterpopup: 'view_not_started', show_completed: 0 } },
  { id: 'overdue', label: 'Overdue', query: { filterpopup: 'view_overdue', show_completed: 0 } },
  { id: 'completed', label: 'Completed', query: { filterpopup: 'view_all', show_completed: 1 }, keep: (task) => task.status === 'completed' },
  { id: 'all', label: 'All', query: { filterpopup: 'view_all', show_completed: 1 } },
];
const DEFAULT_TASK_FILTER = 'open';

/** Sort fields accepted by taskslist. */
export const TASK_SORTS = [
  { id: 'end', label: 'Due date' },
  { id: 'priority', label: 'Priority' },
  { id: 'title', label: 'Title' },
  { id: 'status', label: 'Status' },
  { id: 'calendarName', label: 'Calendar' },
];
export const DEFAULT_TASK_SORT = 'end';

/**
 * The filter to start with. SOGo remembers the last `filterpopup` value in settings.Calendar.TasksFilterState
 * every time taskslist is called; this maps it back to one of our filters.
 */
export function taskFilterFromStored(value) {
  const found = TASK_FILTERS.find((filter) => filter.query.filterpopup === value && filter.id !== 'completed');
  return found?.id ?? DEFAULT_TASK_FILTER;
}

/** Query parameters for taskslist. */
export function taskQuery(filterId, sort = DEFAULT_TASK_SORT, ascending = true) {
  const filter = TASK_FILTERS.find((item) => item.id === filterId) ?? TASK_FILTERS[0];
  return { ...filter.query, sort, asc: ascending ? 1 : 0 };
}

/** Applies the part of a filter the server cannot do. */
export function applyTaskFilter(tasks, filterId) {
  const keep = TASK_FILTERS.find((item) => item.id === filterId)?.keep;
  return keep ? tasks.filter(keep) : tasks;
}

/** Wording for the status class the server computes ("completed", "overdue", "duetoday", "duelater"). */
export function taskStatusText(task) {
  if (task.status === 'cancelled') return 'Cancelled';
  if (task.status === 'completed' || task.flag === 'completed') return 'Completed';
  if (task.flag === 'overdue') return 'Overdue';
  if (task.flag === 'duetoday') return 'Due today';
  if (task.status === 'in-process') return 'In progress';
  return task.status === 'needs-action' ? 'Not started' : '';
}

/** Priority wording (js ComponentController priorityLevel): 1 to 4 high, 5 normal, 6 to 9 low, 0 none. */
export function priorityLabel(priority) {
  if (!priority) return '';
  if (priority > 5) return 'Low';
  return priority === 5 ? 'Normal' : 'High';
}

export function isTaskDone(task) {
  return task.status === 'completed';
}
