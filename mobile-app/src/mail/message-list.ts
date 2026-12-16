/**
 * The message list of a folder, or of Starred (flagged messages of every folder). The first request asks SOGo for the
 * UID list and the first headers; later pages ask for the headers of the next UIDs. Same requests as web/js/views/mail/list.js.
 */
import { useInfiniteQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import { loadHeaders, viewFolder, type MailboxRef } from './api';
import { flattenTree, isSelectable, type FolderNode } from './folders';
import { PERSIST, mailKeys } from './keys';
import {
  intersectViews,
  parseHeaderRows,
  parseUidList,
  visibleEntries,
  type MessageSummary,
  type UidEntry,
} from './messages';
import { ATTACHMENT_FILTER, MIN_SEARCH_LENGTH, filterRequests, searchFilters, viewBody, type SortOrder } from './query';
import { mailboxId } from './paths';

export const PAGE_SIZE = 40;
const CONCURRENT_FOLDERS = 3;
/** Folder types the Starred view skips: it lists real mail, not the trash or the spam folder. */
const STARRED_SKIP_TYPES = new Set(['trash', 'junk', 'draft', 'templates', 'dropbox']);
const DEFAULT_ORDER: SortOrder = { sort: 'arrival', asc: false };
const STARRED_ORDER: SortOrder = { sort: 'date', asc: false };

export type ListChip = 'all' | 'unread' | 'starred' | 'attachments';

export interface ListFilters {
  text: string;
  scope: string;
  chip: ListChip;
  labels: string[];
}

export const NO_FILTERS: ListFilters = { text: '', scope: 'subject_or_from', chip: 'all', labels: [] };

export type ListTarget = { kind: 'folder'; folder: FolderNode } | { kind: 'starred'; folders: FolderNode[] };

/** A row of the list: where the message lives, its place in a thread, and its header once loaded. */
export interface ListRow {
  /** Unique across folders: '<mailbox id>:<uid>'. */
  key: string;
  ref: MailboxRef;
  folderId: string;
  folderName: string;
  entry: UidEntry;
  message: MessageSummary | undefined;
}

interface Entry extends UidEntry {
  folderId: string;
  folderName: string;
  ref: MailboxRef;
}

export interface Page {
  /** Every entry of the list; only the first page carries it. */
  entries: Entry[] | null;
  /** Headers of this page by row key. */
  messages: Record<string, MessageSummary>;
  threaded: boolean;
  unseenCount: number | null;
  offset: number;
}

export interface PageParam {
  offset: number;
  entries: Entry[];
}

export const rowKey = (folderId: string, uid: number): string => `${folderId}:${uid}`;

/** Folders the Starred view reads, in tree order. */
export function starredFolders(trees: Map<string, FolderNode[]>, accountId = '0'): FolderNode[] {
  return flattenTree(trees.get(accountId) ?? [], true).filter(
    (node) =>
      isSelectable(node) &&
      !STARRED_SKIP_TYPES.has(node.type) &&
      node.type !== 'shared' &&
      node.type !== 'otherUsers' &&
      node.type !== 'additional',
  );
}

export function scopeKey(filters: ListFilters, order: SortOrder): string {
  return JSON.stringify([
    filters.text.trim().length >= MIN_SEARCH_LENGTH ? filters.text.trim() : '',
    filters.scope,
    filters.chip,
    [...filters.labels].sort(),
    order.sort,
    order.asc,
  ]);
}

const refOf = (folder: FolderNode): MailboxRef => ({ accountId: folder.accountId, path: folder.path });

async function fetchFolder(folder: FolderNode, filters: ListFilters, order: SortOrder, starred: boolean) {
  const search = searchFilters(filters.scope, filters.text.trim().length >= MIN_SEARCH_LENGTH ? filters.text : '');
  const requests = filterRequests(search, filters.chip === 'attachments' ? [ATTACHMENT_FILTER] : []);
  const options = {
    unseenOnly: filters.chip === 'unread',
    flaggedOnly: starred || filters.chip === 'starred',
    labels: filters.labels,
    dry: starred,
  };
  const answers = await Promise.all(
    requests.map((request) => viewFolder(refOf(folder), viewBody(order, { ...options, ...request }))),
  );
  const merged = answers
    .map((answer) => answer ?? { uids: [], headers: [] })
    .reduce((first, second) => intersectViews(first, second));
  return {
    merged,
    entries: parseUidList(merged.uids, Boolean(merged.threaded)),
    headers: parseHeaderRows((merged as { headers?: unknown }).headers),
  };
}

async function fetchMissing(
  entries: Entry[],
  known: Record<string, MessageSummary>,
): Promise<Record<string, MessageSummary>> {
  const byFolder = new Map<string, Entry[]>();
  for (const entry of entries) {
    if (known[rowKey(entry.folderId, entry.uid)]) continue;
    byFolder.set(entry.folderId, [...(byFolder.get(entry.folderId) ?? []), entry]);
  }
  const loaded: Record<string, MessageSummary> = { ...known };
  await Promise.all(
    [...byFolder.values()].map(async (group) => {
      const first = group[0];
      if (!first) return;
      const rows = parseHeaderRows(
        await loadHeaders(
          first.ref,
          group.map((entry) => entry.uid),
        ),
      );
      for (const message of rows) loaded[rowKey(first.folderId, message.uid)] = message;
    }),
  );
  return loaded;
}

async function firstPage(target: ListTarget, filters: ListFilters, order: SortOrder): Promise<Page> {
  const starred = target.kind === 'starred';
  const folders = target.kind === 'starred' ? target.folders : [target.folder];
  const entries: Entry[] = [];
  const messages: Record<string, MessageSummary> = {};
  let threaded = false;
  let unseenCount: number | null = null;
  const queue = [...folders];
  const work = async (): Promise<void> => {
    for (let folder = queue.shift(); folder; folder = queue.shift()) {
      const { merged, entries: found, headers } = await fetchFolder(folder, filters, order, starred);
      if (!starred) {
        threaded = Boolean(merged.threaded);
        if (merged.unseenCount !== undefined && filters.chip !== 'unread') unseenCount = merged.unseenCount;
      }
      for (const entry of found)
        entries.push({ ...entry, folderId: folder.id, folderName: folder.name, ref: refOf(folder) });
      for (const message of headers) messages[rowKey(folder.id, message.uid)] = message;
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENT_FOLDERS, folders.length) }, work));
  const order2 = new Map(folders.map((folder, index) => [folder.id, index]));
  const sorted = starred
    ? entries
        .map((entry, index) => ({ entry, index }))
        .sort((a, b) => (order2.get(a.entry.folderId) ?? 0) - (order2.get(b.entry.folderId) ?? 0) || a.index - b.index)
        .map(({ entry }) => entry)
    : entries;
  const pageEntries = sorted.slice(0, PAGE_SIZE);
  return { entries: sorted, messages: await fetchMissing(pageEntries, messages), threaded, unseenCount, offset: 0 };
}

