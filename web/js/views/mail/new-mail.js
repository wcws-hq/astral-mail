/** Starts the app-wide new-mail alerts (core/alerts.js) with the mail inbox as their source. Called once from app.js. */
import { $, esc } from '../../core/dom.js';
import { startAlerts } from '../../core/alerts.js';
import { iconSvg } from '../../core/icons.js';
import { getPreferences } from '../../core/prefs.js';
import { refreshIntervalMs } from './folders.js';
import { createInboxFeed, inboxNode, inboxUnseen } from './inbox-feed.js';
import { folderSegments, messageRouteSegments } from './route.js';
import { subscribe } from './store.js';

const TOAST_MS = 6000;

/** An in-page note that new mail arrived, styled like the other toasts with a mail icon. */
function mailToast(text) {
  const stack = $('#toastStack');
  if (!stack) return;
  const node = document.createElement('div');
  node.className = 'toast mail-toast';
  node.setAttribute('role', 'status');
  node.innerHTML = `<span class="icon">${iconSvg('mail')}</span><span>${esc(text)}</span>`;
  stack.appendChild(node);
  window.setTimeout(() => {
    node.remove();
  }, TOAST_MS);
}

/**
 * @param {{navigate: (target: string) => void, href: (area: string, ...segments: (string | number)[]) => string}} ctx
 * @returns {() => void} stops the alerts
 */
export function startNewMailAlerts(ctx) {
  const feed = createInboxFeed();
  const alerts = startAlerts({
    fetchSnapshot: feed.snapshot,
    loadMessages: feed.loadMessages,
    getRefreshMs: () => refreshIntervalMs(getPreferences().defaults.SOGoRefreshViewCheck),
    onOpen: (uid) => {
      const inbox = inboxNode();
      if (!inbox) return;
      const segments = uid === null ? folderSegments(inbox.accountId, inbox.path) : messageRouteSegments(inbox.accountId, inbox.path, uid);
      ctx.navigate(ctx.href('mail', ...segments));
    },
    toast: mailToast,
  });
  const unsubscribe = subscribe(() => alerts.setUnread(inboxUnseen()));
  const stop = () => {
    unsubscribe();
    alerts.stop();
    window.removeEventListener('pagehide', onPageHide);
  };
  // A page that goes into the back/forward cache is frozen, not closed: keep the alerts for when it comes back.
  const onPageHide = (event) => {
    if (!event.persisted) stop();
  };
  window.addEventListener('pagehide', onPageHide);
  return stop;
}
