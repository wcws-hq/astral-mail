/** The one request of the cards: what the server read from this message. */
import { request } from '../../../core/api.js';
import { messageSegments } from '../paths.js';
import { normalizeCards } from './model.js';

/**
 * The validated cards of a message. Any failure (offline, 404, a message the server could not read, an answer that
 * is not what was promised) is no cards: the summary is a convenience and never an error.
 */
export async function fetchCards(folder, uid) {
  try {
    return normalizeCards(await request('/api/cards', { method: 'POST', json: { segments: messageSegments(folder.accountId, folder.path, uid) } }));
  } catch {
    return [];
  }
}
