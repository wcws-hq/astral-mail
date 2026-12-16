/**
 * Every SOGo request the calendar area makes. Each function names the SOGo source it was derived from
 * (paths are relative to /SOGo/so/<user>/). Nothing here has been checked against a live SOGo server.
 */
import { sogo } from '../../core/api.js';
import { dayKey } from './dates.js';

const CALENDAR = 'Calendar';

function itemPath(pid, id, occurrenceId) {
  return occurrenceId ? [CALENDAR, pid, id, occurrenceId] : [CALENDAR, pid, id];
}

/** GET Calendar/calendarslist. UI/Scheduler/UIxCalendarSelector.m calendarsListAction. */
export function fetchCalendars() {
  return sogo.get([CALENDAR, 'calendarslist']);
}

/** POST Calendar/createFolder {name}. UI/Common/UIxParentFolderActions.m createFolderAction. */
export function createCalendar(name) {
  return sogo.post([CALENDAR, 'createFolder'], { name });
}

/** POST Calendar/saveFoldersActivation {<id>: 0|1}. js/Scheduler/Calendar.service.js saveFoldersActivation. */
export function saveActivation(payload) {
  return sogo.post([CALENDAR, 'saveFoldersActivation'], payload);
}

/** POST Calendar/<id>/save. UI/Scheduler/UIxCalendarProperties.m savePropertiesAction. */
export function saveCalendarProperties(id, payload) {
  return sogo.post([CALENDAR, id, 'save'], payload);
}

/** GET Calendar/<id>/delete. js/Common/Resource.service.js remove, used by Calendar.service.js $delete. */
export function deleteCalendar(id) {
  return sogo.get([CALENDAR, id, 'delete']);
}

/** GET Calendar/<id>/unsubscribe. js/Scheduler/Calendar.service.js $delete for subscriptions. */
export function unsubscribeCalendar(id) {
  return sogo.get([CALENDAR, id, 'unsubscribe']);
}

/** POST Calendar/addWebCalendar {url}. UI/Scheduler/UIxCalMainActions.m addWebCalendarAction. */
export function addWebCalendar(url) {
  return sogo.post([CALENDAR, 'addWebCalendar'], { url });
}

/** GET Calendar/<id>/reload. UI/Scheduler/UIxCalFolderActions.m reloadAction. A 401 means the feed needs a login. */
export function reloadWebCalendar(id) {
  return sogo.get([CALENDAR, id, 'reload']);
}

/** POST Calendar/<id>/set-credentials. js/Scheduler/Calendar.service.js setCredentials. */
export function setWebCredentials(id, username, password) {
  return sogo.post([CALENDAR, id, 'set-credentials'], { username, password });
}

/** POST Calendar/<id>/import (multipart). UI/Scheduler/UIxCalFolderActions.m importAction; the field name is not read by SOGo. */
export function importCalendar(id, file) {
  const form = new FormData();
  form.append('file', file);
  return sogo.upload([CALENDAR, id, 'import'], form);
}

/** URL to download a calendar as .ics (GET <owner>/Calendar/<id>.ics/export). UIxCalFolderActions.m exportAction. */
export function exportUrl({ path, owner }) {
  return sogo.url(path, undefined, owner);
}

/**
 * GET Calendar/eventsblocks?view=&sd=&ed=. UIxCalListingActions.m eventsBlocksAction. Only the events are used;
 * SOGo's server-side column layout (blocks) is ignored because the grid is laid out in the browser.
 * @param {'dayview'|'weekview'|'monthview'} view
 */
export function fetchEventsBlocks(view, firstDay, lastDay) {
  return sogo.get([CALENDAR, 'eventsblocks'], { view, sd: dayKey(firstDay), ed: dayKey(lastDay) });
}

/**
 * GET Calendar/eventslist with a time filter, sort and optional search. UIxCalListingActions.m eventsListAction.
 * @param {{filterpopup: string, sort?: string, asc?: number, search?: string, value?: string, day?: string}} query
 */
export function fetchEventsList(query) {
  return sogo.get([CALENDAR, 'eventslist'], query);
}

/** GET Calendar/taskslist. UIxCalListingActions.m tasksListAction. */
export function fetchTasks(query) {
  return sogo.get([CALENDAR, 'taskslist'], query);
}

