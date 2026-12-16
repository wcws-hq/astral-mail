import { Pressable, StyleSheet, View } from 'react-native';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, space } from '@/theme/tokens';
import { Text } from '@/ui';
import type { EventRowModel } from './row-model';

interface EventRowProps {
  row: EventRowModel;
  onPress: (row: EventRowModel) => void;
}

/** One event in a list: a bar in its calendar's color, the time, the title and the place. */
export function EventRow({ row, onPress }: EventRowProps) {
  const { palette } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={row.label}
      onPress={() => {
        onPress(row);
      }}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? palette.hover : 'transparent' }]}
    >
      <View style={[styles.bar, { backgroundColor: row.color }]} />
      <View style={styles.text}>
        <Text variant="caption" color="text2">
          {row.time}
        </Text>
        <Text variant="bodyMedium" numberOfLines={2} style={row.cancelled ? styles.cancelled : undefined}>
          {row.title}
        </Text>
        {row.location !== '' ? (
          <Text variant="caption" color="muted" numberOfLines={1}>
            {row.location}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: MIN_TARGET + space[3],
    flexDirection: 'row',
    gap: space[3],
    paddingHorizontal: space[4],
    paddingVertical: space[2],
  },
  bar: { width: 4, borderRadius: 2, alignSelf: 'stretch' },
  text: { flex: 1, gap: 2, justifyContent: 'center' },
  cancelled: { textDecorationLine: 'line-through' },
});
