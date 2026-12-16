/**
 * SOGo user preferences. `defaults` holds the settings shown in SOGo's Preferences dialog
 * (general, calendar, contacts, mail, vacation, forward, filters, accounts) and `settings`
 * holds per-module UI state. SOGo's save replaces whole objects, so always send complete
 * `defaults` and `settings` objects, as SOGo's own UI does.
 */
import { sogo } from './api.js';

let cache = null;

/** Loads (or reloads) preferences from SOGo. */
export async function loadPreferences(force = false) {
  if (cache && !force) return cache;
  const [defaults, settings] = await Promise.all([sogo.get('jsonDefaults'), sogo.get('jsonSettings')]);
  cache = { defaults: defaults ?? {}, settings: settings ?? {} };
  return cache;
}

/** Synchronous access to the loaded preferences; throws if loadPreferences() has not completed. */
export function getPreferences() {
  if (!cache) throw new Error('Preferences are not loaded yet');
  return cache;
}

/**
 * Saves complete `defaults` and `settings` objects to SOGo and refreshes the cache.
 * @param {{defaults: object, settings: object}} next
 */
export async function savePreferences(next) {
  await sogo.post(['Preferences', 'save'], next);
  return loadPreferences(true);
}