/** GET Calendar/alarmslist?browserTime=<epoch seconds>. UIxCalListingActions.m alarmsListAction (alarms of the next 48 hours). */
export function fetchAlarms(nowSeconds) {
  return sogo.get([CALENDAR, 'alarmslist'], { browserTime: nowSeconds });
}

/** GET Calendar/<pid>/<id>[/<occurrence>]/view. UIxAppointmentEditor.m / UIxTaskEditor.m viewAction. */
export function fetchItem(pid, id, occurrenceId) {
  return sogo.get([...itemPath(pid, id, occurrenceId), 'view']);
}

/**
 * Triggers an alarm: marks it as triggered and returns the item (view with resetAlarm=yes), or snoozes it
 * (view with snoozeAlarm=<minutes>). UIxAppointmentEditor.m viewAction; js/Preferences/Preferences.service.js showAlarm.
 */
export function fetchItemForAlarm(pid, id, { snoozeMinutes } = {}) {
  const query = snoozeMinutes ? { snoozeAlarm: snoozeMinutes } : { resetAlarm: 'yes' };
  return sogo.get([...itemPath(pid, id), 'view'], query);
}

/** GET Calendar/<pid>/newguid -> {id, pid}. UI/Common/UIxFolderActions.m newguidAction. */
export function newGuid(pid) {
  return sogo.get([CALENDAR, pid, 'newguid']);
}

/**
 * Saves an event or task. New items use saveAsAppointment / saveAsTask on a fresh id from newguid; existing ones use save.
 * UIxAppointmentEditor.m saveAction, UIxTaskEditor.m saveAction, js/Scheduler/Component.service.js $save.
 */
export function saveItem(model, payload) {
  const action = model.isNew ? (model.kind === 'task' ? 'saveAsTask' : 'saveAsAppointment') : 'save';
  return sogo.post([...itemPath(model.pid, model.id, model.occurrenceId), action], payload);
}

/** GET Calendar/<pid>/<id>[/<occurrence>]/delete. UIxOccurenceEditor.m deleteAction and UI/Common UIxObjectActions delete. */
export function deleteItem(pid, id, occurrenceId) {
  return sogo.get([...itemPath(pid, id, occurrenceId), 'delete']);
}

/** POST .../rsvpAppointment. UIxAppointmentEditor.m rsvpAction. */
export function rsvp(pid, id, occurrenceId, payload) {
  return sogo.post([...itemPath(pid, id, occurrenceId), 'rsvpAppointment'], payload);
}

/** POST .../copy and .../move {destination}. UI/Scheduler/UIxAppointmentActions.m. */
export function copyOrMove(action, pid, id, destination) {
  return sogo.post([CALENDAR, pid, id, action], { destination });
}

/** POST .../adjust {days, start, duration, destination?, ignoreConflicts?}. UIxAppointmentActions.m adjustAction (drag and drop). */
export function adjustItem(pid, id, occurrenceId, payload) {
  return sogo.post([...itemPath(pid, id, occurrenceId), 'adjust'], payload);
}

/** POST Calendar/<pid>/<id>/raw -> the iCalendar text. UIxComponentEditor.m rawAction (js ComponentController toggleRawSource). */
export function fetchRaw(pid, id) {
  return sogo.post([CALENDAR, pid, id, 'raw'], undefined, { expect: 'text' });
}

/**
 * GET <uid>/freebusy.ifb/ajaxRead?sday&eday. js/Scheduler/Attendees.service.js updateFreeBusyAttendee.
 * @param {string} uid attendee's system user id
 */
export function fetchFreeBusy(uid, firstDay, lastDay) {
  return sogo.get(['freebusy.ifb', 'ajaxRead'], { sday: dayKey(firstDay), eday: dayKey(lastDay) }, { owner: uid });
}

/**
 * GET Calendar/UIxAppointmentEditorTemplate as text. SOGo renders the e-mail reminder choice and the Jitsi
 * button into this template only when the server enables them (UIxReminderEditor.m emailAlarmsEnabled,
 * UIxCalMainView.m showJitsiLinkCreation); there is no JSON for these two switches, so the markup is inspected.
 */
export function fetchEditorTemplate() {
  return sogo.get([CALENDAR, 'UIxAppointmentEditorTemplate'], undefined, { expect: 'text' });
}
