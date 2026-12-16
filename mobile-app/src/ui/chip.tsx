import { Pressable, StyleSheet, View } from 'react-native';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, radius, space } from '@/theme/tokens';
import { Icon, type IconName } from './icon';
import { Text } from './text';

interface ChipProps {
  label: string;
  selected?: boolean;
  onPress?: () => void;
  icon?: IconName;
  /** A small dot in a label color. */
  dot?: string;
  /** A passive chip (a label on a message) is not a button. */
  compact?: boolean;
  textColor?: string;
  backgroundColor?: string;
  testID?: string;
}

export function Chip({
  label,
  selected = false,
  onPress,
  icon,
  dot,
  compact = false,
  textColor,
  backgroundColor,
  testID,
}: ChipProps) {
  const { palette } = useTheme();
  const fg = textColor ?? (selected ? palette.accent : palette.text2);
  const bg = backgroundColor ?? (selected ? palette.accentSoft : 'transparent');
  const border = selected ? palette.accentBorder : palette.border;
  const body = (
    <View
      style={[
        styles.chip,
        compact && styles.compact,
        { backgroundColor: bg, borderColor: backgroundColor ? 'transparent' : border },
      ]}
    >
      {dot ? <View style={[styles.dot, { backgroundColor: dot }]} /> : null}
      {icon ? <Icon name={icon} size={14} color={fg} /> : null}
      <Text variant="label" color={fg} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
  if (!onPress) return body;
  // The visible chip is 32 points tall; the press target around it is 44.
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={onPress}
      hitSlop={6}
      style={styles.target}
      testID={testID}
    >
      {body}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  target: { minHeight: MIN_TARGET, justifyContent: 'center' },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[1] + 2,
    minHeight: 32,
    paddingHorizontal: space[3],
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  compact: { minHeight: 22, paddingHorizontal: space[2] },
  dot: { width: 8, height: 8, borderRadius: 4 },
});
