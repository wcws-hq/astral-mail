/**
 * Calendar (views, events, tasks, the calendar list, in-page reminders), Contacts (address books, cards, lists) and the
 * contact card drawer.
 *
 * The mock keeps the calendar in UTC (SOGoTimeZone) and shows Monday to Friday only (SOGoCalendarWeekdays; as in SOGo, the
 * grids get no events at all for the hidden days). So every date here is a UTC day, and the events a scenario makes land
 * on a working day of next week, whatever day the suite runs on. Only the reminders are for today: they must be due at once.
 *
 * Not covered here: a reminder that comes due while the page just sits there (the mock's own "Reminder test" fires a
 * minute after the stack starts; waiting for it would be a sleep, so reminders are made due at the moment they are saved
 * instead).
 */
import assert from 'node:assert/strict';
import { waitForToast } from './lib/app.js';
import { PHONE, suite } from './lib/harness.js';
import { until } from './lib/wait.js';

/* ----- days, all in UTC ----- */

const DAY_MS = 86_400_000;
const WORK_DAYS = 5;
const pad = (value, width = 2) => String(value).padStart(width, '0');
const utcDay = (ms) => new Date(Math.floor(ms / DAY_MS) * DAY_MS);
const today = () => utcDay(Date.now());
const addDays = (day, count) => new Date(day.getTime() + count * DAY_MS);
const dayKey = (day) => `${day.getUTCFullYear()}${pad(day.getUTCMonth() + 1)}${pad(day.getUTCDate())}`;
const isoDay = (day) => `${day.getUTCFullYear()}-${pad(day.getUTCMonth() + 1)}-${pad(day.getUTCDate())}`;
const mondayOf = (day) => addDays(day, -((day.getUTCDay() + 6) % 7));
const isWorkDay = (day) => day.getUTCDay() !== 0 && day.getUTCDay() !== 6;
/** Epoch seconds of a time on a day, as the mock stores starts and ends. */
const epoch = (day, hour = 0, minute = 0) => day.getTime() / 1000 + hour * 3600 + minute * 60;
const dayOfEpoch = (seconds) => utcDay(seconds * 1000);
/** The keys of Monday to Friday of the week that starts on `monday`. */
const workWeek = (monday) => Array.from({ length: WORK_DAYS }, (_, index) => dayKey(addDays(monday, index)));
const english = (options) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options });
const monthTitle = (day) => english({ month: 'long', year: 'numeric' }).format(day);
const dayTitle = (day) => english({ weekday: 'long', month: 'long', day: 'numeric' }).format(day);
const addMonths = (day, count) => new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + count, 1));
/** The cells the month grid draws: Monday to Friday of every week that touches the month. */
function monthCells(day) {
  const first = addMonths(day, 0);
  const last = addDays(addMonths(day, 1), -1);
  const cells = [];
  for (let monday = mondayOf(first); monday <= last; monday = addDays(monday, 7)) cells.push(...workWeek(monday));
  return cells;
}
/** Next week's Monday: the week every scenario puts its own events in. */
const nextMonday = () => addDays(mondayOf(today()), 7);

/* ----- forms and dialogs ----- */

const TOP_DIALOG = '#modalRoot .modal-backdrop:last-child .modal-panel';

/** Waits for the dialog with this title to be the one on top. */
function dialogOpen(page, title) {
  return page.waitForFunction((selector, expected) => document.querySelector(`${selector} h3`)?.textContent.trim() === expected, {}, TOP_DIALOG, title);
}

const dialogsClosed = (page) => page.waitForFunction(() => document.querySelector('#modalRoot .modal-backdrop') === null);
const dialogText = (page) => page.$eval(`${TOP_DIALOG} .modal-body`, (node) => node.innerText);

/** Presses the button with this label in the action row of the top dialog. */
const pressDialogButton = (page, label) => press(page, `${TOP_DIALOG} .form-actions button::-p-text(${label})`);

/** Replaces what a text field holds by selecting it all and typing over it. */
async function retype(page, selector, text) {
  await page.focus(selector);
  await page.$eval(selector, (input) => {
    input.select();
  });
  await page.keyboard.type(text);
}

const valueOf = (page, selector) => page.$eval(selector, (input) => input.value);

/** Types a date into a date field key by key, in the order the browser shows day, month and year. */
async function typeDate(page, selector, iso) {
  const [year, month, day] = iso.split('-');
  const order = await page.evaluate(() => new Intl.DateTimeFormat(navigator.language).formatToParts(new Date()).map((part) => part.type).filter((type) => ['day', 'month', 'year'].includes(type)));
  await page.focus(selector);
  await page.keyboard.type(order.map((part) => ({ year, month, day })[part]).join(''));
  assert.equal(await valueOf(page, selector), iso, `the date typed into ${selector}`);
}

/** Types a time ("14:30") into a time field key by key, with AM or PM where the browser shows a 12-hour clock. */
async function typeTime(page, selector, time) {
  const [hour, minute] = time.split(':').map(Number);
  const twelveHour = await page.evaluate(() => new Intl.DateTimeFormat(navigator.language, { hour: 'numeric' }).resolvedOptions().hour12);
  await page.focus(selector);
  await page.keyboard.type(twelveHour ? `${pad(hour % 12 || 12)}${pad(minute)}${hour < 12 ? 'AM' : 'PM'}` : `${pad(hour)}${pad(minute)}`);
  assert.equal(await valueOf(page, selector), time, `the time typed into ${selector}`);
}

const textOf = (page, selector) => page.$eval(selector, (node) => node.textContent.replace(/\s+/g, ' ').trim());
const texts = (page, selector) => page.$$eval(selector, (nodes) => nodes.map((node) => node.textContent.replace(/\s+/g, ' ').trim()));
const waitForText = (page, selector, text) => page.waitForFunction((target, expected) => document.querySelector(target)?.textContent.includes(expected), {}, selector, text);
const gone = (page, selector) => page.waitForFunction((target) => document.querySelector(target) === null, {}, selector);
const hash = (page) => page.evaluate(() => window.location.hash);

/**
 * Clicks an element once it is there and holds still (the app redraws lists while they load), after bringing it to the
 * middle of the window. Puppeteer clicks where the element is without looking at what lies over it: the top bar stays
 * over the page when it scrolls, the phone layout has a bar at the bottom, and the mock's own "Reminder test" pops up in
 * the lower left corner a minute after the stack starts, on whatever page is open then. The middle is clear of all three.
 */
function press(page, selector) {
  return page
    .locator(selector)
    .map((node) => {
      node.scrollIntoView({ block: 'center', behavior: 'instant' });
      return node;
    })
    .click();
}

/* ----- the calendar page ----- */

const calendarTitle = (page) => textOf(page, '#calendarTitle');
const block = (key, title) => `.tg-col[data-col="${key}"] .tg-block[title^="${title}"]`;
const waitForColumns = (page, keys) => page.waitForFunction((expected) => [...document.querySelectorAll('.tg-body .tg-col')].map((node) => node.dataset.col).join() === expected, {}, keys.join());
const waitForMonth = (page, day) => page.waitForSelector(`.month-grid[aria-label="${monthTitle(day)}"]`);

async function showView(page, view) {
  await press(page, `[data-view="${view}"]`);
  await page.waitForSelector(`[data-view="${view}"][aria-pressed="true"]`);
}

/** Opens the week view on next week through the Week and Next buttons. */
async function openNextWeek(page) {
  await page.waitForSelector('.month-grid');
  await showView(page, 'week');
  await waitForColumns(page, workWeek(mondayOf(today())));
  await press(page, '[data-step="1"]');
  await waitForColumns(page, workWeek(nextMonday()));
}

/** What the mock holds for the event or task with this title. */
async function component(mock, summary) {
  const { components } = await mock.state('calendar');
  return components.find((item) => item.summary === summary);
}

const savedComponent = (mock, summary) => mock.waitFor('calendar', (state) => state.components.find((item) => item.summary === summary));

/** Deletes the open event from its details dialog, confirming with `confirmLabel`. */
async function deleteFromDetails(page, confirmTitle, confirmLabel) {
  await press(page, `${TOP_DIALOG} [data-item-delete]`);
  await dialogOpen(page, confirmTitle);
  await pressDialogButton(page, confirmLabel);
}

/* ----- reminders ----- */

const alarmCard = (item) => `#alarmStack .alarm-card[data-alarm="personal/${item.id}"]`;

