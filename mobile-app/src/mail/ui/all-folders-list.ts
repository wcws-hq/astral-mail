/**
 * The message list of a search over every folder of the main mailbox. message-list.ts reads one folder, or the flagged
 * mail of many; this is the same idea for any mail that matches the text. It builds the same pages under the same cache
 * keys, so the message actions (archive, star, delete) update these rows as well.
 */
import { useInfiniteQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import { loadHeaders, viewFolder, type MailboxRef } from '../api';
import type { FolderNode } from '../folders';
import { mailKeys } from '../keys';
import {
  PAGE_SIZE,
  rowKey,
  scopeKey,
  type ListFilters,
  type ListRow,
  type MessageList,
  type Page,
  type PageParam,
} from '../message-list';
import { intersectViews, parseHeaderRows, parseUidList, type MessageSummary } from '../messages';
import { filterRequests, searchFilters, viewBody, type SortOrder } from '../query';

const CONCURRENT_FOLDERS = 3;
const ORDER: SortOrder = { sort: 'date', asc: false };
type Entry = NonNullable<Page['entries']>[number];
type PagedData = InfiniteData<Page, PageParam | null>;

const refOf = (folder: FolderNode): MailboxRef => ({ accountId: folder.accountId, path: folder.path });

async function searchFolder(folder: FolderNode, filters: ListFilters) {
  const search = searchFilters(filters.scope, filters.text);
  const answers = await Promise.all(
    filterRequests(search, []).map((request) => viewFolder(refOf(folder), viewBody(ORDER, { dry: true, ...request }))),
  );
  const merged = answers
    .map((answer) => answer ?? { uids: [], headers: [] })
    .reduce((first, second) => intersectViews(first, second));
  return {
    entries: parseUidList(merged.uids, false),
    headers: parseHeaderRows(merged.headers),
  };
}

async function fetchMissing(entries: Entry[], known: Record<string, MessageSummary>) {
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

async function firstPage(folders: FolderNode[], filters: ListFilters): Promise<Page> {
  const found = new Map<string, Entry[]>();
  const messages: Record<string, MessageSummary> = {};
  const queue = [...folders];
  const work = async (): Promise<void> => {
    for (let folder = queue.shift(); folder; folder = queue.shift()) {
      const { entries, headers } = await searchFolder(folder, filters);
      found.set(
        folder.id,
        entries.map((entry) => ({ ...entry, folderId: folder.id, folderName: folder.name, ref: refOf(folder) })),
      );
      for (const message of headers) messages[rowKey(folder.id, message.uid)] = message;
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENT_FOLDERS, folders.length) }, work));
  const entries = folders.flatMap((folder) => found.get(folder.id) ?? []);
  return {
    entries,
    messages: await fetchMissing(entries.slice(0, PAGE_SIZE), messages),
    threaded: false,
    unseenCount: null,
    offset: 0,
  };
}

async function nextPage(param: PageParam): Promise<Page> {
  return {
    entries: null,
    messages: await fetchMissing(param.entries.slice(param.offset, param.offset + PAGE_SIZE), {}),
    threaded: false,
    unseenCount: null,
    offset: param.offset,
  };
}

/** Searches `folders` for the text of `filters`; nothing is asked while `folders` is null. */
export function useAllFoldersList(folders: FolderNode[] | null, filters: ListFilters): MessageList {
  const queryClient = useQueryClient();
  const key = mailKeys.list('all', scopeKey(filters, ORDER));
  const query = useInfiniteQuery<Page, Error, PagedData, readonly unknown[], PageParam | null>({
    queryKey: key,
    enabled: folders !== null,
    initialPageParam: null,
    queryFn: ({ pageParam }) => (pageParam === null ? firstPage(folders ?? [], filters) : nextPage(pageParam)),
    getNextPageParam: (last, pages) => {
      const all = pages[0]?.entries;
      const next = last.offset + PAGE_SIZE;
      return all && next < all.length ? { offset: next, entries: all } : undefined;
    },
    staleTime: 20_000,
  });

  const { rows, total } = useMemo(() => {
    const pages = query.data?.pages ?? [];
    const all = pages[0]?.entries ?? [];
    const messages = Object.assign({}, ...pages.map((page) => page.messages)) as Record<string, MessageSummary>;
    return {
      rows: all.slice(0, pages.length * PAGE_SIZE).map<ListRow>((entry) => ({
        key: rowKey(entry.folderId, entry.uid),
        ref: entry.ref,
        folderId: entry.folderId,
        folderName: entry.folderName,
        entry,
        message: messages[rowKey(entry.folderId, entry.uid)],
      })),
      total: all.length,
    };
  }, [query.data]);

  const loadMore = useCallback(() => {
    if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
  }, [query]);

  const refresh = useCallback(async () => {
    queryClient.setQueryData<PagedData>(key, (data) =>
      data ? { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) } : data,
    );
    await query.refetch();
  }, [queryClient, key, query]);

  return {
    rows,
    total,
    unseenCount: null,
    threaded: false,
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error,
    isRefreshing: query.isRefetching && !query.isFetchingNextPage,
    hasMore: query.hasNextPage,
    loadMore,
    refresh,
  };
}
