/** Dialogs and menus for managing calendars: create, properties, web calendars, subscribe, import, export, sharing, links, delete. */
import { html, on } from '../../core/dom.js';
import { confirmDialog, errorMessage, openModal, toast } from '../../core/ui.js';
import {
  addWebCalendar,
  createCalendar,
  deleteCalendar,
  exportUrl,
  importCalendar,
  reloadWebCalendar,
  saveActivation,
  saveCalendarProperties,
  setWebCredentials,
  unsubscribeCalendar,
} from './api.js';
import { COLOR_PALETTE, activationPayload, allCalendars, calendarLinks, exportRequest, normalizeColor, propertiesPayload } from './calendars.js';
import { isValidEmail } from './event-model.js';
import { openAclDialog } from '../dav/acl-dialog.js';
import { openLinksDialog } from '../dav/links-dialog.js';
import { openSubscribeDialog } from '../dav/subscribe-dialog.js';
import { subscribeToFolder } from '../dav/users.js';
import { ApiError } from '../../core/api.js';

const HTTP_UNAUTHORIZED = 401;
const PERSONAL_ID = 'personal';

/** Asks for a name and creates a calendar. */
export function openNewCalendarDialog(app) {
  openModal({
    title: 'New calendar',
    body: html`<div><label class="field-label" for="calName">Name of the calendar</label><input id="calName" class="text-field" type="text" autocomplete="off" required></div>`,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Create',
        kind: 'primary',
        onClick: async (_event, dialog) => {
          const name = dialog.root.querySelector('#calName').value.trim();
          if (name === '') throw new Error('Enter a name for the calendar.');
          await createCalendar(name);
          toast('Calendar created');
          await app.reload({ calendars: true });
        },
      },
    ],
  });
}

function colorPickerMarkup(color) {
  return html`<div class="color-picker" role="radiogroup" aria-label="Calendar colour">${COLOR_PALETTE.map(
      (value) => html`<label class="color-option" style="--cal:${value}" title="${value}"><input type="radio" name="calColor" value="${value}" ${value === color ? 'checked' : ''}><span></span></label>`,
    )}<label class="color-custom" title="Pick another colour"><span class="sr-only">Custom colour</span><input type="color" data-custom-color value="${color.toLowerCase()}"></label></div>`;
}

/** Edits the properties of one calendar. */
function openPropertiesDialog(app, calendar) {
  const form = {
    name: calendar.name,
    color: calendar.color,
    includeInFreeBusy: calendar.includeInFreeBusy,
    showAlarms: calendar.showAlarms,
    showTasks: calendar.showTasks,
    synchronize: Boolean(calendar.synchronize),
    reloadOnLogin: calendar.reloadOnLogin,
    notifyPersonal: calendar.notifications?.personal ?? false,
    notifyExternal: calendar.notifications?.external ?? false,
    notifyUser: calendar.notifications?.notifyUser ?? false,
    notifiedUser: calendar.notifiedUser,
  };
  const body = document.createElement('div');
  body.className = 'properties-dialog';
  const check = (field, label, disabled = false) =>
    html`<label class="inline-check"><input type="checkbox" data-prop="${field}" ${form[field] ? 'checked' : ''} ${disabled ? 'disabled' : ''}> ${label}</label>`;
  body.innerHTML = String(html`
    <div><label class="field-label" for="calPropName">Name</label><input id="calPropName" class="text-field" type="text" data-prop="name" value="${form.name}" ${calendar.isSubscription ? 'disabled' : ''}></div>
    <div><span class="field-label">Colour</span>${colorPickerMarkup(form.color)}</div>
    <div class="check-stack">
      ${check('includeInFreeBusy', 'Include in free/busy')}
      ${check('showAlarms', 'Show alarms')}
      ${check('showTasks', 'Show tasks')}
      ${calendar.synchronize !== null && !calendar.isWeb ? check('synchronize', 'Synchronize with phones using Microsoft ActiveSync', calendar.id === PERSONAL_ID) : ''}
      ${calendar.isWeb ? check('reloadOnLogin', 'Reload when I sign in') : ''}
    </div>
    ${
      calendar.notifications && calendar.isOwned && !calendar.isWeb
        ? html`<div class="check-stack">
            ${check('notifyPersonal', 'Email me when I change my calendar')}
            ${check('notifyExternal', 'Email me when someone else changes my calendar')}
            ${check('notifyUser', 'When I change my calendar, also email')}
            <input class="text-field" type="email" aria-label="Email address to notify" placeholder="Email address" data-prop="notifiedUser" value="${form.notifiedUser}">
          </div>`
        : ''
    }`);
  on(body, 'input', '[data-prop]', (_event, control) => {
    form[control.dataset.prop] = control instanceof HTMLInputElement && control.type === 'checkbox' ? control.checked : control.value;
  });
  on(body, 'change', '[data-prop]', (_event, control) => {
    form[control.dataset.prop] = control instanceof HTMLInputElement && control.type === 'checkbox' ? control.checked : control.value;
  });
  on(body, 'change', 'input[name="calColor"]', (_event, radio) => {
    form.color = radio.value;
  });
  on(body, 'input', '[data-custom-color]', (_event, input) => {
    form.color = normalizeColor(input.value);
    for (const radio of body.querySelectorAll('input[name="calColor"]')) radio.checked = false;
  });
  openModal({
    title: `Properties of ${calendar.name}`,
    body,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Save',
        kind: 'primary',
        onClick: async () => {
          if (!calendar.isSubscription && form.name.trim() === '') throw new Error('Enter a name for the calendar.');
          if (form.notifyUser && !isValidEmail(form.notifiedUser)) throw new Error('Enter a valid email address to notify.');
          await saveCalendarProperties(calendar.id, propertiesPayload(form, calendar));
          toast('Calendar saved');
          await app.reload({ calendars: true });
        },
      },
    ],
  });
}

