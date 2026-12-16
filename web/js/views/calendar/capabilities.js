/**
 * Server features SOGo only exposes inside rendered HTML. The appointment editor template is rendered
 * with the reminder editor included, so one fetch answers both questions.
 */
import { fetchEditorTemplate } from './api.js';

let cached = null;

/**
 * Reads the two switches out of the template markup: the "send an e-mail" reminder choice exists only
 * when SOGoEnableEMailAlarms is on, and the Jitsi button only when Jitsi links are enabled.
 */
export function parseEditorCapabilities(markup) {
  const text = String(markup ?? '');
  return { emailAlarms: /value="email"/.test(text), jitsi: /addJitsiUrl/.test(text) };
}

/** Loads the capabilities once per page load; a failed lookup means "feature off" and is not cached. */
export async function loadCapabilities() {
  if (cached) return cached;
  try {
    cached = parseEditorCapabilities(await fetchEditorTemplate());
    return cached;
  } catch {
    return { emailAlarms: false, jitsi: false };
  }
}
