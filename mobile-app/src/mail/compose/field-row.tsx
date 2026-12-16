import type { ReactNode } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { useTheme } from '@/theme/provider';
import { HAIRLINE, MAX_FONT_SCALE, space } from '@/theme/tokens';
import { Text } from '@/ui';

interface FieldRowProps {
  label: string;
  children: ReactNode;
  /** Controls at the end of the row (the Cc and Bcc buttons). */
  trailing?: ReactNode;
}

/** A composer field: a short label, the control, a hairline below. */
export function FieldRow({ label, children, trailing }: FieldRowProps) {
  const { palette } = useTheme();
  // The label column grows with the text size so a word such as Subject never breaks in two.
  const { fontScale } = useWindowDimensions();
  const labelWidth = Math.ceil(56 * Math.min(Math.max(fontScale, 1), MAX_FONT_SCALE));
  return (
    <View style={[styles.row, { borderBottomColor: palette.border }]}>
      <Text variant="label" color="text2" numberOfLines={1} style={[styles.label, { width: labelWidth }]}>
        {label}
      </Text>
      <View style={styles.body}>{children}</View>
      {trailing}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    minHeight: 48,
    paddingHorizontal: space[4],
    borderBottomWidth: HAIRLINE,
  },
  label: { width: 56, paddingTop: 15 },
  body: { flex: 1, minWidth: 0 },
});
