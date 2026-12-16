/** Application entry point: checks the session, preloads preferences and starts the router. */
import { sogo } from './core/api.js';
import { $ } from './core/dom.js';
import { applyStoredLayout } from './core/layout-store.js';
import { getPreferences, loadPreferences } from './core/prefs.js';
import { initProductivity } from './core/productivity.js';
import { initContactCards } from './core/contact-card.js';
import { href, navigate, startRouter } from './core/router.js';
import { getSession, loadSession, redirectToLogin } from './core/session.js';
import { applyTheme, clearSearch, initShell, onSearch, onSearchOptions, setActiveNav, setTitle } from './core/shell.js';
import { showError, showLoading, toast } from './core/ui.js';
import { isOffline } from './core/connectivity.js';
import { offlineLocked, restoreOfflineSession, startIdleLock, startOffline } from './core/offline-reads.js';
import { initPwa } from './core/pwa.js';
import { startAlarms } from './views/calendar/alarms.js';
import { startImportWatcher } from './views/import/watcher.js';

const AREAS = {
  overview: () => import('./views/overview/index.js'),
  mail: () => import('./views/mail/index.js'),
  compose: () => import('./views/mail/index.js'),
  calendar: () => import('./views/calendar/index.js'),
  contacts: () => import('./views/contacts/index.js'),
  settings: () => import('./views/settings/index.js'),
};

async function boot() {
  applyTheme();
  applyStoredLayout();
  let session;
  try {
    session = await loadSession();
  } catch (error) {
    // Only a request that got no answer at all starts the page from the sign-in answer saved on this device (offline
    // reading). An answer from the server, even an error one, is shown as it is.
    if (error?.code !== 'offline') {
      showError($('#view'), error, () => window.location.reload());
      return;
    }
    session = await restoreOfflineSession();
    if (!session) {
      const locked = offlineLocked();
      showError($('#view'), new Error(locked ? 'Offline reading is locked after a period of inactivity. Connect and sign in to continue.' : 'The webmail server is not reachable.'), () => window.location.reload());
      return;
    }
    startIdleLock(() => window.location.reload());
  }
  if (!session) {
    redirectToLogin();
    return;
  }

  initShell({ session });
  initPwa();
  if (!session.offline && (await startOffline(session))?.autoEnabled) {
    toast('Recent mail is kept encrypted on this device so it opens faster, even after you sign out. Turn it off in Settings, Offline, if this is a shared computer.');
  }
  const view = $('#view');
  showLoading(view, 'Opening your mailbox');

  try {
    await loadPreferences();
    // Now the saved settings are known: a browser that has no local copy of them yet (a new device) gets its look here.
    applyStoredLayout();
  } catch (error) {
    showError(view, error, () => window.location.reload());
    return;
  }

  const ctx = {
    session: getSession(),
    api: sogo,
    shell: { setTitle, onSearch, onSearchOptions, clearSearch },
    navigate,
    href,
    toast,
  };
  initProductivity(ctx);
  initContactCards(ctx);
  ctx.alarms = startAlarms({
    navigate,
    defaults: getPreferences().defaults,
    onError: (message) => {
      if (!isOffline()) toast(message, 'error');
    },
  });

  const mail = await AREAS.mail();
  mail.mountSidebar($('#mailFolders'), { ...ctx, route: { area: 'mail', path: [], query: new URLSearchParams() } });
  mail.startNewMailAlerts(ctx);
  if (ctx.session.mailImport === true) startImportWatcher();

  await startRouter({
    areas: AREAS,
    container: view,
    getContext: () => ctx,
    onRoute: (route) => {
      setActiveNav(route.area);
      document.body.classList.remove('sidebar-open');
    },
    onError: (error, container) => showError(container, error, () => window.location.reload()),
  });
}

void boot();
