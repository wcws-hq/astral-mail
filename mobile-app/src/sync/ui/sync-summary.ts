import type { ExchangeStage } from '../exchange/state';

/** The subtitle of the Calendar and contacts row in Settings. The Exchange account comes first: it is the main route. */
export function syncSummary(settings: { calendar: boolean; contacts: boolean; exchange: ExchangeStage }): string {
  if (settings.exchange === 'done') return 'Sync with the Calendar and Contacts apps: set up';
  if (settings.exchange === 'waiting') return 'Sync with the Calendar and Contacts apps: finish in Settings';
  if (settings.calendar && settings.contacts) return 'Calendar and contacts synced';
  if (settings.calendar) return 'Calendar synced';
  if (settings.contacts) return 'Contacts synced';
  return 'Off';
}
