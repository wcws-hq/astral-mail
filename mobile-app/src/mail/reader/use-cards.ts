/**
 * The email cards of a message (web/js/views/mail/cards/service.js): what the server read from the message, validated.
 * Cards are a convenience and never an error: offline, a 404 (a server without the route), a message the server could not
 * read, or an answer that is not what was promised all mean "no cards".
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';
import { describeError } from '@/core/errors';
import { getApi } from '@/core/runtime';
import { toast, toastError } from '@/ui';
import { imipAction, type MailboxRef } from '../api';
import { PERSIST, mailKeys } from '../keys';
import { imipBody, imipSegments, type Invitation } from '../parts';
import { messageSegments } from '../paths';
import { buildCardItems, type CardItem } from './card-invitations';
import { normalizeCards, type Card } from './cards-model';

const NO_CARDS: Card[] = [];

export interface MessageCards {
  items: CardItem[];
  /** The cards are still being asked for. */
  loading: boolean;
}

export function useCards(input: {
  ref: MailboxRef | null;
  uid: number;
  folderId: string;
  invitations: readonly Invitation[];
  ownEmail: string;
}): MessageCards {
  const { ref, uid, folderId, invitations, ownEmail } = input;
  const query = useQuery({
    queryKey: mailKeys.card(folderId, uid),
    enabled: ref !== null,
    queryFn: async (): Promise<Card[]> => {
      if (!ref) return NO_CARDS;
      const answer = await getApi().request('/api/cards', {
        method: 'POST',
        json: { segments: messageSegments(ref.accountId, ref.path, uid) },
      });
      return normalizeCards(answer);
    },
    meta: PERSIST,
    retry: false,
    staleTime: 5 * 60_000,
  });
  const cards = query.data ?? NO_CARDS;
  const items = useMemo(() => buildCardItems(cards, invitations, ownEmail), [cards, invitations, ownEmail]);
  return { items, loading: query.isLoading };
}

export interface ImipRunner {
  busy: boolean;
  /** Runs an iMIP action of SOGo on an invitation, then reloads the message so the answers are current. */
  run: (invitation: Invitation, action: string) => Promise<void>;
}

/** Accept, tentative, decline and the other actions SOGo offers for an invitation. */
export function useImip(ref: MailboxRef | null, uid: number, folderId: string): ImipRunner {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const run = useCallback(
    async (invitation: Invitation, action: string) => {
      if (!ref) return;
      setBusy(true);
      try {
        await imipAction(ref, uid, imipSegments(invitation, action), imipBody(action));
        toast('Calendar updated');
        await client.invalidateQueries({ queryKey: mailKeys.message(folderId, uid) });
        await client.invalidateQueries({ queryKey: mailKeys.card(folderId, uid) });
      } catch (error) {
        toastError(describeError(error));
      } finally {
        setBusy(false);
      }
    },
    [ref, client, folderId, uid],
  );
  return { busy, run };
}
