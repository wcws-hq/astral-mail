import type { SignInLog } from './audit.ts';
import type { Config } from './config.ts';
import { ImapSourceProbe } from './import-imap.ts';
import { ImportStore } from './import-store.ts';
import { MailImport } from './mail-import.ts';
import type { Scheduling } from './schedule-setup.ts';

interface Log {
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
}

/**
 * Builds the mail import when it can work: it needs the mailcow API key (to create the sync jobs) and the schedule store's
 * directory (where its list of imports is kept, next to the queue). Returns undefined otherwise, so no route and no timer exists.
 */
export async function createMailImport(config: Config, scheduling: Scheduling | undefined, audit: SignInLog, log: Log): Promise<MailImport | undefined> {
  const { scheduledSend } = config;
  if (!scheduledSend.enabled || scheduling?.api === undefined) return undefined;
  const store = await ImportStore.open({ directory: scheduledSend.storePath });
  return new MailImport({ api: scheduling.api, store, probe: new ImapSourceProbe({ devTargets: config.mailImport.devTargets }), audit, log });
}