/**
 * Adds an event for today whose reminder is already due when it is saved: the editor suggests the coming full hour as the
 * start, and the reminder is set to two hours before it. Saving makes the app ask for the alarms again, so the reminder
 * shows at once. Resolves to what the mock holds for the event.
 */
async function addEventWithDueReminder(page, mock, title, beforeSave = () => Promise.resolve()) {
  await page.waitForSelector('.month-grid');
  await press(page, '.heading-actions [data-new-event]');
  await dialogOpen(page, 'New event');
  await page.type('#edTitle', title);
  assert.equal(await valueOf(page, '#edStartDate'), isoDay(today()), 'a new event starts today');
  await press(page, '[data-field="alarm.enabled"]');
  await page.waitForSelector('[data-field="alarm.quantity"]');
  await retype(page, '[data-field="alarm.quantity"]', '2');
  await page.select('[data-field="alarm.unit"]', 'HOURS');
  await waitForText(page, '[data-reminder-summary]', '2 hours before the start');
  await beforeSave();
  await pressDialogButton(page, 'Save');
  await waitForToast(page, 'Event saved');
  await dialogsClosed(page);
  const saved = await savedComponent(mock, title);
  assert.deepEqual([saved.alarm.quantity, saved.alarm.unit, saved.alarm.action], [2, 'HOURS', 'display']);
  return saved;
}

/** Reloads the page and resolves once it has asked for the alarms again and drawn itself. */
async function reloadAndCheckAlarms(page, ready = '.month-grid') {
  await Promise.all([page.waitForResponse((response) => response.url().includes('/Calendar/alarmslist')), page.reload()]);
  await page.waitForSelector(ready);
}

