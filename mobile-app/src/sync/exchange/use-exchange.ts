import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Linking } from 'react-native';
import { SessionEndedError, describeError } from '@/core/errors';
import { getApi } from '@/core/runtime';
import { toast } from '@/ui';
import {
  ExchangeError,
  createExchangeProfile,
  fetchExchangeStatus,
  revokeExchangePassword,
  type ExchangeStatus,
  type PhonePassword,
} from './api';
import { EXCHANGE_COPY } from './copy';
import { useExchangeState, type ExchangeStart } from './state';

export const exchangeStatusKey = ['sync', 'exchange-status'] as const;

export type ExchangeView =
  { state: 'loading' } | { state: 'ready'; status: ExchangeStatus } | { state: 'failed'; error: ExchangeError };

export interface ExchangeSetup {
  view: ExchangeView;
  started: ExchangeStart | null;
  /** The profile is being made or handed to Safari. */
  launching: boolean;
  /** A password is being revoked. */
  revoking: boolean;
  /** What went wrong with the last action, in plain words. */
  notice: string | null;
  /** Makes the password and the profile and opens the download in Safari. */
  begin: () => Promise<void>;
  /** The person says they finished the steps in Settings. */
  finish: () => void;
  /** Revokes a password. The one this phone started is also forgotten. */
  revoke: (password: PhonePassword) => Promise<void>;
  /** Fetches the status again. */
  retry: () => void;
  dismissNotice: () => void;
}

const wordsFor = (error: unknown): string => (error instanceof ExchangeError ? error.message : describeError(error));

/**
 * The Exchange route for the Calendar and Contacts apps. The profile has to reach iOS through Safari, which has no
 * session, so the server hands out a one-time address. It is opened with the system's own URL handler: the in-app browser
 * of expo-web-browser is an SFSafariViewController inside this app, and installing a profile is a job for Safari itself.
 */
export function useExchangeSetup(): ExchangeSetup {
  const queryClient = useQueryClient();
  const started = useExchangeState((state) => state.started);
  const setState = useExchangeState((state) => state.set);
  const [launching, setLaunching] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const query = useQuery({
    queryKey: exchangeStatusKey,
    queryFn: fetchExchangeStatus,
    staleTime: 15_000,
    retry: false,
  });
  const view: ExchangeView = query.data
    ? { state: 'ready', status: query.data }
    : query.error
      ? {
          state: 'failed',
          error:
            query.error instanceof ExchangeError ? query.error : new ExchangeError('other', describeError(query.error)),
        }
      : { state: 'loading' };

  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: exchangeStatusKey });
  };

  const begin = async (): Promise<void> => {
    setNotice(null);
    setLaunching(true);
    try {
      const profile = await createExchangeProfile();
      setState({
        started: { passwordId: profile.password.id, name: profile.password.name, startedAt: Date.now(), done: false },
      });
      try {
        await Linking.openURL(getApi().url(profile.path));
      } catch {
        // Nothing was handed to iOS, so the password that exists only for the profile must not outlive it.
        await revokeExchangePassword(profile.password.id).catch(() => undefined);
        setState({ started: null });
        setNotice(EXCHANGE_COPY.openFailed);
      }
    } catch (error) {
      // a session that ended already took the person back to sign-in
      if (!(error instanceof SessionEndedError)) setNotice(wordsFor(error));
    } finally {
      setLaunching(false);
      refresh();
    }
  };

  const revoke = async (password: PhonePassword): Promise<void> => {
    setNotice(null);
    setRevoking(true);
    try {
      await revokeExchangePassword(password.id);
    } catch (error) {
      // A password that is already gone is what was asked for.
      if (!(error instanceof ExchangeError && error.kind === 'not-found')) {
        if (!(error instanceof SessionEndedError)) setNotice(wordsFor(error));
        setRevoking(false);
        return;
      }
    }
    const own = useExchangeState.getState().started?.passwordId === password.id;
    if (own) setState({ started: null });
    toast(own ? EXCHANGE_COPY.removed : EXCHANGE_COPY.revoked);
    setRevoking(false);
    refresh();
  };

  return {
    view,
    started,
    launching,
    revoking,
    notice,
    begin,
    finish: () => {
      if (started) setState({ started: { ...started, done: true } });
    },
    revoke,
    retry: () => {
      void query.refetch();
    },
    dismissNotice: () => {
      setNotice(null);
    },
  };
}
