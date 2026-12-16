/** Actions on existing events and tasks: choosing "this occurrence or all", deleting, completing tasks. */
import { html } from '../../core/dom.js';
import { confirmDialog, errorMessage, openModal, toast } from '../../core/ui.js';
import { deleteItem, fetchItem, saveItem } from './api.js';
import { buildSavePayload, markCompleted, modelFromView } from './event-model.js';
import { isoDay } from './dates.js';

/**
 * Asks whether a change applies to one occurrence of a repeating item or to all of them
 * (the two choices SOGo's occurrence URLs allow; SOGo has no "this and following").
 * @returns {Promise<'one'|'all'|null>} null when the person cancels
 */
export function chooseScope({ title, message, oneLabel = 'Only this occurrence', allLabel = 'All occurrences' }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    openModal({
      title,
      body: html`<p class="modal-message">${message}</p>`,
      actions: [
        { label: 'Cancel', onClick: () => finish(null) },
        { label: allLabel, onClick: () => finish('all') },
        { label: oneLabel, kind: 'primary', onClick: () => finish('one') },
      ],
      onClose: () => finish(null),
    });
  });
}

/**
 * Deletes an event or task after confirmation. Occurrences of a repeating item can be deleted one at a time.
 * @param {{reload: () => Promise<void>}} app
 * @param {{kind: string, pid: string, id: string, occurrenceId?: string|null, title: string, recurring?: boolean}} item
 * @returns {Promise<boolean>} true when something was deleted
 */
export async function deleteWithConfirmation(app, item) {
  let target = { occurrenceId: null };
  if (item.occurrenceId) {
    const scope = await chooseScope({ title: 'Delete a repeating item', message: `"${item.title}" repeats. What do you want to delete?`, oneLabel: 'Only this occurrence' });
    if (!scope) return false;
    target = { occurrenceId: scope === 'one' ? item.occurrenceId : null };
  } else {
    const confirmed = await confirmDialog({
      title: `Delete ${item.kind === 'task' ? 'task' : 'event'}`,
      message: item.recurring ? `Delete "${item.title}" and all its repeats?` : `Delete "${item.title}"?`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!confirmed) return false;
  }
  try {
    await deleteItem(item.pid, item.id, target.occurrenceId);
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  }
  toast(item.kind === 'task' ? 'Task deleted' : 'Event deleted');
  await app.reload();
  return true;
}

/**
 * Marks a task completed or reopens it by loading it, changing status and saving the whole task, as
 * SOGo's list does (js Component.service.js markAsCompleted). Reopening follows the commented-out
 * changeStatus action in UIxTaskEditor.m: not completed, 0 percent, in progress.
 * @returns {Promise<boolean>} true when saved
 */
export async function setTaskDone(app, pid, id, done) {
  try {
    const model = modelFromView(await fetchItem(pid, id), app.state.defaults);
    const today = isoDay(app.state.today);
    const next = done ? markCompleted(model, today) : { ...model, status: 'in-process', percentComplete: 0, completedDate: '' };
    await saveItem(next, buildSavePayload(next));
  } catch (error) {
    toast(errorMessage(error), 'error');
    return false;
  }
  await app.reload();
  return true;
}