suite('Calendar and reminders', {}, (scenario) => {
  scenario('the month grid shows this month with the seeded events, and Previous, Next and Today move it', { route: '#/calendar' }, async ({ page, mock, checkLayout }) => {
    const now = today();
    await waitForMonth(page, now);
    assert.equal(await calendarTitle(page), monthTitle(now));
    assert.deepEqual(await texts(page, '.month-grid [role="columnheader"][aria-label]'), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
    const cells = () => page.$$eval('.month-grid [data-cell]', (nodes) => nodes.map((node) => node.dataset.cell));
    assert.deepEqual(await cells(), monthCells(now));
    assert.deepEqual(await page.$$eval('.month-grid .calendar-day.today', (nodes) => nodes.map((node) => node.dataset.cell)), isWorkDay(now) ? [dayKey(now)] : []);
    assert.equal(await textOf(page, '#agendaTitle'), "Today's agenda");
    await checkLayout();

    // The seeded all-day offsite starts within the next few working days: this month, or the next one near a month's end.
    const offsite = dayOfEpoch((await component(mock, 'Company offsite')).start);
    const offsiteCell = `.month-grid [data-cell="${dayKey(offsite)}"]`;
    if ((await page.$(offsiteCell)) === null) {
      await press(page, '[data-step="1"]');
      await waitForMonth(page, addMonths(now, 1));
    }
    assert.equal(await textOf(page, `${offsiteCell} .calendar-event-chip[title^="Company offsite"]`), 'Company offsite');
    // The repeating standup is drawn once for every Monday, Wednesday and Friday it falls on.
    const standupDays = await page.$$eval('.month-grid .calendar-event-chip[title^="Team standup"]', (nodes) => nodes.map((node) => node.closest('[data-cell]').dataset.cell));
    assert.ok(new Set(standupDays).size >= 6, `the standup shows on many days (${standupDays.length})`);

    // Choosing a day shows its events in the side card.
    await press(page, `${offsiteCell} .day-number`);
    await page.waitForSelector(`${offsiteCell} .day-number[aria-pressed="true"]`);
    await waitForText(page, '#agendaItems', 'Company offsite');
    assert.match(await textOf(page, '.agenda-card .agenda-date'), new RegExp(`^${english({ weekday: 'long' }).format(offsite)}, `));

    await press(page, '[data-today]');
    await waitForMonth(page, now);
    await press(page, '[data-step="1"]');
    await waitForMonth(page, addMonths(now, 1));
    assert.equal(await calendarTitle(page), monthTitle(addMonths(now, 1)));
    assert.deepEqual(await cells(), monthCells(addMonths(now, 1)));
    await press(page, '[data-step="-1"]');
    await waitForMonth(page, now);
    await press(page, '[data-step="-1"]');
    await waitForMonth(page, addMonths(now, -1));
    assert.equal(await calendarTitle(page), monthTitle(addMonths(now, -1)));
    assert.deepEqual(await cells(), monthCells(addMonths(now, -1)));
    await press(page, '[data-today]');
    await waitForMonth(page, now);
    assert.equal(await hash(page), `#/calendar/month/${dayKey(now)}`);
  });

  scenario('the week view opens on this week with the seeded events as blocks, and Previous, Next and Today move it', { route: '#/calendar' }, async ({ page, mock, checkLayout }) => {
    const monday = mondayOf(today());
    await page.waitForSelector('.month-grid');
    await showView(page, 'week');
    // Coming from the month, the week is the one of the selected day (today), not the week the month starts in.
    await waitForColumns(page, workWeek(monday));
    await page.waitForSelector('.time-grid.view-week');
    assert.match(await calendarTitle(page), /^Week \d+: /);
    assert.deepEqual(await texts(page, '.tg-head .tg-day-name'), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
    const standup = () => page.$$eval('.tg-block[title^="Team standup"]', (nodes) => nodes.map((node) => [node.dataset.blockDay, node.dataset.blockStart, node.dataset.blockEnd, node.classList.contains('is-recurring')].join(' ')));
    const standupIn = (start) => [0, 2, 4].map((offset) => `${dayKey(addDays(start, offset))} 570 600 true`);
    assert.deepEqual(await standup(), standupIn(monday), 'the weekly standup is on Monday, Wednesday and Friday at 09:30');
    await checkLayout();

    await press(page, '[data-step="1"]');
    await waitForColumns(page, workWeek(addDays(monday, 7)));
    assert.deepEqual(await standup(), standupIn(addDays(monday, 7)));
    await press(page, '[data-step="-1"]');
    await waitForColumns(page, workWeek(monday));
    await press(page, '[data-step="-1"]');
    await waitForColumns(page, workWeek(addDays(monday, -7)));
    assert.deepEqual(await standup(), standupIn(addDays(monday, -7)));
    await press(page, '[data-today]');
    await waitForColumns(page, workWeek(monday));

    // All-day events have their own row above the hours.
    const offsite = dayOfEpoch((await component(mock, 'Company offsite')).start);
    if (mondayOf(offsite) > monday) {
      await press(page, '[data-step="1"]');
      await waitForColumns(page, workWeek(mondayOf(offsite)));
    }
    assert.equal(await textOf(page, `.tg-allday-cell[data-allday="${dayKey(offsite)}"] .calendar-event-chip`), 'Company offsite');
    await checkLayout();

    // A day's heading opens that day.
    await press(page, `.tg-head .tg-day[data-day="${dayKey(offsite)}"]`);
    await waitForColumns(page, [dayKey(offsite)]);
    assert.equal(await hash(page), `#/calendar/day/${dayKey(offsite)}`);
    assert.equal(await calendarTitle(page), dayTitle(offsite));
  });

  scenario('the day view shows one day with its events, opens their details, and Previous, Next and Today move it', async ({ page, mock, open, checkLayout }) => {
    const dentist = dayOfEpoch((await component(mock, 'Dentist appointment')).start);
    await open(`#/calendar/day/${dayKey(dentist)}`);
    await waitForColumns(page, [dayKey(dentist)]);
    await page.waitForSelector('.time-grid.view-day');
    assert.equal(await calendarTitle(page), dayTitle(dentist));
    const appointment = block(dayKey(dentist), 'Dentist appointment');
    assert.deepEqual(await page.$eval(appointment, (node) => [node.dataset.blockStart, node.dataset.blockEnd]), ['840', '900']);
    assert.match(await textOf(page, appointment), /Dentist appointment.*02:00 PM to 03:00 PM.*Main Street Clinic/);
    await waitForText(page, '#agendaItems', 'Dentist appointment');
    await checkLayout();

    await press(page, appointment);
    await dialogOpen(page, 'Dentist appointment');
    const details = await dialogText(page);
    assert.match(details, /02:00 PM to 03:00 PM/);
    assert.match(details, /Main Street Clinic/);
    assert.match(details, /Personal Calendar/);
    await checkLayout();
    await pressDialogButton(page, 'Close');
    await dialogsClosed(page);

    await press(page, '[data-step="1"]');
    await waitForColumns(page, [dayKey(addDays(dentist, 1))]);
    assert.equal(await calendarTitle(page), dayTitle(addDays(dentist, 1)));
    assert.equal(await page.$(appointment), null);
    await press(page, '[data-step="-1"]');
    await waitForColumns(page, [dayKey(dentist)]);
    await page.waitForSelector(appointment);
    await press(page, '[data-step="-1"]');
    await waitForColumns(page, [dayKey(addDays(dentist, -1))]);
    await press(page, '[data-today]');
    await waitForColumns(page, [dayKey(today())]);
    assert.equal(await calendarTitle(page), dayTitle(today()));
  });

  scenario('the list view lists the coming events by day, and its time range and the search box change what is listed', { route: '#/calendar' }, async ({ page, mock, checkLayout }) => {
    await page.waitForSelector('.month-grid');
    await showView(page, 'agenda');
    await page.waitForSelector('.agenda-list .agenda-row');
    assert.equal(await calendarTitle(page), 'Events');
    assert.equal(await valueOf(page, '#agendaFilter'), 'view_next7');
    const listed = () => texts(page, '.agenda-list .agenda-row-body b');
    // The list starts now, so it is checked with an event that is always ahead: the review on the next working day.
    const review = dayOfEpoch((await component(mock, 'Project review')).start);
    assert.ok((await listed()).includes('Project review'));
    assert.ok(!(await listed()).includes('Founders day'), 'the holiday in two weeks is outside the next 7 days');
    assert.ok((await texts(page, '.agenda-day-head')).includes(dayTitle(review)), 'events are grouped under their day');
    assert.match(await textOf(page, '.agenda-row[data-open="personal/review-5be8a2.ics/"]'), /11:00 AM to 12:00 PM.*Project review.*Room 3 · Personal Calendar/);
    await checkLayout();

    await page.select('#agendaFilter', 'view_next31');
    await page.waitForFunction(() => [...document.querySelectorAll('.agenda-row-body b')].some((node) => node.textContent === 'Founders day'));
    assert.ok((await listed()).includes('Project review'));

    // The search box in the top bar searches titles, categories and places.
    await page.type('#globalSearch', 'Room 3');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('.agenda-row').length === 1);
    assert.deepEqual(await listed(), ['Project review']);
    assert.equal(await textOf(page, '.list-filters .filter-chip.active'), 'Matching "Room 3"');
    await retype(page, '#globalSearch', 'no such event anywhere');
    await page.keyboard.press('Enter');
    await waitForText(page, '[data-body] .empty-state', 'No matching events');
    await checkLayout();
  });

  scenario('the task view lists and filters tasks, and a new task can be added and completed', { route: '#/calendar' }, async ({ page, mock, checkLayout }) => {
    await page.waitForSelector('.month-grid');
    await showView(page, 'tasks');
    await page.waitForSelector('.task-list .task-row');
    assert.equal(await calendarTitle(page), 'Tasks');
    const listed = () => texts(page, '.task-list .task-main b');
    const open = await listed();
    for (const title of ['Write quarterly report', 'Call plumber', 'Prepare slides', 'Review pull requests', 'Buy gifts']) assert.ok(open.includes(title), `${title} is an open task`);
    assert.ok(!open.includes('Submit expenses'), 'a completed task is not in the open list');
    assert.match(await textOf(page, '.task-row.overdue'), /Write quarterly report.*High.*Overdue/);
    const openCount = () => textOf(page, '.calendar-row:has([data-calendar-toggle="personal"]) .nav-count');
    const before = Number(await openCount());
    await checkLayout();

    await press(page, '[data-task-filter="completed"]');
    await page.waitForFunction(() => [...document.querySelectorAll('.task-main b')].some((node) => node.textContent === 'Submit expenses'));
    assert.deepEqual(await listed(), ['Submit expenses']);
    assert.equal(await page.$eval('.task-row.done .task-check', (box) => box.checked), true);
    await press(page, '[data-task-filter="open"]');
    await page.waitForFunction(() => document.querySelectorAll('.task-row').length > 1);

    await press(page, '.heading-actions [data-new-task]');
    await dialogOpen(page, 'New task');
    await page.type('#edTitle', 'File the travel claim');
    await checkLayout();
    await pressDialogButton(page, 'Save');
    await waitForToast(page, 'Task saved');
    await dialogsClosed(page);
    const saved = await savedComponent(mock, 'File the travel claim');
    assert.equal(saved.kind, 'vtodo');
    assert.equal(saved.folder, 'personal');
    assert.notEqual(saved.status, 'completed');
    const box = `[data-task-toggle="personal/${saved.id}"]`;
    await page.waitForSelector(box);
    assert.equal(await page.$eval(box, (input) => input.checked), false);
    await page.waitForFunction((selector, expected) => document.querySelector(selector)?.textContent.trim() === expected, {}, '.calendar-row:has([data-calendar-toggle="personal"]) .nav-count', String(before + 1));

    await press(page, box);
    const done = await mock.waitFor('calendar', (state) => state.components.find((item) => item.id === saved.id && item.status === 'completed'));
    assert.equal(done.percentComplete, 100);
    assert.ok(done.completed, 'the mock recorded when the task was completed');
    // Completed tasks leave the open list and the count of open tasks goes back down.
    await gone(page, box);
    assert.equal(await openCount(), String(before));
    await press(page, '[data-task-filter="completed"]');
    await page.waitForSelector(box);
    assert.equal(await page.$eval(box, (input) => input.checked), true);
    assert.ok((await listed()).includes('File the travel claim'));
    await press(page, '[data-task-filter="open"]');
    await gone(page, box);
  });

  scenario('an event is created with a place and a reminder, edited, dragged to another day and deleted after a confirmation', { route: '#/calendar' }, async ({ page, mock, checkLayout }) => {
    const wednesday = addDays(nextMonday(), 2);
    const thursday = addDays(nextMonday(), 3);
    await openNextWeek(page);

    await press(page, '.heading-actions [data-new-event]');
    await dialogOpen(page, 'New event');
    await page.type('#edTitle', 'Roadmap workshop');
    await page.type('#edLocation', 'Room 7');
    assert.equal(await valueOf(page, '#edEndTime'), '09:00', 'a new event on another day runs from 08:00 to 09:00');
    // The end follows the start and keeps the hour, also while the year and the hour are typed digit by digit.
    await typeDate(page, '#edStartDate', isoDay(wednesday));
    assert.equal(await valueOf(page, '#edEndDate'), isoDay(wednesday));
    await typeTime(page, '#edStartTime', '14:30');
    assert.equal(await valueOf(page, '#edEndTime'), '15:30');
    await press(page, '[data-field="alarm.enabled"]');
    await page.waitForSelector('[data-field="alarm.quantity"]');
    await retype(page, '[data-field="alarm.quantity"]', '15');
    await waitForText(page, '[data-reminder-summary]', '15 minutes before the start');
    await checkLayout();
    await pressDialogButton(page, 'Save');
    await waitForToast(page, 'Event saved');
    await dialogsClosed(page);

    const created = block(dayKey(wednesday), 'Roadmap workshop');
    await page.waitForSelector(created);
    assert.deepEqual(await page.$eval(created, (node) => [node.dataset.blockStart, node.dataset.blockEnd]), ['870', '930']);
    assert.match(await textOf(page, created), /Roadmap workshop.*02:30 PM to 03:30 PM.*Room 7/);
    const saved = await component(mock, 'Roadmap workshop');
    assert.deepEqual(
      { kind: saved.kind, folder: saved.folder, location: saved.location, start: saved.start, end: saved.end, allDay: saved.allDay, alarm: saved.alarm },
      {
        kind: 'vevent',
        folder: 'personal',
        location: 'Room 7',
        start: epoch(wednesday, 14, 30),
        end: epoch(wednesday, 15, 30),
        allDay: false,
        alarm: { action: 'display', quantity: 15, unit: 'MINUTES', reference: 'BEFORE', relation: 'START', organizer: false, attendees: false },
      },
    );
    await checkLayout();

    // Edit: another title and another time.
    await press(page, created);
    await dialogOpen(page, 'Roadmap workshop');
    const details = await dialogText(page);
    assert.match(details, new RegExp(`${english({ weekday: 'long' }).format(wednesday)}, .*02:30 PM to 03:30 PM`));
    assert.match(details, /Room 7/);
    assert.match(details, /15 minutes before the start/);
    await pressDialogButton(page, 'Edit');
    await dialogOpen(page, 'Edit event');
    assert.equal(await valueOf(page, '#edTitle'), 'Roadmap workshop');
    await retype(page, '#edTitle', 'Roadmap review');
    await typeTime(page, '#edStartTime', '10:00');
    assert.equal(await valueOf(page, '#edEndTime'), '11:00');
    await pressDialogButton(page, 'Save');
    await waitForToast(page, 'Event saved');
    await dialogsClosed(page);
    const edited = block(dayKey(wednesday), 'Roadmap review');
    await page.waitForSelector(edited);
    assert.deepEqual(await page.$eval(edited, (node) => [node.dataset.blockStart, node.dataset.blockEnd]), ['600', '660']);
    assert.equal(await page.$(created), null);
    const changed = await component(mock, 'Roadmap review');
    assert.deepEqual([changed.id, changed.start, changed.end, changed.location], [saved.id, epoch(wednesday, 10), epoch(wednesday, 11), 'Room 7']);
    assert.equal(await component(mock, 'Roadmap workshop'), undefined);

    // Drag: one column to the right and one hour down moves it to Thursday 11:00.
    await page.$eval(edited, (node) => {
      node.scrollIntoView({ block: 'center', behavior: 'instant' });
    });
    const grip = await page.$eval(edited, (node) => {
      const rect = node.getBoundingClientRect();
      const hour = node.closest('.tg-col').getBoundingClientRect().height / 24;
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, column: node.closest('.tg-col').getBoundingClientRect().width, hour };
    });
    await page.mouse.move(grip.x, grip.y);
    await page.mouse.down();
    await page.mouse.move(grip.x + grip.column, grip.y + grip.hour, { steps: 8 });
    await page.mouse.up();
    const moved = block(dayKey(thursday), 'Roadmap review');
    await page.waitForSelector(moved);
    assert.deepEqual(await page.$eval(moved, (node) => [node.dataset.blockStart, node.dataset.blockEnd]), ['660', '720']);
    assert.equal(await page.$(edited), null);
    const dragged = await component(mock, 'Roadmap review');
    assert.deepEqual([dragged.start, dragged.end], [epoch(thursday, 11), epoch(thursday, 12)]);

    // Resize: pulling the lower edge one hour down makes it last until 13:00.
    const edge = await page.$eval(`${moved} [data-resize]`, (node) => {
      node.scrollIntoView({ block: 'center', behavior: 'instant' });
      const rect = node.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, hour: node.closest('.tg-col').getBoundingClientRect().height / 24 };
    });
    await page.mouse.move(edge.x, edge.y);
    await page.mouse.down();
    await page.mouse.move(edge.x, edge.y + edge.hour, { steps: 8 });
    await page.mouse.up();
    await page.waitForSelector(`${moved}[data-block-end="780"]`);
    const resized = await component(mock, 'Roadmap review');
    assert.deepEqual([resized.start, resized.end], [epoch(thursday, 11), epoch(thursday, 13)]);

    // Delete: Cancel keeps it, Delete removes it.
    await press(page, moved);
    await dialogOpen(page, 'Roadmap review');
    await press(page, `${TOP_DIALOG} [data-item-delete]`);
    await dialogOpen(page, 'Delete event');
    assert.equal(await textOf(page, `${TOP_DIALOG} .modal-message`), 'Delete "Roadmap review"?');
    await checkLayout();
    await pressDialogButton(page, 'Cancel');
    await dialogOpen(page, 'Roadmap review');
    assert.ok(await component(mock, 'Roadmap review'), 'cancelling the confirmation deletes nothing');
    await deleteFromDetails(page, 'Delete event', 'Delete');
    await waitForToast(page, 'Event deleted');
    await dialogsClosed(page);
    await gone(page, moved);
    assert.equal(await component(mock, 'Roadmap review'), undefined);
  });

  scenario('an all-day event sits in the all-day row of the week and in its cell of the month, where it can be dragged to another day', { route: '#/calendar' }, async ({ page, mock, checkLayout }) => {
    const thursday = addDays(nextMonday(), 3);
    await openNextWeek(page);

    await press(page, '.heading-actions [data-new-event]');
    await dialogOpen(page, 'New event');
    await page.type('#edTitle', 'Conference day');
    await typeDate(page, '#edStartDate', isoDay(thursday));
    await press(page, '[data-all-day]');
    await gone(page, '#edStartTime');
    assert.equal(await page.$('#edEndTime'), null, 'an all-day event has no times');
    assert.equal(await valueOf(page, '#edEndDate'), isoDay(thursday));
    await pressDialogButton(page, 'Save');
    await waitForToast(page, 'Event saved');
    await dialogsClosed(page);

    const chip = '.calendar-event-chip[title^="Conference day"]';
    await page.waitForSelector(`.tg-allday-cell[data-allday="${dayKey(thursday)}"] ${chip}`);
    assert.equal(await page.$$eval(`.tg-allday ${chip}`, (nodes) => nodes.length), 1, 'only on its own day');
    assert.equal(await page.$(`.tg-body .tg-block[title^="Conference day"]`), null, 'not among the hours');
    const saved = await component(mock, 'Conference day');
    assert.deepEqual([saved.allDay, saved.start, dayKey(dayOfEpoch(saved.end - 1))], [true, epoch(thursday), dayKey(thursday)]);
    await checkLayout();

    await showView(page, 'month');
    await page.waitForSelector(`.month-grid [data-cell="${dayKey(thursday)}"] ${chip}`);
    assert.match(await page.$eval(`.month-grid ${chip}`, (node) => node.title), /^Conference day · All day · Personal Calendar$/);
    await checkLayout();

    // Dragging the chip onto another day moves the event there.
    const wednesday = addDays(thursday, -1);
    const target = `.month-grid [data-cell="${dayKey(wednesday)}"]`;
    await page.$eval(`.month-grid ${chip}`, (node) => {
      node.scrollIntoView({ block: 'center', behavior: 'instant' });
    });
    const from = await page.$eval(`.month-grid ${chip}`, (node) => {
      const rect = node.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
    const to = await page.$eval(target, (node) => {
      const rect = node.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.bottom - 8 };
    });
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 8, from.y + 4, { steps: 2 });
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.mouse.up();
    await page.waitForSelector(`${target} ${chip}`);
    assert.equal(await page.$$eval(`.month-grid ${chip}`, (nodes) => nodes.length), 1, 'it left its old day');
    const dragged = await component(mock, 'Conference day');
    assert.deepEqual([dragged.id, dragged.allDay, dragged.start], [saved.id, true, epoch(wednesday)]);

    await press(page, `.month-grid ${chip}`);
    await dialogOpen(page, 'Conference day');
    assert.match(await dialogText(page), /, all day/);
    await deleteFromDetails(page, 'Delete event', 'Delete');
    await waitForToast(page, 'Event deleted');
    await dialogsClosed(page);
    await gone(page, `.month-grid ${chip}`);
    assert.equal(await component(mock, 'Conference day'), undefined);
  });

  scenario('a repeating event shows on each of its days, and one occurrence or the whole series can be deleted', { route: '#/calendar' }, async ({ page, mock, checkLayout }) => {
    const wednesday = addDays(nextMonday(), 2);
    await openNextWeek(page);

    await press(page, '.heading-actions [data-new-event]');
    await dialogOpen(page, 'New event');
    await page.type('#edTitle', 'Daily check-in');
    await typeDate(page, '#edStartDate', isoDay(wednesday));
    await typeTime(page, '#edStartTime', '16:00');
    await page.select('#edRepeat', 'daily');
    await page.waitForSelector('#edRepeatEnd');
    await page.select('#edRepeatEnd', 'count');
    await page.waitForSelector('#edRepeatCount');
    await retype(page, '#edRepeatCount', '3');
    await waitForText(page, '[data-repeat-summary]', '3 times');
    await checkLayout();
    await pressDialogButton(page, 'Save');
    await waitForToast(page, 'Event saved');
    await dialogsClosed(page);

    const days = () => page.$$eval('.tg-block[title^="Daily check-in"]', (nodes) => nodes.map((node) => `${node.dataset.blockDay} ${node.dataset.blockStart} ${node.classList.contains('is-recurring')}`));
    const on = (...offsets) => offsets.map((offset) => `${dayKey(addDays(wednesday, offset))} 960 true`);
    await page.waitForSelector(block(dayKey(addDays(wednesday, 2)), 'Daily check-in'));
    assert.deepEqual(await days(), on(0, 1, 2), 'three daily occurrences: Wednesday, Thursday and Friday');
    const saved = await component(mock, 'Daily check-in');
    assert.deepEqual([saved.start, saved.repeat.frequency, saved.repeat.interval, saved.repeat.count], [epoch(wednesday, 16), 'daily', 1, 3]);
    await checkLayout();

    // One occurrence.
    await press(page, block(dayKey(addDays(wednesday, 1)), 'Daily check-in'));
    await dialogOpen(page, 'Daily check-in');
    await press(page, `${TOP_DIALOG} [data-item-delete]`);
    await dialogOpen(page, 'Delete a repeating item');
    assert.equal(await textOf(page, `${TOP_DIALOG} .modal-message`), '"Daily check-in" repeats. What do you want to delete?');
    await checkLayout();
    await pressDialogButton(page, 'Only this occurrence');
    await waitForToast(page, 'Event deleted');
    await dialogsClosed(page);
    await gone(page, block(dayKey(addDays(wednesday, 1)), 'Daily check-in'));
    assert.deepEqual(await days(), on(0, 2));
    assert.equal((await component(mock, 'Daily check-in')).exdates.length, 1, 'the series is kept with one day left out');

    // The whole series.
    await press(page, block(dayKey(wednesday), 'Daily check-in'));
    await dialogOpen(page, 'Daily check-in');
    await deleteFromDetails(page, 'Delete a repeating item', 'All occurrences');
    await waitForToast(page, 'Event deleted');
    await dialogsClosed(page);
    await gone(page, '.tg-block[title^="Daily check-in"]');
    assert.equal(await component(mock, 'Daily check-in'), undefined);
  });

  scenario('switching a calendar off in the side panel hides its events, and switching it on brings them back', { route: '#/calendar' }, async ({ page, mock, checkLayout }) => {
    const call = dayOfEpoch((await component(mock, 'Client call')).start);
    await page.waitForSelector('.month-grid');
    await showView(page, 'week');
    await waitForColumns(page, workWeek(mondayOf(today())));
    if (mondayOf(call) > mondayOf(today())) {
      await press(page, '[data-step="1"]');
      await waitForColumns(page, workWeek(mondayOf(call)));
    }
    const workEvent = block(dayKey(call), 'Client call');
    const personalEvent = block(dayKey(call), 'Dentist appointment');
    await page.waitForSelector(workEvent);
    const legend = () => texts(page, '.calendar-legend span');
    assert.deepEqual(await legend(), ['Personal Calendar', 'Work', 'Personal Calendar', 'Holidays']);
    assert.deepEqual(await texts(page, '.calendars-card .calendar-group h4'), ['My calendars', 'Shared with me', 'Web calendars']);
    const isActive = async () => (await mock.state('calendar')).calendars.find((calendar) => calendar.id === 'work').active;
    assert.equal(await isActive(), true);

    await press(page, '[data-calendar-toggle="work"]');
    await gone(page, workEvent);
    assert.ok(await page.$(personalEvent), 'events of the other calendars stay');
    assert.deepEqual(await legend(), ['Personal Calendar', 'Personal Calendar', 'Holidays']);
    assert.equal(await isActive(), false);
    assert.equal(await page.$eval('[data-calendar-toggle="work"]', (box) => box.checked), false);
    await checkLayout();

    await press(page, '[data-calendar-toggle="work"]');
    await page.waitForSelector(workEvent);
    assert.deepEqual(await legend(), ['Personal Calendar', 'Work', 'Personal Calendar', 'Holidays']);
    assert.equal(await isActive(), true);
  });

  scenario('on a phone every calendar view, the event editor and a reminder fit the screen', { viewport: PHONE, route: '#/calendar' }, async ({ page, mock, checkLayout }) => {
    await page.waitForSelector('.month-grid');
    await checkLayout();
    const saved = await addEventWithDueReminder(page, mock, 'Charge the phone', checkLayout);
    const reminder = alarmCard(saved);
    await page.waitForSelector(reminder);
    await checkLayout();
    const box = await page.$eval(reminder, (node) => {
      const rect = node.getBoundingClientRect();
      return { left: rect.left, right: rect.right, width: window.innerWidth };
    });
    assert.ok(box.left >= 0 && box.right <= box.width, 'the whole reminder is on the screen');
    await press(page, `${reminder} [data-alarm-dismiss]`);
    await gone(page, reminder);

    await showView(page, 'week');
    await page.waitForSelector('.time-grid.view-week .tg-col');
    await checkLayout();
    await showView(page, 'day');
    await page.waitForSelector('.time-grid.view-day .tg-col');
    await checkLayout();
    await showView(page, 'agenda');
    await page.waitForSelector('.agenda-list, [data-body] .empty-state');
    await checkLayout();
    await showView(page, 'tasks');
    await page.waitForSelector('.task-list .task-row');
    await checkLayout();
    await press(page, '.heading-actions [data-new-task]');
    await dialogOpen(page, 'New task');
    await checkLayout();
  });

  scenario('a due reminder pops up in the page, and Snooze puts it off at the server', { route: '#/calendar' }, async ({ page, mock, checkLayout }) => {
    const saved = await addEventWithDueReminder(page, mock, 'Call the bank');
    const reminder = alarmCard(saved);
    await page.waitForSelector(reminder);
    assert.equal(await page.$eval(reminder, (node) => node.getAttribute('role')), 'alert');
    assert.equal(await textOf(page, `${reminder} .alarm-head b`), 'Call the bank');
    assert.deepEqual(await texts(page, `${reminder} .alarm-actions button`), ['Snooze', 'Open', 'Dismiss']);
    assert.deepEqual(await texts(page, `${reminder} [data-snooze-minutes] option`), ['5 minutes', '10 minutes', '15 minutes', '30 minutes', '1 hour']);
    assert.equal((await component(mock, 'Call the bank')).triggered, true, 'showing a reminder marks it as shown at the server');
    await checkLayout();

    await page.select(`${reminder} [data-snooze-minutes]`, '10');
    const clicked = Math.floor(Date.now() / 1000);
    await press(page, `${reminder} [data-alarm-snooze]`);
    await gone(page, reminder);
    const snoozed = await mock.waitFor('calendar', (state) => state.components.find((item) => item.id === saved.id && item.snoozedUntil !== null));
    const answered = Math.ceil(Date.now() / 1000);
    assert.ok(snoozed.snoozedUntil >= clicked + 600 && snoozed.snoozedUntil <= answered + 600, `snoozed for ten minutes (${snoozed.snoozedUntil - clicked} s)`);
    assert.equal(snoozed.triggered, false);

    // Until then it stays away, also after loading the page again.
    await reloadAndCheckAlarms(page);
    assert.equal(await page.$(reminder), null);
    assert.equal((await component(mock, 'Call the bank')).snoozedUntil, snoozed.snoozedUntil);
  });

  scenario('reminders stack up: Open goes to the day of its event, and Dismiss closes a reminder for good', { route: '#/calendar' }, async ({ page, mock, checkLayout }) => {
    const parcel = await addEventWithDueReminder(page, mock, 'Pick up the parcel');
    await page.waitForSelector(alarmCard(parcel));
    const plants = await addEventWithDueReminder(page, mock, 'Water the plants');
    await page.waitForSelector(alarmCard(plants));
    assert.ok(await page.$(alarmCard(parcel)), 'the first reminder stays while the second arrives');
    await checkLayout();

    await press(page, `${alarmCard(parcel)} [data-alarm-open]`);
    await gone(page, alarmCard(parcel));
    const day = dayOfEpoch(parcel.start);
    await waitForColumns(page, [dayKey(day)]);
    assert.equal(await hash(page), `#/calendar/day/${dayKey(day)}`);
    // SOGo lists no events for the days its "week days" preference hides, so the block is there on working days only.
    if (isWorkDay(day)) await page.waitForSelector(block(dayKey(day), 'Pick up the parcel'));
    assert.ok(await page.$(alarmCard(plants)), 'the other reminder is still there on the new page');
    await checkLayout();

    await press(page, `${alarmCard(plants)} [data-alarm-dismiss]`);
    await gone(page, alarmCard(plants));
    const dismissed = await component(mock, 'Water the plants');
    assert.deepEqual([dismissed.triggered, dismissed.snoozedUntil], [true, null]);
    // A reminder that was shown does not come back when the app asks for the alarms again.
    await reloadAndCheckAlarms(page, '.time-grid.view-day');
    assert.equal(await page.$(alarmCard(parcel)), null);
    assert.equal(await page.$(alarmCard(plants)), null);
  });
});

