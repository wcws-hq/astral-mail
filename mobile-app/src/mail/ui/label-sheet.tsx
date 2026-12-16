import { ScrollView, StyleSheet, View } from 'react-native';
import { chipTheme } from '@/mail/label-colors';
import { useTheme } from '@/theme/provider';
import { space } from '@/theme/tokens';
import { Icon, ListRow, Sheet, Text } from '@/ui';
import type { ListRow as Row } from '../message-list';
import type { Label } from '../messages';
import { labelOperation, labelState, type LabelState } from './selection-model';

interface LabelSheetProps {
  visible: boolean;
  onClose: () => void;
  labels: readonly Label[];
  /** The selected messages. */
  rows: readonly Row[];
  onToggle: (label: Label, operation: 'add' | 'remove') => void;
}

const STATE_TEXT: Record<LabelState, string | undefined> = {
  all: 'On all selected messages',
  some: 'On some selected messages',
  none: undefined,
};

/** "Label as": each label shows whether it is on all, some or none of the selected messages; choosing one flips it. */
export function LabelSheet({ visible, onClose, labels, rows, onToggle }: LabelSheetProps) {
  const { palette, scheme } = useTheme();
  const messages = rows.map((row) => row.message);
  return (
    <Sheet visible={visible} onClose={onClose} title="Label as" testID="label-sheet">
      <ScrollView style={styles.list}>
        {labels.map((label) => {
          const state = labelState(label.id, messages);
          const colors = chipTheme(label.color, scheme);
          return (
            <ListRow
              key={label.id}
              title={label.name}
              {...(STATE_TEXT[state] ? { subtitle: STATE_TEXT[state] } : {})}
              left={<View style={[styles.dot, { backgroundColor: colors.dot }]} />}
              right={state === 'all' ? <Icon name="check" size={20} color={palette.accent} /> : undefined}
              selected={state === 'all'}
              onPress={() => {
                onToggle(label, labelOperation(state));
              }}
              testID={`label-${label.id}`}
            />
          );
        })}
        {labels.length === 0 ? (
          <Text color="text2" style={styles.none}>
            You have no labels yet. Create them in Settings.
          </Text>
        ) : null}
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  list: { flexGrow: 0 },
  dot: { width: 12, height: 12, borderRadius: 6 },
  none: { paddingHorizontal: space[4], paddingVertical: space[3] },
});