async function nextPage(param: PageParam): Promise<Page> {
  const slice = param.entries.slice(param.offset, param.offset + PAGE_SIZE);
  return {
    entries: null,
    messages: await fetchMissing(slice, {}),
    threaded: false,
    unseenCount: null,
    offset: param.offset,
  };
}

export interface MessageList {
  rows: ListRow[];
  total: number;
  unseenCount: number | null;
  threaded: boolean;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  isRefreshing: boolean;
  hasMore: boolean;
  loadMore: () => void;
  refresh: () => Promise<void>;
}

/** Collapsed thread roots (uid as text) are hidden from the rows; empty when nothing is collapsed. */
export function useMessageList(
  target: ListTarget | null,
  filters: ListFilters,
  options: { order?: SortOrder; collapsed?: ReadonlySet<string> } = {},
): MessageList {
  const queryClient = useQueryClient();
  const order = options.order ?? (target?.kind === 'starred' ? STARRED_ORDER : DEFAULT_ORDER);
  const targetId = target ? (target.kind === 'starred' ? 'starred' : target.folder.id) : '';
  const key = mailKeys.list(targetId, scopeKey(filters, order));
  const query = useInfiniteQuery<
    Page,
    Error,
    InfiniteData<Page, PageParam | null>,
    readonly unknown[],
    PageParam | null
  >({
    queryKey: key,
    enabled: target !== null,
    initialPageParam: null,
    queryFn: ({ pageParam }) =>
      pageParam === null ? firstPage(target as ListTarget, filters, order) : nextPage(pageParam),
    getNextPageParam: (last, pages) => {
      const all = pages[0]?.entries;
      const next = last.offset + PAGE_SIZE;
      return all && next < all.length ? { offset: next, entries: all } : undefined;
    },
    meta: PERSIST,
    staleTime: 20_000,
  });

  const collapsed = options.collapsed;
  const { rows, total, threaded, unseenCount } = useMemo(() => {
    const pages = query.data?.pages ?? [];
    const all = pages[0]?.entries ?? [];
    const messages = Object.assign({}, ...pages.map((page) => page.messages)) as Record<string, MessageSummary>;
    const isThreaded = Boolean(pages[0]?.threaded);
    const shown = isThreaded && collapsed ? (visibleEntries(all, collapsed) as Entry[]) : all;
    const loadedCount = Math.min(pages.length * PAGE_SIZE, all.length);
    const slice = shown === all ? all.slice(0, loadedCount) : shown.filter((entry) => all.indexOf(entry) < loadedCount);
    return {
      rows: slice.map<ListRow>((entry) => ({
        key: rowKey(entry.folderId, entry.uid),
        ref: entry.ref,
        folderId: entry.folderId,
        folderName: entry.folderName,
        entry,
        message: messages[rowKey(entry.folderId, entry.uid)],
      })),
      total: all.length,
      threaded: isThreaded,
      unseenCount: pages[0]?.unseenCount ?? null,
    };
  }, [query.data, collapsed]);

  const loadMore = useCallback(() => {
    if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
  }, [query]);

  const refresh = useCallback(async () => {
    // Start again from the first page: the saved page parameters carry a list that may be out of date.
    queryClient.setQueryData<InfiniteData<Page, PageParam | null>>(key, (data) =>
      data ? { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) } : data,
    );
    await query.refetch();
  }, [queryClient, key, query]);

  return {
    rows,
    total,
    unseenCount,
    threaded,
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error,
    isRefreshing: query.isRefetching && !query.isFetchingNextPage,
    hasMore: query.hasNextPage,
    loadMore,
    refresh,
  };
}

/** Mailbox id of a folder reference, for cache keys of single messages. */
export const folderIdOf = (ref: MailboxRef): string => mailboxId(ref.accountId, ref.path);