/* ----- contacts ----- */

const ROW = '.contacts-table tbody tr[data-key]';
const rowNames = (page) => texts(page, `${ROW} .contact-name`);
const waitForRows = (page, count) => page.waitForFunction((selector, expected) => document.querySelectorAll(selector).length === expected, {}, ROW, count);
const rowOf = (name) => `${ROW}:has(.contact-name[href]):has(input[aria-label="Select ${name}"])`;
const PERSONAL = ['Ava Nguyen', 'Design team', 'Ethan Brooks', 'Jonas Weber', 'Liam Carter', 'Maya Chen', 'Noah Williams', 'Olivia Rhye', 'Sofia Rossi'];

/** The cards the mock holds in an address book. */
async function cards(mock, bookId = 'personal') {
  const { books } = await mock.state('contacts');
  return books.find((book) => book.id === bookId).cards;
}

const card = async (mock, name, bookId) => (await cards(mock, bookId)).find((entry) => entry.fn === name);

/* ----- the contact card ----- */

const CARD = '#modalRoot .cc-panel';
const region = (name) => `${CARD} [data-region="${name}"]`;
const regionText = (page, name) => page.$eval(region(name), (node) => node.innerText.replace(/\s+/g, ' ').trim());
const NOTES = (state) => state.settings.AstralMail?.contactNotes ?? {};

