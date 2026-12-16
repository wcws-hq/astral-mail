/**
 * The message list with everything that acts on it: rows with swipe actions, long press selection, the selection
 * header and the bulk action bar, and the sheets (move to folder, label, snooze). The mail screen and the search screen
 * both put their own header and filters around it.
 */
import { FlashList, type FlashListRef } from '@shopify/flash-list';
import { router } from 'expo-router';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { AccessibilityInfo, BackHandler, LayoutAnimation, Platform, StyleSheet, View } from 'react-native';
import { describeError } from '@/core/errors';
import { OfflineBanner } from '@/components/offline-banner';
import { usePreferences } from '@/settings/preferences';
import { useTheme } from '@/theme/provider';
import { space } from '@/theme/tokens';
import { EmptyState, MessageListSkeleton, toast, toastError } from '@/ui';
import { useMessageActions, type MessageItem } from '../actions';
import { displayName, findArchive, junkFolder, type FolderNode } from '../folders';
import type { ListRow, MessageList } from '../message-list';
import { useFolders, useLabels } from '../queries';
import { isSnoozable } from '../snooze-model';
import { FolderSheet } from './folder-sheet';
import { LabelSheet } from './label-sheet';
import { useApplyLabel } from './label-actions';
import { MessageRow } from './message-row';
import { registerRowAnimator, useHiddenRows } from './removal';
import { useRemoval } from './use-removal';
import { SelectionActions, SelectionHeader } from './selection-bar';
import {
  actionFor,
  allKeys,
  bulkState,
  pruneSelection,
  selectionAnnouncement,
  swipeSpec,
  toggleKey,
  type RowActionName,
  type SwipeContext,
  type SwipeDirection,
} from './selection-model';
import { SnoozeSheet } from './snooze-sheet';
import { snoozableRows } from './snooze';
import type { ThreadCollapse } from './use-thread-collapse';

interface MessageListPaneProps {
  list: MessageList;
  /** Names the list (folder and filters), so conversations start collapsed again when it changes. */
  scope: string;
  threads: ThreadCollapse;
  /** The header shown while nothing is selected. */
  header: ReactNode;
  /** Filters under the header, hidden while messages are selected. */
  below?: ReactNode;
  /** Shown when the list has no messages. */
  empty: ReactElement;
  /** A button that floats over the list, hidden while messages are selected. */
  floating?: ReactNode;
}

const itemOf = (row: ListRow): MessageItem => ({ ref: row.ref, uid: row.entry.uid });
const plural = (count: number): string => `${count} ${count === 1 ? 'message' : 'messages'}`;

/** Rows below a removed one glide up, and a row that comes back (Undo) fades in. */
const GLIDE = LayoutAnimation.create(240, 'easeInEaseOut', 'opacity');

