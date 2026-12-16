import { Pressable, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, radius } from '@/theme/tokens';
import { Icon, type IconName } from './icon';

interface IconButtonProps {
  icon: IconName;
  /** Required: what a screen reader says. */
  label: string;
  onPress: () => void;
  color?: string;
  active?: boolean;
  disabled?: boolean;
  filled?: boolean;
  size?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/** A 44 point target around a 22 point icon. */
export function IconButton({
  icon,
  label,
  onPress,
  color,
  active = false,
  disabled = false,
  filled = false,
  size = 22,
  style,
  testID,
}: IconButtonProps) {
  const { palette } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, selected: active }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      testID={testID}
      style={({ pressed }) => [
        styles.base,
        { backgroundColor: pressed ? palette.hover : 'transparent', opacity: disabled ? 0.4 : 1 },
        style,
      ]}
    >
      <Icon name={icon} size={size} color={color ?? (active ? palette.accent : palette.text2)} filled={filled} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    width: MIN_TARGET,
    height: MIN_TARGET,
    borderRadius: radius.control,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