/** Waits for the card to be open with its header and its mail, files and meetings answered: no spinner is left. */
async function cardLoaded(page) {
  await page.waitForSelector(CARD);
  await page.waitForFunction(
    (panel) => {
      const root = document.querySelector(panel);
      return root !== null && root.querySelector('.cc-state[role="status"]') === null && !root.querySelector('[data-region="head"]').textContent.includes('Checking your address books');
    },
    {},
    CARD,
  );
}

/** Asserts that no part of the card shows an error or a "could not be read" notice. */
async function assertCardHealthy(page) {
  for (const name of ['head', 'mail', 'files', 'meetings', 'notes']) {
    assert.equal(await page.$(`${region(name)} [role="alert"], ${region(name)} .cc-state.error, ${region(name)} [data-act^="retry"]`), null, `the ${name} part of the card loaded`);
  }
}

/** Opens the message with this subject in the inbox, through its route. */
async function openMessage({ mock, open, page }, subject) {
  const message = (await mock.messages('INBOX')).find((entry) => entry.subject === subject);
  assert.ok(message, `the inbox has "${subject}"`);
  await open(`#/mail/INBOX/${message.uid}`);
  await page.waitForSelector(`[data-contact-card="${message.from.email}"]`);
  return message;
}

suite('Contacts and contact cards', {}, (scenario) => {
  scenario('the personal address book lists its cards, and the other address books open from the bar', { route: '#/contacts' }, async ({ page, mock, checkLayout }) => {
    await waitForRows(page, PERSONAL.length);
    assert.deepEqual(await rowNames(page), PERSONAL, 'sorted by name');
    assert.deepEqual((await cards(mock)).map((entry) => entry.fn).sort(), PERSONAL);
    assert.equal(await textOf(page, '[data-region="title"]'), 'Personal Address Book');
    assert.equal(await textOf(page, '[data-region="footer"]'), '9 contacts in Personal Address Book');
    assert.match(await textOf(page, rowOf('Olivia Rhye')), /Olivia Rhye ?olivia@layers\.test.*Layers Studio.*Colleague/);
    assert.match(await textOf(page, rowOf('Design team')), /Design team.*List/);
    assert.deepEqual(await texts(page, '.books-bar .book-chip-name'), ['Personal Address Book', 'Work contacts', 'GAL example.test']);
    assert.equal(await textOf(page, '.books-bar .book-chip[aria-current="page"]'), 'Personal Address Book');
    assert.deepEqual(await texts(page, '.metric strong'), ['3', '9', '3']);
    await checkLayout();

    await press(page, '.books-bar .book-chip[href="#/contacts/work"]');
    await page.waitForFunction(() => document.querySelector('[data-region="title"]')?.textContent === 'Work contacts');
    await waitForRows(page, 3);
    assert.deepEqual(await rowNames(page), ['Leila Haddad', 'Priya Nair', 'Tom Becker']);
    assert.equal(await textOf(page, '.books-bar .book-chip[aria-current="page"]'), 'Work contacts');
    assert.equal(await textOf(page, '[data-region="footer"]'), '3 contacts in Work contacts');
    assert.equal(await hash(page), '#/contacts/work');

    // The directory of the mail domain can be read and written to, but nothing can be added to it.
    await press(page, '.books-bar .book-chip[href="#/contacts/example.test"]');
    await page.waitForFunction(() => document.querySelector('[data-region="title"]')?.textContent === 'GAL example.test');
    await waitForRows(page, 4);
    assert.deepEqual(await rowNames(page), ['Alice Martin', 'All staff', 'Bob Keller', 'Busy Person']);
    assert.equal(await page.$('[data-action="new-card"]'), null);
    await checkLayout();

    await press(page, '.books-bar .book-chip[href="#/contacts/personal"]');
    await waitForRows(page, PERSONAL.length);
    assert.ok(await page.$('[data-action="new-card"]'));
  });

  scenario('the search box, the category filter and the sort order narrow and order the list', { route: '#/contacts' }, async ({ page, checkLayout }) => {
    await waitForRows(page, PERSONAL.length);
    await page.type('#contactSearch', 'rossi');
    await waitForRows(page, 1);
    assert.deepEqual(await rowNames(page), ['Sofia Rossi']);
    assert.equal(await textOf(page, '[data-region="footer"]'), '1 contact in Personal Address Book');
    // An address finds its card too, and a search without a match says so.
    await retype(page, '#contactSearch', 'weber-bau');
    await page.waitForFunction((selector) => document.querySelector(selector)?.textContent === 'Jonas Weber', {}, `${ROW} .contact-name`);
    assert.deepEqual(await rowNames(page), ['Jonas Weber']);
    await retype(page, '#contactSearch', 'nobody of that name');
    await waitForText(page, '[data-region="list"] .empty-state', 'No matching contacts');
    await checkLayout();
    await retype(page, '#contactSearch', '');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Enter');
    await waitForRows(page, PERSONAL.length);

    await press(page, '[data-category="Family"]');
    await waitForRows(page, 1);
    assert.deepEqual(await rowNames(page), ['Liam Carter']);
    assert.equal(await page.$eval('[data-category="Family"]', (chip) => chip.getAttribute('aria-pressed')), 'true');
    await press(page, '[data-category=""]');
    await waitForRows(page, PERSONAL.length);

    await press(page, '[data-action="toggle-direction"]');
    await page.waitForFunction((selector) => document.querySelector(selector)?.textContent === 'Sofia Rossi', {}, `${ROW} .contact-name`);
    assert.deepEqual(await rowNames(page), [...PERSONAL].reverse());
    await press(page, '[data-action="toggle-direction"]');
    await page.waitForFunction((selector) => document.querySelector(selector)?.textContent === 'Ava Nguyen', {}, `${ROW} .contact-name`);
    assert.deepEqual(await rowNames(page), PERSONAL);
  });

  scenario('a contact is added with a name, an address and a phone number, edited, and deleted after a confirmation', { route: '#/contacts' }, async ({ page, mock, checkLayout }) => {
    await waitForRows(page, PERSONAL.length);
    await press(page, '[data-action="new-card"]');
    await dialogOpen(page, 'Add a contact');
    await page.type('[data-path="fullName"]', 'Zoe Example');
    await page.type('[data-path="givenName"]', 'Zoe');
    await page.type('[data-path="surname"]', 'Example');
    await page.type('[data-path="emails.0.value"]', 'zoe@example.org');
    await page.type('[data-path="phones.0.value"]', '+1 555 0100');
    await checkLayout();
    await pressDialogButton(page, 'Add contact');
    await waitForToast(page, 'Contact added');
    await dialogsClosed(page);

    await waitForRows(page, PERSONAL.length + 1);
    const added = await card(mock, 'Zoe Example');
    assert.deepEqual(
      { givenName: added.givenName, surname: added.surname, emails: added.emails, phones: added.phones, component: added.component },
      { givenName: 'Zoe', surname: 'Example', emails: [{ type: 'work', value: 'zoe@example.org' }], phones: [{ type: 'work', value: '+1 555 0100' }], component: 'vcard' },
    );
    // The new card is opened beside the list.
    await page.waitForFunction(() => document.querySelector('[data-region="detail"] .detail-title h3')?.textContent === 'Zoe Example');
    assert.equal(await hash(page), `#/contacts/personal/${added.id}`);
    assert.match(await textOf(page, rowOf('Zoe Example')), /Zoe Example ?zoe@example\.org/);
    const detail = () => page.$eval('[data-region="detail"]', (node) => node.innerText);
    assert.match(await detail(), /email\s+work\s+zoe@example\.org/i);
    assert.match(await detail(), /phone\s+work\s+\+1 555 0100/i);
    assert.equal(await textOf(page, '[data-region="footer"]'), '10 contacts in Personal Address Book');
    await checkLayout();

    await press(page, '[data-region="detail"] [data-action="edit-card"]');
    await dialogOpen(page, 'Edit contact');
    assert.equal(await valueOf(page, '[data-path="emails.0.value"]'), 'zoe@example.org');
    await page.type('[data-path="org"]', 'Example Labs');
    await retype(page, '[data-path="phones.0.value"]', '+1 555 0199');
    await page.select('[data-path="phones.0.type"]', 'cell');
    await pressDialogButton(page, 'Save');
    await waitForToast(page, 'Contact saved');
    await dialogsClosed(page);
    await page.waitForFunction(() => document.querySelector('[data-region="detail"]')?.innerText.includes('+1 555 0199'));
    assert.match(await detail(), /Example Labs/);
    assert.match(await detail(), /phone\s+mobile\s+\+1 555 0199/i);
    assert.match(await textOf(page, rowOf('Zoe Example')), /Example Labs/);
    const edited = await card(mock, 'Zoe Example');
    assert.deepEqual([edited.id, edited.org, edited.phones, edited.emails], [added.id, 'Example Labs', [{ type: 'cell', value: '+1 555 0199' }], [{ type: 'work', value: 'zoe@example.org' }]]);

    await press(page, '[data-region="detail"] [data-action="delete-card"]');
    await dialogOpen(page, 'Delete contact');
    assert.equal(await textOf(page, `${TOP_DIALOG} .modal-message`), 'Are you sure you want to delete "Zoe Example"?');
    await checkLayout();
    await pressDialogButton(page, 'Cancel');
    await dialogsClosed(page);
    assert.ok(await card(mock, 'Zoe Example'), 'cancelling the confirmation deletes nothing');
    await press(page, '[data-region="detail"] [data-action="delete-card"]');
    await dialogOpen(page, 'Delete contact');
    await pressDialogButton(page, 'Delete');
    await waitForToast(page, 'Contact deleted');
    await waitForRows(page, PERSONAL.length);
    assert.deepEqual(await rowNames(page), PERSONAL);
    assert.equal(await card(mock, 'Zoe Example'), undefined);
    assert.equal(await hash(page), '#/contacts/personal');
    await waitForText(page, '[data-region="detail"]', 'Select a contact in the list');
  });

  scenario('a contact list is made of people from the address book and of typed addresses, and several entries are deleted at once', { route: '#/contacts' }, async ({ page, mock, checkLayout }) => {
    await waitForRows(page, PERSONAL.length);
    await press(page, '[data-action="new-list"]');
    await dialogOpen(page, 'New contact list');
    await page.type('#listName', 'Launch crew');
    await page.type('#memberSearch', 'maya');
    await page.waitForSelector('#memberSuggestions [data-suggest="0"]');
    assert.match(await textOf(page, '#memberSuggestions [data-suggest="0"]'), /Maya Chen ?maya@brightside\.test/);
    await checkLayout();
    await press(page, '#memberSuggestions [data-suggest="0"]');
    await waitForText(page, '.member-list', 'Maya Chen');
    await page.type('#memberSearch', 'press@example.org');
    await page.keyboard.press('Enter');
    await waitForText(page, '.member-list', 'press@example.org');
    assert.equal(await page.$$eval('.member-list .member-item', (nodes) => nodes.length), 2);
    await pressDialogButton(page, 'Create list');
    await waitForToast(page, 'List created');
    await dialogsClosed(page);

    // As in SOGo, a member that was typed as an address gets a card of its own next to the list.
    await waitForRows(page, PERSONAL.length + 2);
    assert.deepEqual((await card(mock, 'press@example.org')).emails, [{ type: 'work', value: 'press@example.org' }]);
    assert.match(await textOf(page, rowOf('Launch crew')), /Launch crew.*List/);
    await page.waitForFunction(() => document.querySelector('[data-region="detail"] .detail-title h3')?.textContent === 'Launch crew');
    const detail = await page.$eval('[data-region="detail"]', (node) => node.innerText);
    assert.match(detail, /Contact list with 2 members/);
    assert.match(detail, /Maya Chen\s+maya@brightside\.test/);
    assert.match(detail, /press@example\.org/);
    const list = await card(mock, 'Launch crew');
    assert.equal(list.component, 'vlist');
    assert.deepEqual(list.refs.map((member) => member.email).sort(), ['maya@brightside.test', 'press@example.org']);
    await checkLayout();

    await press(page, 'input[aria-label="Select Launch crew"]');
    await press(page, 'input[aria-label="Select press@example.org"]');
    await waitForText(page, '[data-region="bulk"] .bulk-bar', '2 selected');
    await checkLayout();
    await press(page, '[data-region="bulk"] [data-action="delete-selected"]');
    await dialogOpen(page, 'Delete contacts');
    assert.equal(await textOf(page, `${TOP_DIALOG} .modal-message`), 'Are you sure you want to delete the 2 selected contacts?');
    await pressDialogButton(page, 'Delete');
    await waitForToast(page, '2 contacts deleted');
    await waitForRows(page, PERSONAL.length);
    assert.deepEqual(await rowNames(page), PERSONAL);
    assert.equal(await card(mock, 'Launch crew'), undefined);
    assert.equal(await card(mock, 'press@example.org'), undefined);
  });

  scenario('on a phone the contact list, an open contact, its editor and its card (a sheet from the bottom) fit the screen', { viewport: PHONE, route: '#/contacts' }, async ({ page, checkLayout }) => {
    await waitForRows(page, PERSONAL.length);
    await checkLayout();
    await press(page, `${rowOf('Olivia Rhye')} .contact-name`);
    await page.waitForFunction(() => document.querySelector('[data-region="detail"] .detail-title h3')?.textContent === 'Olivia Rhye');
    await checkLayout();

    await press(page, '[data-region="detail"] .detail-actions [data-contact-card]');
    await cardLoaded(page);
    await assertCardHealthy(page);
    await checkLayout();
    const sheet = await until(() =>
      page.$eval(CARD, (panel) => {
        const rect = panel.getBoundingClientRect();
        // The sheet slides in; its place counts once the animation is over.
        return panel.getAnimations().length === 0 ? { left: rect.left, width: rect.width, bottom: rect.bottom, top: rect.top, screen: [window.innerWidth, window.innerHeight] } : null;
      }),
    );
    assert.deepEqual([sheet.left, sheet.width, sheet.bottom], [0, sheet.screen[0], sheet.screen[1]], 'as wide as the screen and resting on its bottom edge');
    assert.ok(sheet.top > 0, 'the page behind stays visible above the sheet');
    // On a phone the open contact covers the whole screen; the sheet has to lie over it, not under it.
    const onTop = await page.$eval(`${CARD} .cc-close`, (button) => {
      const rect = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
    });
    assert.equal(onTop, true, 'the sheet is in front of the open contact');
    await press(page, `${CARD} .cc-close`);
    await gone(page, CARD);

    await press(page, '[data-region="detail"] [data-action="edit-card"]');
    await dialogOpen(page, 'Edit contact');
    await checkLayout();
  });

  scenario('the sender of a message opens a card with their mail, files, meetings and notes, and Add to contacts for a stranger', async ({ page, mock, open, checkLayout }) => {
    const message = await openMessage({ mock, open, page }, 'Quick update on the product launch');
    const chip = '[data-contact-card="ethan@northstar.dev"]';
    assert.equal(await textOf(page, chip), 'Ethan Carter');
    await press(page, chip);
    await cardLoaded(page);
    await assertCardHealthy(page);
    assert.equal(await page.$eval(CARD, (panel) => panel.getAttribute('role')), 'dialog');
    assert.equal(await hash(page), `#/mail/INBOX/${message.uid}`, 'the card opens over the message');

    assert.equal(await textOf(page, '#ccTitle'), 'Ethan Carter');
    assert.deepEqual(await texts(page, `${region('head')} .cc-address`), ['ethan@northstar.dev']);
    assert.match(await regionText(page, 'head'), /Not in your address books\./);
    assert.equal(await textOf(page, `${region('head')} [data-act="add-contact"]`), 'Add to contacts');
    assert.equal(await page.$eval(`${region('head')} a.btn.primary`, (link) => link.getAttribute('href')), '#/compose?to=ethan%40northstar.dev');

    assert.deepEqual(await texts(page, `${region('mail')} .cc-stats dd`), ['2', '0'], 'two messages from them, none sent to them');
    assert.deepEqual(await texts(page, `${region('mail')} .cc-group-head b`), ['Inbox', 'Astral']);
    assert.deepEqual(await texts(page, `${region('mail')} .cc-row-title`), ['Quick update on the product launch', 'Launch checklist v2']);
    assert.equal(await page.$eval(`${region('mail')} .cc-row`, (link) => link.getAttribute('href')), `#/mail/INBOX/${message.uid}`);

    assert.match(await regionText(page, 'files'), /^1 message with attachments\./);
    assert.deepEqual(await texts(page, `${region('files')} .cc-row-title`), ['Quick update on the product launch']);
    await press(page, `${region('files')} [data-act="show-names"]`);
    await page.waitForSelector(`${region('files')} .cc-names`);
    assert.deepEqual(await texts(page, `${region('files')} .cc-names li span`), ['Launch-checklist.pdf']);
    assert.equal(await page.$(`${region('files')} [data-act="show-names"]`), null, 'every name is listed, so the button is gone');

    assert.match(await regionText(page, 'meetings'), /^No meetings with this address in this window\./);
    assert.equal(await valueOf(page, '#ccNote'), '');
    await assertCardHealthy(page);
    await checkLayout();

    // The search buttons close the card and show the mail list with that search.
    await press(page, `${region('mail')} [data-act="search-from"]`);
    await gone(page, CARD);
    await page.waitForFunction(() => {
      const rows = [...document.querySelectorAll('#mailList .mail-row')];
      return rows.length === 1 && rows[0].getAttribute('aria-label').includes('Ethan Carter: Quick update on the product launch');
    });
    await checkLayout();
  });

  scenario('a note written on the card is saved in the account settings and shown again when the card is reopened', async ({ page, mock, open, checkLayout }) => {
    await openMessage({ mock, open, page }, 'Invitation: Design review');
    const chip = '[data-contact-card="sophie@copperfield.io"]';
    await press(page, chip);
    await cardLoaded(page);
    await assertCardHealthy(page);
    // Mail in both directions: her message in the inbox and the answer in Sent.
    assert.deepEqual(await texts(page, `${region('mail')} .cc-stats dd`), ['1', '1']);
    assert.match(await regionText(page, 'mail'), /Sent sent to them: 1.*Re: Partnership proposal/);

    const note = 'Met at the Lisbon launch. Prefers a call on Fridays.';
    await page.type('#ccNote', note);
    await waitForText(page, '[data-note-state]', 'Saved.');
    const stored = await mock.waitFor('preferences', (state) => NOTES(state)['sophie@copperfield.io']);
    assert.equal(stored.text, note);
    assert.ok(!Number.isNaN(Date.parse(stored.updated)), 'the note carries the time it was saved');
    assert.equal((await card(mock, 'Sophie Moore')) ?? null, null, 'nothing is written into the address book');
    await checkLayout();

    // Escape closes the card and gives the focus back to what opened it.
    await page.keyboard.press('Escape');
    await gone(page, CARD);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-contact-card')), 'sophie@copperfield.io');
    await press(page, chip);
    await cardLoaded(page);
    assert.equal(await valueOf(page, '#ccNote'), note);

    // It comes from the server, not from this page: another load of the app shows it too.
    await page.reload();
    await page.waitForSelector(chip);
    await press(page, chip);
    await cardLoaded(page);
    assert.equal(await valueOf(page, '#ccNote'), note);

    // An emptied note is removed from the settings.
    await retype(page, '#ccNote', ' ');
    await page.keyboard.press('Backspace');
    await mock.waitFor('preferences', (state) => !Object.hasOwn(NOTES(state), 'sophie@copperfield.io'));
  });

  scenario('History on a contact opens the card with the header from the address book', { route: '#/contacts' }, async ({ page, mock, checkLayout }) => {
    await waitForRows(page, PERSONAL.length);
    await press(page, `${rowOf('Olivia Rhye')} .contact-name`);
    await page.waitForFunction(() => document.querySelector('[data-region="detail"] .detail-title h3')?.textContent === 'Olivia Rhye');
    const history = '[data-region="detail"] .detail-actions [data-contact-card]';
    assert.equal(await textOf(page, history), 'History');
    await press(page, history);
    await cardLoaded(page);
    await assertCardHealthy(page);

    const olivia = await card(mock, 'Olivia Rhye');
    assert.equal(await textOf(page, '#ccTitle'), 'Olivia Rhye');
    assert.equal(await textOf(page, `${region('head')} .cc-work`), 'Brand Director at Layers Studio');
    assert.deepEqual(await texts(page, `${region('head')} .cc-address`), ['olivia@layers.test', 'olivia.rhye@example.org', '+1 415 555 0142', '+1 415 555 0177']);
    assert.match(await regionText(page, 'head'), /In your address book "Personal Address Book"\./);
    assert.equal(await page.$(`${region('head')} [data-act="add-contact"]`), null);
    const openLink = `${region('head')} .cc-actions a[href="#/contacts/personal/${olivia.id}"]`;
    assert.equal(await textOf(page, openLink), 'Open and edit');
    // Nobody wrote to or from this address: every part says so instead of failing.
    assert.match(await regionText(page, 'mail'), /^No messages with this address in \d+ folders\./);
    assert.match(await regionText(page, 'files'), /^No messages with attachments were found\./);
    assert.match(await regionText(page, 'meetings'), /^No meetings with this address in this window\./);
    await checkLayout();

    await press(page, openLink);
    await gone(page, CARD);
    assert.equal(await hash(page), `#/contacts/personal/${olivia.id}`);
  });

  scenario('the card lists the meetings shared with a person, and Add to contacts puts them in the address book', { route: '#/contacts/example.test' }, async ({ page, mock, checkLayout }) => {
    await waitForRows(page, 4);
    await press(page, `${rowOf('Alice Martin')} .contact-name`);
    await page.waitForFunction(() => document.querySelector('[data-region="detail"] .detail-title h3')?.textContent === 'Alice Martin');
    await press(page, '[data-region="detail"] .detail-actions [data-contact-card="alice@example.test"]');
    await cardLoaded(page);
    await assertCardHealthy(page);
    // The directory is not one of the person's own address books.
    assert.match(await regionText(page, 'head'), /Not in your address books\./);
    assert.deepEqual(await texts(page, `${region('meetings')} .cc-group-head`), ['Upcoming2']);
    assert.deepEqual(await texts(page, `${region('meetings')} .cc-row-title`), ['Project review', 'Design sync']);
    assert.match(await regionText(page, 'meetings'), /11:00 AM to 12:00 PM · Personal Calendar/);
    await checkLayout();

    await press(page, `${region('head')} [data-act="add-contact"]`);
    await dialogOpen(page, 'Add a contact');
    assert.equal(await valueOf(page, '[data-path="fullName"]'), 'Alice Martin');
    assert.equal(await valueOf(page, '[data-path="emails.0.value"]'), 'alice@example.test');
    await page.type('[data-path="phones.0.value"]', '+1 555 0142');
    await checkLayout();
    await pressDialogButton(page, 'Add contact');
    await waitForToast(page, 'Contact added');
    await dialogsClosed(page);
    await waitForText(page, region('head'), 'In your address book "Personal Address Book".');
    const added = await card(mock, 'Alice Martin');
    assert.deepEqual([added.emails, added.phones], [[{ type: 'work', value: 'alice@example.test' }], [{ type: 'work', value: '+1 555 0142' }]]);
    assert.deepEqual(await texts(page, `${region('head')} .cc-address`), ['alice@example.test', '+1 555 0142']);
    assert.equal(await page.$(`${region('head')} [data-act="add-contact"]`), null);
    assert.equal(await textOf(page, `${region('head')} .cc-actions a[href="#/contacts/personal/${added.id}"]`), 'Open and edit');
    await assertCardHealthy(page);

    // A meeting leads to its day in the calendar.
    const review = dayOfEpoch((await component(mock, 'Project review')).start);
    await press(page, `${region('meetings')} .cc-row[href="#/calendar/day/${dayKey(review)}"]`);
    await gone(page, CARD);
    await waitForColumns(page, [dayKey(review)]);
    await page.waitForSelector(block(dayKey(review), 'Project review'));
  });
});
