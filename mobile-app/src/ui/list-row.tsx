import type { ReactNode } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, space } from '@/theme/tokens';
import { Icon, type IconName } from './icon';
import { Text } from './text';

interface ListRowProps {
  title: string;
  subtitle?: string;
  /** A leading icon, or any node (an avatar, a dot). */
  icon?: IconName;
  left?: ReactNode;
  right?: ReactNode;
  /** Shows a chevron at the end, for rows that open another screen. */
  chevron?: boolean;
  onPress?: () => void;
  onLongPress?: () => void;
  selected?: boolean;
  destructive?: boolean;
  disabled?: boolean;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/** A settings or menu row: at least 44 points tall, a hairline between rows comes from the list around it. */
export function ListRow({
  title,
  subtitle,
  icon,
  left,
  right,
  chevron = false,
  onPress,
  onLongPress,
  selected = false,
  destructive = false,
  disabled = false,
  accessibilityHint,
  style,
  testID,
}: ListRowProps) {
  const { palette } = useTheme();
  const color = destructive ? palette.danger : palette.text;
  const content = (
    <>
      {left ?? (icon ? <Icon name={icon} size={20} color={destructive ? palette.danger : palette.text2} /> : null)}
      <View style={styles.text}>
        <Text variant="body" color={color} numberOfLines={2}>
          {title}
        </Text>
        {subtitle ? (
          <Text variant="caption" color="muted" numberOfLines={3}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {right}
      {chevron ? <Icon name="chevron-right" size={18} color={palette.muted} /> : null}
    </>
  );
  if (!onPress && !onLongPress) return <View style={[styles.row, style]}>{content}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={subtitle ? `${title}. ${subtitle}` : title}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      onLongPress={onLongPress}
      testID={testID}
      style={({ pressed }) => [
        styles.row,
        {
          backgroundColor: selected ? palette.accentSoft : pressed ? palette.hover : 'transparent',
          opacity: disabled ? 0.5 : 1,
        },
        style,
      ]}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: MIN_TARGET + space[2],
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[3],
    paddingHorizontal: space[4],
    paddingVertical: space[2],
  },
  text: { flex: 1, gap: 2 },
});
