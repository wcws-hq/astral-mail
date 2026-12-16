/** The mail home: folder drawer, header, filter chips and the message list of one folder (or Starred). */
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, radius, space } from '@/theme/tokens';
import { chipTheme } from '../label-colors';
import { usePreferences } from '@/settings/preferences';
import { Chip, EmptyState, Header, Icon, IconButton, Screen, Text } from '@/ui';
import { useMessageList, type MessageList } from '../message-list';
import { useFolders, useLabels } from '../queries';
import { FilterChips } from './filter-chips';
import { FolderDrawer, type DrawerDestination } from './folder-drawer';
import { emptyCopy, filtersForChip, listChips, resolveList, usableChip, type ChipId } from './list-model';
import { MessageListPane } from './message-pane';
import { useThreadCollapse } from './use-thread-collapse';

function ComposeButton() {
  const { palette } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Compose"
      accessibilityHint="Starts a new message"
      onPress={() => {
        router.push('/compose?mode=new');
      }}
      style={({ pressed }) => [styles.fab, { backgroundColor: pressed ? palette.accentHover : palette.accent }]}
      testID="compose-button"
    >
      <Icon name="pen-line" size={20} color={palette.onAccent} />
      <Text variant="bodyMedium" color={palette.onAccent}>
        Compose
      </Text>
    </Pressable>
  );
}

export function MailScreen() {
  const { scheme } = useTheme();
  const params = useLocalSearchParams<{ folder?: string | string[] }>();
  const folders = useFolders();
  const labels = useLabels();
  const threadsPref = usePreferences((state) => state.threads);
  const resolved = useMemo(
    () => resolveList(params.folder, folders.trees, folders.byId),
    [params.folder, folders.trees, folders.byId],
  );

  const [chip, setChip] = useState<ChipId>('all');
  const [labelId, setLabelId] = useState<string | null>(null);
  const [drawer, setDrawer] = useState(false);
  const threads = useThreadCollapse();

  const activeChip = usableChip(chip, labels);
  const labelFilter = labelId === null ? undefined : labels.find((label) => label.id === labelId);
  const filters = useMemo(() => {
    const base = filtersForChip(activeChip, labels);
    return labelFilter ? { ...base, labels: [...base.labels, labelFilter.id] } : base;
  }, [activeChip, labels, labelFilter]);

  const loaded = useMessageList(resolved.target, filters, {
    ...(threadsPref ? { collapsed: threads.collapsed } : {}),
  });
  const { isLoading: foldersLoading, isError: foldersError, refetch } = folders;
  // Until the folder tree is known there is no list to ask for: show that, not an empty folder.
  const list = useMemo<MessageList>(
    () =>
      resolved.target
        ? loaded
        : {
            ...loaded,
            isLoading: foldersLoading,
            isError: foldersError && !foldersLoading,
            refresh: async () => {
              await refetch();
            },
          },
    [resolved.target, loaded, foldersLoading, foldersError, refetch],
  );

  const select = useCallback((id: string) => {
    setDrawer(false);
    setChip('all');
    setLabelId(null);
    router.setParams({ folder: id });
  }, []);
  const navigate = useCallback((destination: DrawerDestination) => {
    setDrawer(false);
    router.push(destination);
  }, []);
  const openDrawer = useCallback(() => {
    setDrawer(true);
  }, []);
  const closeDrawer = useCallback(() => {
    setDrawer(false);
  }, []);
  const chooseLabel = useCallback((id: string) => {
    setDrawer(false);
    setLabelId(id);
  }, []);

  const scope = `${resolved.id}|${activeChip}|${labelId ?? ''}`;
  const copy = emptyCopy({
    chip: activeChip,
    folderType: resolved.type,
    starred: resolved.id === 'starred',
    labelled: labelFilter !== undefined,
  });
  const missing = resolved.target === null && !foldersLoading && !foldersError;
  const colors = labelFilter ? chipTheme(labelFilter.color, scheme) : null;

  return (
    <Screen testID="mail-screen">
      <MessageListPane
        list={list}
        scope={scope}
        threads={threads}
        header={
          <Header
            left={<IconButton icon="menu" label="Open folders" onPress={openDrawer} testID="open-drawer" />}
            right={
              <IconButton
                icon="search"
                label="Search mail"
                onPress={() => {
                  router.push(`/search?folder=${encodeURIComponent(resolved.id)}`);
                }}
                testID="open-search"
              />
            }
          >
            <View style={styles.title}>
              <Text variant="heading" numberOfLines={1} accessibilityRole="header">
                {resolved.title || 'Mail'}
              </Text>
              {list.unseenCount !== null && list.unseenCount > 0 ? (
                <Text variant="caption" color="muted">{`${list.unseenCount} unread`}</Text>
              ) : null}
            </View>
          </Header>
        }
        below={
          <View style={styles.chips}>
            <FilterChips
              chips={listChips(labels)}
              value={activeChip}
              onChange={setChip}
              label="Filter messages"
              trailing={
                labelFilter && colors ? (
                  <Chip
                    label={`Label: ${labelFilter.name}`}
                    icon="x"
                    selected
                    dot={colors.dot}
                    onPress={() => {
                      setLabelId(null);
                    }}
                    testID="label-filter"
                  />
                ) : null
              }
            />
          </View>
        }
        empty={
          missing ? (
            <EmptyState
              icon="folder"
              title="This folder is not available"
              text="It may have been renamed or deleted."
              actionLabel="Open inbox"
              onAction={() => {
                select('');
              }}
              testID="folder-missing"
            />
          ) : (
            <EmptyState icon={copy.icon} title={copy.title} text={copy.text} testID="list-empty" />
          )
        }
        floating={<ComposeButton />}
      />
      <FolderDrawer
        visible={drawer}
        onOpen={openDrawer}
        onClose={closeDrawer}
        current={resolved.id}
        onSelectFolder={select}
        onSelectLabel={chooseLabel}
        onNavigate={navigate}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { flex: 1, paddingHorizontal: space[2] },
  chips: { paddingVertical: space[1] },
  fab: {
    position: 'absolute',
    right: space[4],
    bottom: space[4],
    minHeight: MIN_TARGET + space[2],
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[2],
    paddingHorizontal: space[5],
    borderRadius: radius.card,
  },
});
