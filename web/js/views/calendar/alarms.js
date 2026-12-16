/**
 * In-page reminders. Follows js/Preferences/Preferences.service.js getAlarms/showAlarm: fetch the alarms of the next
 * 48 hours, wait for the next one, mark it triggered by viewing it with resetAlarm, then show it. Snoozing views
 * the item with snoozeAlarm=<minutes>. The browser Notification API is used only when the person already
 * allowed it and SOGoDesktopNotifications is on; this code never asks for permission.
 */
import { getAlerts } from '../../core/alerts.js';
import { html, on, render } from '../../core/dom.js';
import { iconize } from '../../core/icons.js';
import { errorMessage } from '../../core/ui.js';
import { fetchAlarms, fetchItemForAlarm } from './api.js';
import { RECHECK_MS, SNOOZE_MINUTES, splitDue, waitMs } from './alarm-schedule.js';
import { parseAlarms } from './listing.js';

const STACK_ID = 'alarmStack';
const SECONDS = 1000;

function stack() {
  let node = document.getElementById(STACK_ID);
  if (!node) {
    node = document.createElement('div');
    node.id = STACK_ID;
    node.className = 'alarm-stack';
    node.setAttribute('role', 'region');
    node.setAttribute('aria-label', 'Reminders');
    document.body.appendChild(node);
  }
  return node;
}

/**
 * Starts watching alarms. Returns an object with `refresh()` (fetch again, for use after changes) and `stop()`.
 * @param {{navigate: (hash: string) => void, defaults: object, onError?: (message: string) => void}} options
 */
export function startAlarms({ navigate, defaults, onError }) {
  let timer = 0;
  let recheck = 0;
  let stopped = false;
  const shown = new Set();

  const notify = (view) => {
    if (!defaults.SOGoDesktopNotifications || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    const body = [view.localizedStartDate, view.localizedStartTime].filter(Boolean).join(' ');
    const notification = new Notification(view.summary || 'Reminder', { body, tag: `calendar-${view.id}` });
    notification.onclick = () => {
      window.focus();
      notification.close();
    };
  };

  const card = (alarm, view) => {
    const key = `${alarm.folder}/${alarm.name}`;
    if (shown.has(key)) return;
    shown.add(key);
    const node = document.createElement('div');
    node.className = 'alarm-card';
    node.dataset.alarm = key;
    node.setAttribute('role', 'alert');
    const when = [view.localizedStartDate, view.isAllDay ? 'all day' : view.localizedStartTime].filter(Boolean).join(' ');
    node.innerHTML = String(html`<div class="alarm-head"><span data-icon="bell"></span><div><b>${view.summary || '(no title)'}</b><small>${when}${view.location ? ` · ${view.location}` : ''}</small></div></div>
      <div class="alarm-actions"><label class="sr-only" for="snooze-${key}">Snooze for</label>
        <select class="text-field compact" id="snooze-${key}" data-snooze-minutes>${SNOOZE_MINUTES.map((minutes) => html`<option value="${minutes}">${minutes < 60 ? `${minutes} minutes` : '1 hour'}</option>`)}</select>
        <button type="button" class="btn small" data-alarm-snooze>Snooze</button>
        <button type="button" class="btn small" data-alarm-open>Open</button>
        <button type="button" class="btn small primary" data-alarm-dismiss>Dismiss</button></div>`);
    stack().appendChild(node);
    iconize(node);
    on(node, 'click', '[data-alarm-dismiss]', () => {
      shown.delete(key);
      node.remove();
    });
    on(node, 'click', '[data-alarm-open]', () => {
      const day = /^(\d{4})-(\d{2})-(\d{2})/.exec(view.startDate ?? '');
      shown.delete(key);
      node.remove();
      if (day) navigate(`#/calendar/day/${day[1]}${day[2]}${day[3]}`);
    });
    on(node, 'click', '[data-alarm-snooze]', async (_event, button) => {
      button.disabled = true;
      try {
        await fetchItemForAlarm(alarm.folder, alarm.name, { snoozeMinutes: Number(node.querySelector('[data-snooze-minutes]').value) });
        shown.delete(key);
        node.remove();
        getAlerts()?.playEvent('snooze');
        schedule();
      } catch (error) {
        button.disabled = false;
        onError?.(errorMessage(error));
      }
    });
  };

  async function trigger(alarm) {
    try {
      const view = await fetchItemForAlarm(alarm.folder, alarm.name);
      if (stopped) return;
      notify(view);
      getAlerts()?.playEvent('calendar');
      card(alarm, view);
    } catch (error) {
      onError?.(errorMessage(error));
    }
  }

  async function schedule() {
    window.clearTimeout(timer);
    if (stopped) return;
    let alarms;
    try {
      alarms = parseAlarms(await fetchAlarms(Math.floor(Date.now() / SECONDS)));
    } catch {
      return;
    }
    if (stopped) return;
    const now = Math.floor(Date.now() / SECONDS);
    const { due, next } = splitDue(alarms, now);
    for (const alarm of due) {
      if (!shown.has(`${alarm.folder}/${alarm.name}`)) await trigger(alarm);
    }
    if (next) timer = window.setTimeout(() => void schedule(), waitMs(next, now));
  }

  void schedule();
  recheck = window.setInterval(() => void schedule(), RECHECK_MS);
  return {
    refresh: () => schedule(),
    stop() {
      stopped = true;
      window.clearTimeout(timer);
      window.clearInterval(recheck);
      render(stack(), '');
    },
  };
}
