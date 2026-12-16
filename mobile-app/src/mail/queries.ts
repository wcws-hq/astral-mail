/** The server state the mail screens read: accounts, folders and their counts, SOGo preferences. */
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { listAccounts, listFolders, loadPreferences, unseenCounts, type RawAccount } from './api';
import { useFolderState } from './folder-state';
import {
  applySpecialMailboxes,
  buildFolderTree,
  describeQuota,
  flattenTree,
  orderRoots,
  unseenTargets,
  type FolderNode,
} from './folders';
import { PERSIST, mailKeys } from './keys';
import { parseLabels, type Label } from './messages';
import type { MailAccount } from './compose-model';

export interface Account extends RawAccount {
  id: string;
}

export function useAccounts() {
  return useQuery({
    queryKey: mailKeys.accounts(),
    queryFn: async (): Promise<Account[]> => {
      const list = await listAccounts();
      return (Array.isArray(list) ? list : []).map((account, index) => ({ ...account, id: String(index) }));
    },
    meta: PERSIST,
    staleTime: 5 * 60_000,
  });
}

export function useSogoPreferences() {
  return useQuery({
    queryKey: mailKeys.preferences(),
    queryFn: loadPreferences,
    meta: PERSIST,
    staleTime: 5 * 60_000,
  });
}

/** Label definitions from the mail preferences (SOGoMailLabelsColors). */
export function useLabels(): Label[] {
  const { data } = useSogoPreferences();
  return useMemo(() => parseLabels(data?.defaults.SOGoMailLabelsColors as Record<string, unknown> | undefined), [data]);
}

interface FolderPayload {
  accountId: string;
  mailboxes: unknown[];
  quotas: Record<string, unknown> | undefined;
}

export interface FolderTrees {
  /** One tree per account, special folders first. */
  trees: Map<string, FolderNode[]>;
  /** Every folder by its mailbox id ('0/folderINBOX'). */
  byId: Map<string, FolderNode>;
  /** The primary account's top level folders. */
  roots: FolderNode[];
  accounts: Account[];
  quota: { percent: number; label: string } | null;
  isLoading: boolean;
  isError: boolean;
  isFetching: boolean;
  refetch: () => Promise<unknown>;
}

const EMPTY_ACCOUNTS: Account[] = [];
const EMPTY_COUNTS: Record<string, number> = {};

/**
 * The folder tree of every account with unread counts merged in. Counts follow SOGo's own rule: the inbox, the folders
 * that are open in the tree, and the ones that already had a count (folders.ts unseenTargets).
 */
export function useFolders(): FolderTrees {
  const accountsQuery = useAccounts();
  const prefs = useSogoPreferences();
  const accounts = accountsQuery.data ?? EMPTY_ACCOUNTS;
  const expanded = useFolderState((state) => state.expanded);

  const payloads = useQuery({
    queryKey: [...mailKeys.all, 'folders', accounts.map((account) => account.id).join(',')],
    queryFn: async (): Promise<FolderPayload[]> =>
      Promise.all(
        accounts.map(async (account) => {
          const payload = await listFolders(account.id);
          return { accountId: account.id, mailboxes: payload?.mailboxes ?? [], quotas: payload?.quotas };
        }),
      ),
    enabled: accounts.length > 0,
    meta: PERSIST,
    staleTime: 60_000,
  });

  const structure = useMemo(() => {
    const trees = new Map<string, FolderNode[]>();
    for (const payload of payloads.data ?? []) {
      const account = accounts.find((entry) => entry.id === payload.accountId);
      const roots = orderRoots(
        applySpecialMailboxes(
          buildFolderTree(payload.accountId, { mailboxes: payload.mailboxes }),
          account?.specialMailboxes,
        ),
      );
      trees.set(payload.accountId, roots);
    }
    return trees;
  }, [payloads.data, accounts]);

  // Open branches decide which counts are asked for.
  const withExpansion = useMemo(() => {
    for (const roots of structure.values())
      for (const node of flattenTree(roots, true)) node.expanded = expanded.has(node.id);
    return structure;
  }, [structure, expanded]);

  const fetchAll = Number(prefs.data?.defaults.SOGoMailFetchAllUnseenCountFolders) === 1;
  const targets = useMemo(() => unseenTargets(withExpansion, fetchAll), [withExpansion, fetchAll]);
  const counts = useQuery({
    queryKey: [...mailKeys.unseen(), targets.join('|')],
    queryFn: async () => (await unseenCounts(targets)) ?? EMPTY_COUNTS,
    enabled: targets.length > 0,
    meta: PERSIST,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

  const countData = counts.data;
  const folderPayloads = payloads.data;
  const isLoading = accountsQuery.isLoading || payloads.isLoading;
  const isError = accountsQuery.isError || payloads.isError;
  const isFetching = accountsQuery.isFetching || payloads.isFetching || counts.isFetching;
  const { refetch: refetchAccounts } = accountsQuery;
  const { refetch: refetchFolders } = payloads;
  const { refetch: refetchCounts } = counts;
  return useMemo(() => {
    const byId = new Map<string, FolderNode>();
    for (const roots of withExpansion.values()) {
      for (const node of flattenTree(roots, true)) {
        const count = countData?.[node.id];
        if (count !== undefined) node.unseen = count;
        byId.set(node.id, node);
      }
    }
    const primary = folderPayloads?.find((payload) => payload.accountId === '0');
    return {
      trees: withExpansion,
      byId,
      roots: [...(withExpansion.get('0') ?? [])],
      accounts,
      quota: describeQuota(primary?.quotas),
      isLoading,
      isError,
      isFetching,
      refetch: () => Promise.all([refetchAccounts(), refetchFolders(), refetchCounts()]),
    };
  }, [
    withExpansion,
    countData,
    folderPayloads,
    accounts,
    isLoading,
    isError,
    isFetching,
    refetchAccounts,
    refetchFolders,
    refetchCounts,
  ]);
}

/** The accounts as the composer's identity helpers want them. */
export function useMailAccounts(): MailAccount[] {
  const { data } = useAccounts();
  return data ?? EMPTY_ACCOUNTS;
}
