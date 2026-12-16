import { useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { space } from '@/theme/tokens';
import { ListRow, SearchBar, Sheet, Text, type IconName } from '@/ui';
import { ICON_NODES } from '@/ui/icon-data';
import {
  FILTER_MIN_FOLDERS,
  ancestorsOf,
  displayName,
  folderTrail,
  iconFor,
  matchRange,
  moveTargets,
  type FolderNode,
} from '../folders';

interface FolderSheetProps {
  visible: boolean;
  onClose: () => void;
  roots: FolderNode[];
  /** The folder the messages are in, left out of the choices. Empty when they come from several folders. */
  excludeId: string;
  onChoose: (folder: FolderNode) => void;
}

const iconOf = (node: FolderNode): IconName => {
  const name = iconFor(node);
  return Object.hasOwn(ICON_NODES, name) ? (name as IconName) : 'folder';
};

/** "Move to": the folders a message can go to, as the tree with indentation, with a filter when there are many. */
export function FolderSheet({ visible, onClose, roots, excludeId, onChoose }: FolderSheetProps) {
  const [text, setText] = useState('');
  const targets = useMemo(() => moveTargets(roots, excludeId), [roots, excludeId]);
  const filtering = targets.length > FILTER_MIN_FOLDERS && text.trim() !== '';
  const shown = filtering ? targets.filter((node) => matchRange(folderTrail(node), text) !== null) : targets;
  return (
    <Sheet visible={visible} onClose={onClose} title="Move to" testID="folder-sheet">
      {targets.length > FILTER_MIN_FOLDERS ? (
        <View style={styles.filter}>
          <SearchBar value={text} onChangeText={setText} placeholder="Filter folders" />
        </View>
      ) : null}
      <ScrollView style={styles.list} keyboardShouldPersistTaps="handled">
        {shown.map((node) => (
          <ListRow
            key={node.id}
            icon={iconOf(node)}
            title={filtering ? folderTrail(node) : displayName(node)}
            style={filtering ? undefined : { paddingLeft: space[4] + ancestorsOf(node).length * space[4] }}
            onPress={() => {
              onChoose(node);
            }}
            testID={`move-${node.id}`}
          />
        ))}
        {shown.length === 0 ? (
          <Text color="text2" style={styles.none} accessibilityLiveRegion="polite">
            {targets.length === 0 ? 'There is no other folder to move to.' : `No folder matches "${text.trim()}".`}
          </Text>
        ) : null}
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  filter: { paddingHorizontal: space[4], paddingBottom: space[2] },
  list: { flexGrow: 0 },
  none: { paddingHorizontal: space[4], paddingVertical: space[3] },
});
