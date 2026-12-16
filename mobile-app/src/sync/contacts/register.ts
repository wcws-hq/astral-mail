/**
 * Builds the real contacts feature and registers it with the runner. Import this once from the app root.
 */
import { useSession } from '@/auth/session-store';
import { deleteCards, fetchBooks, fetchEntry, fetchHeaders, newCardId, queryBook, saveCard } from '@/contacts/api';
import { isFeatureEnabled } from '../settings';
import { registerFeature } from '../registry';
import { requestSync } from '../runner';
import { createContactsFeature } from './feature';
import { expoContactsStore, watchContactChanges } from './expo-store';

registerFeature(
  createContactsFeature({
    store: expoContactsStore,
    api: { fetchBooks, queryBook, fetchHeaders, fetchEntry, newCardId, saveCard, deleteCards },
    login: () => useSession.getState().session?.username,
    isEnabled: () => isFeatureEnabled('contacts'),
    now: () => Date.now(),
  }),
);

/**
 * Asks for a contacts sync whenever the phone's contacts change. Returns the unsubscribe. The host keeps it
 * subscribed while contacts sync is on.
 */
export function watchNativeContacts(): () => void {
  return watchContactChanges(() => {
    void requestSync('native-change', ['contacts']);
  });
}
