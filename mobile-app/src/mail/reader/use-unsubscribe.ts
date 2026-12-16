/**
 * Unsubscribing from the message being read. The offer is asked of the server once for mail that looks like a mailing
 * (quiet: a failure only means no banner); a message that does not look like one can still be unsubscribed from the More
 * sheet. The senders that were unsubscribed from are kept with the saved mail of this mailbox (cleared on sign-out), so
 * the banner can say "You unsubscribed on ..." when the sender writes again.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as WebBrowser from 'expo-web-browser';
import { router } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { describeError, ApiError } from '@/core/errors';
import { getApi } from '@/core/runtime';
import { toast, toastError } from '@/ui';
import type { MailboxRef } from '../api';
import type { Address } from '../messages';
import { messageSegments } from '../paths';
import { PERSIST } from '../keys';
import {
  findUnsubscribed,
  normalizeUnsubscribed,
  rememberUnsubscribed,
  rememberedText,
  type UnsubscribeHow,
  type UnsubscribedEntry,
} from '../unsubscribe-model';
import {
  afterOneClick,
  canUnsubscribe,
  composeParamsFor,
  firstStep,
  methodNote,
  parseOffer,
  type UnsubscribeOffer,
  type UnsubscribeStep,
} from './unsubscribe-flow';

const INSPECT = '/api/unsubscribe/inspect';
const PERFORM = '/api/unsubscribe/perform';
const UNSUBSCRIBED_KEY = ['mail', 'unsubscribed'] as const;
const OFFER_STALE_MS = 5 * 60_000;
const NO_ENTRIES: UnsubscribedEntry[] = [];

export type UnsubscribeBanner = { kind: 'offer'; note: string } | { kind: 'remembered'; text: string } | null;

export interface Unsubscribe {
  /** Whether the More sheet may offer Unsubscribe. */
  eligible: boolean;
  banner: UnsubscribeBanner;
  busy: boolean;
  /** The confirmation that is open, if any. */
  step: UnsubscribeStep | null;
  offer: UnsubscribeOffer | null;
  start: () => Promise<void>;
  /** Confirms the open step; for 'choose' pass the method picked. */
  confirm: (method?: 'email' | 'web') => Promise<void>;
  cancel: () => void;
}

const dateText = (time: number): string =>
  new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

export function useUnsubscribe(input: {
  ref: MailboxRef | null;
  uid: number;
  folderId: string;
  folderType: string;
  sender: Address;
  ownEmail: string;
  /** The message looks like a mailing: ask the server about it without being asked. */
  bulk: boolean;
}): Unsubscribe {
  const { ref, uid, folderId, folderType, sender, ownEmail, bulk } = input;
  const client = useQueryClient();
  const eligible = ref !== null && canUnsubscribe({ senderEmail: sender.email, ownEmail, folderType });
  const name = sender.name || sender.email;

  const offerOptions = useMemo(
    () => ({
      queryKey: ['mail', 'unsubscribe', folderId, uid] as const,
      queryFn: async (): Promise<UnsubscribeOffer | null> => {
        if (!ref) return null;
        const answer = await getApi().request(INSPECT, {
          method: 'POST',
          json: { segments: messageSegments(ref.accountId, ref.path, uid) },
        });
        return parseOffer(answer);
      },
      staleTime: OFFER_STALE_MS,
      retry: false,
    }),
    [ref, folderId, uid],
  );
  const offerQuery = useQuery({ ...offerOptions, enabled: eligible && bulk });
  const remembered = useQuery({
    queryKey: UNSUBSCRIBED_KEY,
    queryFn: () => NO_ENTRIES,
    staleTime: Infinity,
    gcTime: Infinity,
    meta: PERSIST,
  });

  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<UnsubscribeStep | null>(null);
  const [offer, setOffer] = useState<UnsubscribeOffer | null>(null);

  const list = useMemo(() => normalizeUnsubscribed(remembered.data ?? NO_ENTRIES), [remembered.data]);
  const entry = eligible ? findUnsubscribed(list, sender.email) : undefined;

  const remember = useCallback(
    (how: UnsubscribeHow) => {
      client.setQueryData<UnsubscribedEntry[]>(UNSUBSCRIBED_KEY, (current) =>
        rememberUnsubscribed(normalizeUnsubscribed(current ?? NO_ENTRIES), {
          email: sender.email,
          how,
          at: Date.now(),
        }),
      );
    },
    [client, sender.email],
  );

  const start = useCallback(async () => {
    if (busy || !eligible) return;
    setBusy(true);
    try {
      const found = await client.query(offerOptions);
      if (!found) {
        toast('This message does not offer a way to unsubscribe.');
        return;
      }
      setOffer(found);
      setStep(firstStep(found));
    } catch (error) {
      toastError(describeError(error));
    } finally {
      setBusy(false);
    }
  }, [busy, eligible, client, offerOptions]);

  const writeEmail = useCallback(
    (found: UnsubscribeOffer) => {
      if (!found.mailto) return;
      remember('email');
      router.push({ pathname: '/compose', params: { ...composeParamsFor(found.mailto) } });
    },
    [remember],
  );

  const openPage = useCallback(
    async (found: UnsubscribeOffer) => {
      if (!found.web) return;
      remember('web');
      await WebBrowser.openBrowserAsync(found.web.url);
    },
    [remember],
  );

  const confirm = useCallback(
    async (method?: 'email' | 'web') => {
      const found = offer;
      const current = step;
      if (!found || !current || !ref) return;
      setStep(null);
      if (current === 'email' || (current === 'choose' && method === 'email')) {
        writeEmail(found);
        return;
      }
      if (current === 'web' || (current === 'choose' && method === 'web')) {
        await openPage(found);
        return;
      }
      if (current !== 'one-click') return;
      setBusy(true);
      try {
        await getApi().request(PERFORM, {
          method: 'POST',
          json: { segments: messageSegments(ref.accountId, ref.path, uid) },
        });
        remember('one-click');
        toast('Unsubscribed. The sender may take a few days to stop.');
      } catch (error) {
        toastError(
          error instanceof ApiError && error.status === 502
            ? 'The sender did not accept the request.'
            : describeError(error),
        );
        // Another way may still work.
        setStep(afterOneClick(found));
      } finally {
        setBusy(false);
      }
    },
    [offer, step, ref, uid, remember, writeEmail, openPage],
  );

  const cancel = useCallback(() => {
    setStep(null);
  }, []);

  const shown = offerQuery.data ?? null;
  let banner: UnsubscribeBanner = null;
  if (entry) banner = { kind: 'remembered', text: rememberedText(entry, name, dateText(entry.at)) };
  else if (eligible && shown) banner = { kind: 'offer', note: methodNote(shown) };

  return { eligible, banner, busy, step, offer: offer ?? shown, start, confirm, cancel };
}