function openCredentialsDialog(app, calendar, url) {
  const host = (() => {
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  })();
  openModal({
    title: `Sign in to ${host}`,
    body: html`<p class="modal-message">This web calendar needs a user name and password.</p>
      <div><label class="field-label" for="webUser">User name</label><input id="webUser" class="text-field" type="text" autocomplete="off"></div>
      <div><label class="field-label" for="webPassword">Password</label><input id="webPassword" class="text-field" type="password" autocomplete="off"></div>`,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Sign in',
        kind: 'primary',
        onClick: async (_event, dialog) => {
          const username = dialog.root.querySelector('#webUser').value.trim();
          const password = dialog.root.querySelector('#webPassword').value;
          if (!username || !password) throw new Error('Enter both a user name and a password.');
          await setWebCredentials(calendar.id, username, password);
          try {
            await reloadWebCalendar(calendar.id);
          } catch (error) {
            if (error instanceof ApiError && error.status === HTTP_UNAUTHORIZED) throw new Error('Wrong user name or password.', { cause: error });
            throw error;
          }
          toast('Web calendar added');
          await app.reload({ calendars: true });
        },
      },
    ],
  });
}

/** Subscribes to an .ics address. A feed that asks for a login opens the sign-in dialog (js CalendarsController addWebCalendar). */
function openWebCalendarDialog(app) {
  openModal({
    title: 'Subscribe to a web calendar',
    body: html`<div><label class="field-label" for="webUrl">URL of the calendar</label><input id="webUrl" class="text-field" type="url" inputmode="url" placeholder="https://example.com/calendar.ics" autocomplete="off" required>
      <span class="field-hint">Use the address of an .ics file.</span></div>`,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Subscribe',
        kind: 'primary',
        onClick: async (_event, dialog) => {
          const url = dialog.root.querySelector('#webUrl').value.trim();
          if (!/^https?:\/\//i.test(url)) throw new Error('Enter a web address starting with http:// or https://.');
          if (allCalendars(app.state.calendars).some((calendar) => calendar.urls.webCalendarURL === url)) throw new Error('You are already subscribed to this calendar.');
          const created = await addWebCalendar(url);
          try {
            await reloadWebCalendar(created.id);
          } catch (error) {
            if (error instanceof ApiError && error.status === HTTP_UNAUTHORIZED) {
              await app.reload({ calendars: true });
              openCredentialsDialog(app, { id: created.id }, url);
              return;
            }
            throw error;
          }
          toast('Web calendar added');
          await app.reload({ calendars: true });
        },
      },
    ],
  });
}

/** Subscribes to a calendar another user shares. */
function openSubscribeCalendarDialog(app) {
  openSubscribeDialog({
    kind: 'calendar',
    onSelect: async (folder) => {
      await subscribeToFolder(folder);
      await app.reload({ calendars: true });
    },
  });
}

/** Uploads an .ics file into a calendar. */
function openImportDialog(app, calendar) {
  openModal({
    title: `Import into ${calendar.name}`,
    body: html`<div><label class="field-label" for="importFile">Choose an .ics file</label><input id="importFile" class="text-field" type="file" accept=".ics,text/calendar,text/plain"></div>
      <p class="field-hint">Events and tasks in the file are added to this calendar.</p>`,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Import',
        kind: 'primary',
        onClick: async (_event, dialog) => {
          const file = dialog.root.querySelector('#importFile').files?.[0];
          if (!file) throw new Error('Choose a file first.');
          if (!/\.ics$/i.test(file.name) && !file.type.startsWith('text')) throw new Error('Only .ics calendar files can be imported.');
          const result = await importCalendar(calendar.id, file);
          const count = Number(result?.imported) || 0;
          toast(count === 0 ? 'No events were imported.' : `${count} ${count === 1 ? 'event was' : 'events were'} imported.`, count === 0 ? 'error' : 'success');
          await app.reload({ calendars: true });
        },
      },
    ],
  });
}

