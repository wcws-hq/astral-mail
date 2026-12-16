import type { ReactNode } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { space } from '@/theme/tokens';
import { Chip } from '@/ui';

interface FilterChipsProps<T extends string> {
  chips: readonly { id: T; label: string }[];
  value: T;
  onChange: (id: T) => void;
  label: string;
  /** More controls after the choices (a label filter that can be cleared). */
  trailing?: ReactNode;
}

/** A row of choices that scrolls sideways: the list filters (All, Unread, ...) and the search scopes. */
export function FilterChips<T extends string>({ chips, value, onChange, label, trailing }: FilterChipsProps<T>) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityRole="toolbar"
      accessibilityLabel={label}
      contentContainerStyle={styles.row}
      style={styles.scroll}
      keyboardShouldPersistTaps="handled"
    >
      {chips.map((chip) => (
        <Chip
          key={chip.id}
          label={chip.label}
          selected={chip.id === value}
          onPress={() => {
            onChange(chip.id);
          }}
          testID={`chip-${chip.id}`}
        />
      ))}
      {trailing}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0 },
  row: { flexDirection: 'row', alignItems: 'center', gap: space[2], paddingHorizontal: space[4] },
});
