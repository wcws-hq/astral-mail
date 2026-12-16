import { ScrollView, StyleSheet, View } from 'react-native';
import { useTheme } from '@/theme/provider';
import { Icon, ListRow, Sheet } from '@/ui';

export interface ChoiceOption<T extends string> {
  value: T;
  label: string;
  /** A calendar color shown as a dot before the label. */
  color?: string;
}

interface ChoiceSheetProps<T extends string> {
  visible: boolean;
  title: string;
  options: readonly ChoiceOption<T>[];
  value: T | null;
  onPick: (value: T) => void;
  onClose: () => void;
  testID?: string;
}

/** A sheet with one row per choice and a check on the current one. */
export function ChoiceSheet<T extends string>({
  visible,
  title,
  options,
  value,
  onPick,
  onClose,
  testID,
}: ChoiceSheetProps<T>) {
  const { palette } = useTheme();
  return (
    <Sheet visible={visible} onClose={onClose} title={title} testID={testID}>
      <ScrollView style={styles.list}>
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <ListRow
              key={option.value}
              title={option.label}
              selected={selected}
              left={option.color ? <View style={[styles.dot, { backgroundColor: option.color }]} /> : undefined}
              right={selected ? <Icon name="check" size={18} color={palette.accent} /> : undefined}
              onPress={() => {
                onPick(option.value);
              }}
            />
          );
        })}
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  list: { flexGrow: 0, flexShrink: 1 },
  dot: { width: 20, height: 20, borderRadius: 10 },
});