export function MessageListPane({ list, scope, threads, header, below, empty, floating }: MessageListPaneProps) {
  const { roots, byId } = useFolders();
  const labels = useLabels();
  const swipeLeftPref = usePreferences((state) => state.swipeLeft);
  const swipeRightPref = usePreferences((state) => state.swipeRight);
  const threadsPref = usePreferences((state) => state.threads);
  const actions = useMessageActions();
  const remove = useRemoval();
  const applyLabel = useApplyLabel();
  const { reduceMotion } = useTheme();
  const hidden = useHiddenRows((state) => state.hidden);
  const leaving = useHiddenRows((state) => state.leaving);
  const listRef = useRef<FlashListRef<ListRow>>(null);

  const [picked, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [movePicking, setMovePicking] = useState(false);
  const [labelPicking, setLabelPicking] = useState(false);
  const [snoozing, setSnoozing] = useState<ListRow[]>([]);
  const archive = findArchive(roots);

  const { loadMore } = list;
  // Messages that were swiped away or deleted are on their way out: the change is sent when Undo runs out.
  const rows = useMemo(
    () => (hidden.size === 0 ? list.rows : list.rows.filter((row) => !hidden.has(row.key))),
    [list.rows, hidden],
  );
  // A message that was archived, moved or deleted leaves the selection with it.
  const selected = useMemo(() => pruneSelection(picked, rows), [picked, rows]);
  const selecting = selected.size > 0;
  const grouped = list.threaded && threadsPref;
  const { seed } = threads;
  useEffect(() => {
    if (grouped) seed(rows, scope);
  }, [grouped, rows, scope, seed]);

  useEffect(() => {
    if (Platform.OS === 'ios' && selecting) {
      AccessibilityInfo.announceForAccessibility(selectionAnnouncement(selected.size, rows.length));
    }
  }, [selected.size, selecting, rows.length]);

  useEffect(() => {
    if (!selecting) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setSelected(new Set());
      return true;
    });
    return () => {
      subscription.remove();
    };
  }, [selecting]);

  // Called just before rows leave or come back, so the list animates that change instead of jumping.
  useEffect(
    () =>
      registerRowAnimator(() => {
        if (reduceMotion) return;
        listRef.current?.prepareForLayoutAnimationRender();
        LayoutAnimation.configureNext(GLIDE);
      }),
    [reduceMotion],
  );

  const selectedRows = useMemo(() => rows.filter((row) => selected.has(row.key)), [rows, selected]);
  const folderOf = (row: ListRow): FolderNode | undefined => byId.get(row.folderId);
  const archiveId = archive?.id;
  const contextOf = (row: ListRow): SwipeContext => {
    const folder = folderOf(row);
    return {
      read: row.message?.read ?? false,
      inTrash: folder?.type === 'trash',
      inArchive: archiveId !== undefined && archiveId === row.folderId,
      snoozable: folder !== undefined && isSnoozable(folder),
    };
  };

  const clear = (): void => {
    setSelected(new Set());
  };

  const open = (row: ListRow): void => {
    const folder = encodeURIComponent(row.folderId);
    if (folderOf(row)?.type === 'draft') router.push(`/compose?mode=draft&folder=${folder}&uid=${row.entry.uid}`);
    else router.push(`/message?folder=${folder}&uid=${row.entry.uid}`);
  };

  const doArchive = (target: readonly ListRow[]): void => {
    if (!archive) {
      toastError('There is no Archive folder. Create one in the folder list first.');
      return;
    }
    const items = target.map(itemOf);
    remove(items, target.length === 1 ? 'Archived' : `Archived ${plural(target.length)}`, () =>
      actions.archive(items, roots),
    );
  };
  const doTrash = (target: readonly ListRow[]): void => {
    const items = target.map(itemOf);
    const inTrash = target.filter((row) => folderOf(row)?.type === 'trash').map(itemOf);
    const rest = target.filter((row) => folderOf(row)?.type !== 'trash').map(itemOf);
    remove(items, rest.length === 0 ? 'Deleted' : 'Moved to trash', async () => {
      const done = await Promise.all([
        inTrash.length > 0 ? actions.trash(inTrash, { permanent: true }) : true,
        rest.length > 0 ? actions.trash(rest) : true,
      ]);
      return done.every(Boolean);
    });
  };
  const doRead = async (target: readonly ListRow[], read: boolean): Promise<void> => {
    toast(read ? 'Marked as read' : 'Marked as unread');
    await actions.setRead(target.map(itemOf), read);
  };
  const doStar = async (target: readonly ListRow[], starred: boolean): Promise<void> => {
    await actions.setStarred(target.map(itemOf), starred);
  };
  const doSpam = (target: readonly ListRow[], report: boolean): void => {
    if (report && !junkFolder(roots)) {
      toastError('There is no Spam folder on this mailbox.');
      return;
    }
    const items = target.map(itemOf);
    remove(items, report ? 'Reported as spam' : 'Marked as not spam', () => actions.junk(items, report, roots));
  };

  const swipe = (row: ListRow, direction: SwipeDirection): void => {
    const spec = swipeSpec(
      actionFor(direction, { swipeLeft: swipeLeftPref, swipeRight: swipeRightPref }),
      contextOf(row),
    );
    if (!spec) return;
    if (spec.action === 'archive') doArchive([row]);
    else if (spec.action === 'trash') doTrash([row]);
    else if (spec.action === 'read') void doRead([row], !(row.message?.read ?? false));
    else setSnoozing([row]);
  };

  const rowAction = (row: ListRow, name: RowActionName): void => {
    if (name === 'select') setSelected(new Set([row.key]));
    else if (name === 'archive') doArchive([row]);
    else if (name === 'trash') doTrash([row]);
    else if (name === 'read') void doRead([row], !(row.message?.read ?? false));
    else if (name === 'star') void doStar([row], !(row.message?.flagged ?? false));
    else setSnoozing([row]);
  };

  // One set of functions serves every row. They read the latest state when called, so a row is not redrawn (and the
  // memoized rows stay still) just because the list screen was.
  const current = {
    onOpen: (row: ListRow): void => {
      if (selecting) setSelected(toggleKey(selected, row.key));
      else open(row);
    },
    onLongPress: (row: ListRow): void => {
      if (!selecting) setSelected(new Set([row.key]));
    },
    onToggleStar: (row: ListRow): void => {
      void doStar([row], !(row.message?.flagged ?? false));
    },
    onToggleThread: (row: ListRow): void => {
      threads.toggle(row.entry.uid);
    },
    onSwipe: swipe,
    onAction: rowAction,
  };
  const latest = useRef(current);
  useLayoutEffect(() => {
    latest.current = current;
  });
  const stable = useMemo(
    () => ({
      onOpen: (row: ListRow) => {
        latest.current.onOpen(row);
      },
      onLongPress: (row: ListRow) => {
        latest.current.onLongPress(row);
      },
      onToggleStar: (row: ListRow) => {
        latest.current.onToggleStar(row);
      },
      onToggleThread: (row: ListRow) => {
        latest.current.onToggleThread(row);
      },
      onSwipe: (row: ListRow, direction: SwipeDirection) => {
        latest.current.onSwipe(row, direction);
      },
      onAction: (row: ListRow, name: RowActionName) => {
        latest.current.onAction(row, name);
      },
    }),
    [],
  );

  const bulk = bulkState(selectedRows);
  const firstFolder = selectedRows[0] ? folderOf(selectedRows[0]) : undefined;
  const sameFolder = selectedRows.length > 0 && selectedRows.every((row) => row.folderId === selectedRows[0]?.folderId);
  const inTrash = selectedRows.length > 0 && selectedRows.every((row) => folderOf(row)?.type === 'trash');
  const inJunk = selectedRows.length > 0 && selectedRows.every((row) => folderOf(row)?.type === 'junk');
  const inArchive = selectedRows.length > 0 && selectedRows.every((row) => contextOf(row).inArchive);
  const snoozable = snoozableRows(selectedRows, byId);

  const emptyState = list.isLoading ? (
    <MessageListSkeleton />
  ) : list.isError ? (
    <EmptyState
      icon="alert-triangle"
      title="Could not load messages"
      text={describeError(list.error)}
      actionLabel="Try again"
      onAction={() => {
        void list.refresh();
      }}
      testID="list-error"
    />
  ) : (
    empty
  );

  return (
    <View style={styles.fill}>
      {selecting ? (
        <SelectionHeader
          count={selected.size}
          total={rows.length}
          onClose={clear}
          onToggleAll={() => {
            setSelected(selected.size >= rows.length ? new Set() : allKeys(rows));
          }}
        />
      ) : (
        header
      )}
      <View style={styles.banner}>
        <OfflineBanner />
      </View>
      {selecting ? null : below}
      <View style={styles.fill}>
        <FlashList
          ref={listRef}
          data={rows}
          keyExtractor={(row) => row.key}
          extraData={[
            selected,
            threads.collapsed,
            swipeLeftPref,
            swipeRightPref,
            threadsPref,
            labels,
            archiveId,
            leaving,
          ]}
          renderItem={({ item: row }) => {
            const folder = folderOf(row);
            const context = contextOf(row);
            return (
              <MessageRow
                row={row}
                showRecipient={folder?.type === 'sent' || folder?.type === 'draft'}
                labels={labels}
                threads={grouped}
                collapsed={threads.collapsed.has(String(row.entry.uid))}
                selecting={selecting}
                selected={selected.has(row.key)}
                swipeLeft={swipeLeftPref}
                swipeRight={swipeRightPref}
                inTrash={context.inTrash}
                inArchive={context.inArchive}
                hasArchive={archive !== undefined}
                snoozable={context.snoozable}
                leaveAfter={leaving.get(row.key) ?? null}
                {...stable}
              />
            );
          }}
          onEndReached={loadMore}
          onEndReachedThreshold={0.6}
          refreshing={list.isRefreshing}
          onRefresh={() => {
            void list.refresh();
          }}
          ListEmptyComponent={emptyState}
          contentContainerStyle={styles.content}
          testID="message-list"
        />
        {selecting ? null : floating}
      </View>
      {selecting ? (
        <SelectionActions
          state={bulk}
          inTrash={inTrash}
          canArchive={!inArchive}
          spam={inJunk ? 'not-spam' : 'report'}
          canSnooze={snoozable.length > 0}
          // Archive, delete, spam and move leave the selection to empty itself as each row goes, so the rows leave one
          // after the other and the selection bar closes when the last one is gone.
          onArchive={() => {
            doArchive(selectedRows);
          }}
          onTrash={() => {
            doTrash(selectedRows);
          }}
          onRead={() => {
            void doRead(selectedRows, !bulk.allRead);
            clear();
          }}
          onStar={() => {
            void doStar(selectedRows, !bulk.allStarred);
            clear();
          }}
          onMove={() => {
            setMovePicking(true);
          }}
          onLabel={() => {
            setLabelPicking(true);
          }}
          onSpam={() => {
            doSpam(selectedRows, !inJunk);
          }}
          onSnooze={() => {
            setSnoozing(snoozable);
          }}
        />
      ) : null}
      <FolderSheet
        visible={movePicking}
        onClose={() => {
          setMovePicking(false);
        }}
        roots={roots}
        excludeId={sameFolder ? (firstFolder?.id ?? '') : ''}
        onChoose={(folder) => {
          setMovePicking(false);
          const items = selectedRows.map(itemOf);
          remove(items, `Moved to ${displayName(folder)}`, () => actions.moveTo(items, folder));
        }}
      />
      <LabelSheet
        visible={labelPicking}
        onClose={() => {
          setLabelPicking(false);
        }}
        labels={labels}
        rows={selectedRows}
        onToggle={(label, operation) => {
          void applyLabel(selectedRows, label.id, operation);
        }}
      />
      <SnoozeSheet
        visible={snoozing.length > 0}
        onClose={() => {
          setSnoozing([]);
        }}
        rows={snoozing}
        roots={roots}
        onDone={clear}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  banner: { paddingHorizontal: space[3] },
  content: { paddingBottom: space[12] * 2 },
});
