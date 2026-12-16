/** Loads the draft the composer opens with: waits for the accounts and preferences, then asks the server once. */
import { useEffect, useRef, useState } from 'react';
import { describeError, isOfflineError } from '@/core/errors';
import { useAccounts, useMailAccounts, useSogoPreferences } from '../queries';
import { openDraft, type OpenedDraft } from './open-draft';
import { useOutbox } from './outbox';
import type { ComposeParams } from './route';

export type OpenState =
  | { status: 'loading' }
  | { status: 'ready'; opened: OpenedDraft; defaults: Record<string, unknown> }
  | { status: 'error'; message: string; offline: boolean };

const idFactory = (): (() => string) => {
  let count = 0;
  return () => {
    count += 1;
    return `a${Date.now().toString(36)}${count}`;
  };
};

export function useOpenedDraft(params: ComposeParams): { state: OpenState; retry: () => void } {
  const accountsQuery = useAccounts();
  const prefsQuery = useSogoPreferences();
  const accounts = useMailAccounts();
  const [state, setState] = useState<OpenState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const startedFor = useRef(-1);
  const waiting = accountsQuery.isPending || prefsQuery.isPending;
  const defaults = prefsQuery.data?.defaults;

  useEffect(() => {
    if (waiting || startedFor.current === attempt) return;
    // One server draft per attempt, even when the effect runs twice.
    startedFor.current = attempt;
    const resolved = defaults ?? {};

    const load = async (): Promise<OpenState> => {
      const outbox = params.outbox ? useOutbox.getState().items.find((item) => item.id === params.outbox) : undefined;
      if (params.outbox && !outbox) {
        return { status: 'error', message: 'That message is no longer in the outbox.', offline: false };
      }
      if (outbox && !useOutbox.getState().beginEdit(outbox.id)) {
        return { status: 'error', message: 'That message is being sent right now.', offline: false };
      }
      try {
        const opened = await openDraft(params, { accounts, defaults: resolved, outbox, makeId: idFactory() });
        return { status: 'ready', opened, defaults: resolved };
      } catch (error) {
        return { status: 'error', message: describeError(error, errorFallback(error)), offline: isOfflineError(error) };
      }
    };
    void load().then(setState);
  }, [waiting, attempt, params, accounts, defaults]);

  return {
    state,
    retry: () => {
      setState({ status: 'loading' });
      setAttempt((value) => value + 1);
    },
  };
}

/** Errors that are not from the server (a missing parameter) carry their own sentence. */
function errorFallback(error: unknown): string {
  return error instanceof Error && error.message !== '' ? error.message : 'The message could not be opened.';
}
