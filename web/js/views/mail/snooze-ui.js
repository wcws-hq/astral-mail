/**
 * The snooze dialog: quick times, a custom date and time, the exact time and zone that will apply, and what happens if the
 * server cannot bring the message back on its own. Used to snooze messages, to change a reminder's time and to snooze a
 * follow-up again.
 */
import { $, html, on } from '../../core/dom.js';
import { makeFormatter } from '../../core/format.js';
import { getPreferences } from '../../core/prefs.js';
import { errorMessage, openModal, toast } from '../../core/ui.js';
import { dateInputValue, describeSendTime, effectiveTimeZone, parseCustomTime, shortSendTime, timeInputValue } from './compose-schedule.js';
import { backgroundNotice, REMINDERS_SETTINGS_LINK } from './reminders-model.js';
import { refreshReminders, reminderBackground, remindersLoaded, remindersOnServer, rescheduleReminder } from './reminders-store.js';
import { scheduleAutomatic } from './scheduled-store.js';
import { snoozableItems, snoozeMessages } from './snooze.js';
import { MAX_SNOOZE_DAYS, snoozeChoices, validateSnoozeTime } from './snooze-model.js';

const CUSTOM = 'custom';
const DEFAULT_CHOICE = 'tomorrow';
const DAY_MS = 86_400_000;

/**
 * Opens the time dialog. `onChoose(at)` receives the chosen epoch ms and does the work; it may throw (the dialog shows the
 * message) or resolve to false to stay open.
 * @param {{title: string, lead: string, confirmLabel: string, onChoose: (at: number) => Promise<boolean | void>, current?: number}} options
 */
async function openTimeDialog({ title, lead, confirmLabel, onChoose, current }) {
  if (!remindersLoaded()) await refreshReminders().catch(() => undefined);
  const formatter = makeFormatter(getPreferences().defaults);
  const timeZone = effectiveTimeZone(formatter.timeZone);
  const opened = Date.now();
  const choices = snoozeChoices(opened, timeZone);
  const initial = choices.find((choice) => choice.id === DEFAULT_CHOICE) ?? choices[0];
  const fallbackAt = current !== undefined && current > opened ? current : (initial?.at ?? opened + DAY_MS);
  const weekday = (date) => new Intl.DateTimeFormat(formatter.language, { timeZone, weekday: 'short' }).format(date);
  const notice = backgroundNotice(reminderBackground(), remindersOnServer(), scheduleAutomatic());

  const body = html`<div class="snooze-dialog">
    <p class="snooze-lead">${lead} Times are in your time zone, ${timeZone}.</p>
    <fieldset class="snooze-options">
      <legend class="visually-hidden">Time</legend>
      ${choices.map((choice) => html`<label class="snooze-option"><input type="radio" name="snoozeChoice" value="${choice.id}" ${choice === initial && current === undefined ? 'checked' : ''}><span class="snooze-option-label">${choice.label}</span><span class="snooze-option-time">${weekday(new Date(choice.at))} ${formatter.dateTime(new Date(choice.at))}</span></label>`)}
      <div class="snooze-option snooze-custom">
        <label class="snooze-custom-label"><input type="radio" name="snoozeChoice" value="${CUSTOM}" ${current === undefined && initial ? '' : 'checked'}><span class="snooze-option-label">Pick a date and time</span></label>
        <div class="snooze-custom-fields">
          <input class="text-field" type="date" id="snoozeDate" aria-label="Date" value="${dateInputValue(fallbackAt, timeZone)}" min="${dateInputValue(opened, timeZone)}" max="${dateInputValue(opened + MAX_SNOOZE_DAYS * DAY_MS, timeZone)}">
          <input class="text-field" type="time" id="snoozeTime" aria-label="Time" value="${timeInputValue(fallbackAt, timeZone)}">
        </div>
      </div>
    </fieldset>
    <p class="snooze-summary" id="snoozeSummary" role="status"></p>
    <p class="snooze-note">${notice === null ? 'This webmail server does it at that time, even when you are signed out.' : notice.text}${notice?.link ? html` <a class="inline-link" href="${REMINDERS_SETTINGS_LINK}" data-modal-dismiss>Open Settings</a>` : ''}</p>
  </div>`;

  /** The chosen time as {at} or {error}. */
  const choice = (root) => {
    const selected = $('input[name="snoozeChoice"]:checked', root)?.value;
    if (selected !== CUSTOM) {
      const picked = choices.find((entry) => entry.id === selected);
      return picked ? { at: picked.at } : { error: 'Choose a time.' };
    }
    return parseCustomTime($('#snoozeDate', root).value, $('#snoozeTime', root).value, timeZone);
  };
  const problem = (result) => ('error' in result ? result.error : validateSnoozeTime(result.at, Date.now()));

  const dialog = openModal({
    title,
    body: String(body),
    actions: [
      { label: 'Cancel' },
      {
        label: confirmLabel,
        kind: 'primary',
        onClick: async () => {
          const result = choice(dialog.root);
          const error = problem(result);
          if (error) throw new Error(error);
          return (await onChoose(result.at)) !== false;
        },
      },
    ],
  });
  const summary = $('#snoozeSummary', dialog.root);
  const refresh = () => {
    const result = choice(dialog.root);
    const error = problem(result);
    summary.classList.toggle('error', error !== null);
    summary.textContent = error ?? describeSendTime(result.at, formatter, timeZone);
  };
  on(dialog.root, 'change', 'input[name="snoozeChoice"]', refresh);
  on(dialog.root, 'input', '#snoozeDate, #snoozeTime', () => {
    $(`input[value="${CUSTOM}"]`, dialog.root).checked = true;
    refresh();
  });
  refresh();
  return { formatter, timeZone };
}

/**
 * Snoozes messages: opens the dialog, then moves them and registers the reminder.
 * @param {{folder: object, uid: number, subject?: string, from?: string}[]} items
 * @param {(items: object[]) => void} [onSnoozed] called with the items that were snoozed
 */
export async function openSnooze(items, onSnoozed) {
  const usable = snoozableItems(items);
  if (usable.length === 0) {
    toast('Messages in Drafts, in the Snoozed folder or in other mail accounts cannot be snoozed.', 'error');
    return;
  }
  const shown = usable.length === items.length ? '' : ' Messages that cannot be snoozed are left where they are.';
  const zone = await openTimeDialog({
    title: usable.length === 1 ? 'Snooze' : `Snooze ${usable.length} messages`,
    lead: `Bring ${usable.length === 1 ? 'this message' : 'these messages'} back to the top of your inbox, unread.${shown}`,
    confirmLabel: 'Snooze',
    onChoose: async (at) => {
      try {
        const moved = await snoozeMessages(usable, at);
        toast(`Snoozed until ${shortSendTime(at, zone.formatter, zone.timeZone)}`);
        onSnoozed?.(moved);
      } catch (error) {
        if (Array.isArray(error?.moved) && error.moved.length > 0) onSnoozed?.(error.moved);
        throw new Error(errorMessage(error, 'The message could not be snoozed.'), { cause: error });
      }
      return true;
    },
  });
}

/** Asks for a new time for a reminder (change the time, snooze a follow-up again, try again later). */
export async function openReschedule(job, { title, lead, confirmLabel, done }) {
  const zone = await openTimeDialog({
    title,
    lead,
    confirmLabel,
    current: Date.parse(job.dueAt),
    onChoose: async (at) => {
      await rescheduleReminder(job, at);
      toast(`Reminder set for ${shortSendTime(at, zone.formatter, zone.timeZone)}`);
      done?.();
      return true;
    },
  });
}
