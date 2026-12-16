/**
 * Everything the settings views read from SOGo, loaded once per visit:
 *  - defaults and settings (core/prefs.js, jsonDefaults + jsonSettings),
 *  - the server flags and option lists scraped from the Preferences page (model/server-info.js),
 *  - whether an external Sieve script is active (GET activeExternalSieveScripts: 204 yes, 404 no).
 */
import { sogo } from '../../core/api.js';
import { loadPreferences } from '../../core/prefs.js';
import { parsePreferencesPage } from './model/server-info.js';

/**
 * Fetches the Preferences page as text; it is parsed, never rendered. A page without any of SOGo's preference fields
 * (a login page, an error page, an overloaded server) is flagged `loadFailed`, so the sections that need it say the
 * server did not answer instead of claiming the account does not have them, and everything else in Settings still opens.
 */
async function fetchServerInfo() {
  const page = await sogo.get(['Preferences'], undefined, { expect: 'text' });
  const info = parsePreferencesPage(page);
  return page.includes('app.preferences.defaults.') ? info : { ...info, loadFailed: true };
}

/** True when the user has an active Sieve script that SOGo did not write. */
async function fetchExternalSieve() {
  try {
    await sogo.get('activeExternalSieveScripts', undefined, { expect: 'text' });
    return true;
  } catch {
    return false;
  }
}

/** @returns the loaded store; call refresh*() after saves */
export async function loadStore() {
  const [prefs, info] = await Promise.all([loadPreferences(true), fetchServerInfo()]);
  const store = {
    info,
    prefs,
    sieveExternal: false,
    async refreshPrefs() {
      store.prefs = await loadPreferences(true);
    },
    async refreshInfo() {
      store.info = await fetchServerInfo();
    },
    async refreshSieve() {
      store.sieveExternal = store.info.features.mail ? await fetchExternalSieve() : false;
    },
  };
  await store.refreshSieve();
  return store;
}
