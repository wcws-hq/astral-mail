import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { space } from '@/theme/tokens';
import { Divider, ListRow, SearchBar, Sheet, Text, type IconName } from '@/ui';
import {
  FILTER_MIN_FOLDERS,
  folderTrail,
  iconFor,
  matchRange,
  moveTargets,
  displayName,
  type FolderNode,
} from '../folders';

const ICONS: Record<string, IconName> = {
  inbox: 'inbox',
  send: 'send',
  trash: 'trash',
  upload: 'upload',
  users: 'users',
  'shield-alert': 'shield',
  'pen-line': 'edit',
  'file-text': 'list',
};

interface FolderPickerProps {
  visible: boolean;
  title: string;
  /** The folder tree of the message's account. */
  roots: FolderNode[];
  /** The folder the message is in: it is not offered. */
  excludeId?: string;
  onPick: (folder: FolderNode) => void;
  onClose: () => void;
}

/** A sheet that lists the folders a message can be moved or copied to. A filter box appears for long lists. */
export function FolderPicker({ visible, title, roots, excludeId = '', onPick, onClose }: FolderPickerProps) {
  const [filter, setFilter] = useState('');
  const targets = useMemo(() => moveTargets(roots, excludeId), [roots, excludeId]);
  const shown = useMemo(
    () => (filter.trim() === '' ? targets : targets.filter((node) => matchRange(folderTrail(node), filter) !== null)),
    [targets, filter],
  );
  return (
    <Sheet visible={visible} onClose={onClose} title={title} testID="folder-picker">
      {targets.length > FILTER_MIN_FOLDERS ? (
        <View style={styles.filter}>
          <SearchBar value={filter} onChangeText={setFilter} placeholder="Filter folders" />
        </View>
      ) : null}
      <ScrollView keyboardShouldPersistTaps="handled">
        {targets.length === 0 ? (
          <Text color="text2" style={styles.empty}>
            There is no other folder to choose.
          </Text>
        ) : null}
        {shown.length === 0 && targets.length > 0 ? (
          <Text color="text2" style={styles.empty}>
            No folder matches.
          </Text>
        ) : null}
        {shown.map((node, index) => (
          <View key={node.id}>
            {index > 0 ? <Divider style={{ marginLeft: space[12] + space[4] }} /> : null}
            <ListRow
              title={displayName(node)}
              {...(node.parent ? { subtitle: folderTrail(node) } : {})}
              icon={ICONS[iconFor(node)] ?? 'folder'}
              onPress={() => {
                setFilter('');
                onPick(node);
              }}
              accessibilityHint="Chooses this folder"
              testID={`folder-${node.id}`}
            />
          </View>
        ))}
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  filter: { paddingHorizontal: space[4], paddingBottom: space[2] },
  empty: { padding: space[4] },
});