/** Starts a download of the calendar as .ics. */
function exportCalendar(calendar) {
  const request = exportRequest(calendar);
  const link = document.createElement('a');
  link.href = exportUrl(request);
  link.download = request.fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

async function removeCalendar(app, calendar) {
  const verb = calendar.isSubscription ? 'Unsubscribe from' : 'Delete';
  const message = calendar.isSubscription
    ? `Stop showing "${calendar.name}"? The calendar stays with its owner.`
    : `Delete "${calendar.name}" and everything in it? This cannot be undone.`;
  if (!(await confirmDialog({ title: `${verb} calendar`, message, confirmLabel: verb, danger: true }))) return;
  try {
    await (calendar.isSubscription ? unsubscribeCalendar(calendar.id) : deleteCalendar(calendar.id));
    toast(calendar.isSubscription ? 'Unsubscribed' : 'Calendar deleted');
    await app.reload({ calendars: true });
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

/** Shows only one calendar, or all of them (SOGo's "show only this calendar" and "show all calendars"). */
async function setActivation(app, mutate) {
  const calendars = allCalendars(app.state.calendars);
  const previous = calendars.map((calendar) => calendar.active);
  mutate(calendars);
  app.renderSide();
  try {
    await saveActivation(activationPayload(calendars));
  } catch (error) {
    calendars.forEach((calendar, index) => {
      calendar.active = previous[index];
    });
    app.renderSide();
    toast(errorMessage(error), 'error');
    return;
  }
  await app.reload();
}

/** Menu items for one calendar. */
export function calendarMenuItems(app, calendar) {
  const items = [
    { label: 'Show only this calendar', icon: 'eye', onSelect: () => void setActivation(app, (all) => all.forEach((item) => (item.active = item.id === calendar.id))) },
    { label: 'Show all calendars', icon: 'grid', onSelect: () => void setActivation(app, (all) => all.forEach((item) => (item.active = true))) },
    { separator: true },
    { label: 'Properties', icon: 'sliders', onSelect: () => openPropertiesDialog(app, calendar) },
  ];
  if (calendar.isOwned && !calendar.isWeb) {
    items.push({ label: 'Sharing', icon: 'share', onSelect: () => void openAclDialog({ kind: 'calendar', title: calendar.name, folderPath: ['Calendar', calendar.id] }) });
  }
  items.push({ label: 'Links', icon: 'link', onSelect: () => openLinksDialog({ title: `Links for ${calendar.name}`, links: calendarLinks(calendar) }) });
  if (calendar.isWeb) {
    items.push({
      label: 'Reload from the web',
      icon: 'refresh',
      onSelect: async () => {
        try {
          await reloadWebCalendar(calendar.id);
          toast('Calendar reloaded');
          await app.reload();
        } catch (error) {
          if (error instanceof ApiError && error.status === HTTP_UNAUTHORIZED) openCredentialsDialog(app, calendar, calendar.urls.webCalendarURL ?? '');
          else toast(errorMessage(error), 'error');
        }
      },
    });
  } else {
    items.push({ label: 'Export as .ics', icon: 'download', onSelect: () => exportCalendar(calendar) });
    if (calendar.canCreate) items.push({ label: 'Import events', icon: 'upload', onSelect: () => openImportDialog(app, calendar) });
  }
  items.push({ separator: true });
  items.push({
    label: calendar.isSubscription ? 'Unsubscribe' : 'Delete calendar',
    icon: 'trash',
    danger: true,
    disabled: calendar.id === PERSONAL_ID && calendar.isOwned,
    onSelect: () => void removeCalendar(app, calendar),
  });
  return items;
}

/** Menu items of the calendars card header. */
export function calendarsMenuItems(app) {
  return [
    { label: 'Subscribe to a shared calendar', icon: 'users', onSelect: () => openSubscribeCalendarDialog(app) },
    { label: 'Subscribe to a web calendar', icon: 'rss', onSelect: () => openWebCalendarDialog(app) },
    { separator: true },
    { label: 'Show all calendars', icon: 'grid', onSelect: () => void setActivation(app, (all) => all.forEach((item) => (item.active = true))) },
  ];
}
