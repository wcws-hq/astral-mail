import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, radius, space } from '@/theme/tokens';
import { Icon, type IconName } from './icon';
import { Text } from './text';

export type ButtonVariant = 'primary' | 'accent' | 'secondary' | 'ghost' | 'danger' | 'soft';

interface ButtonProps {
  label: string;
  onPress: () => void;
  variant?: ButtonVariant;
  icon?: IconName;
  loading?: boolean;
  disabled?: boolean;
  fullWidth?: boolean;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  children?: ReactNode;
}

export function Button({
  label,
  onPress,
  variant = 'primary',
  icon,
  loading = false,
  disabled = false,
  fullWidth = false,
  accessibilityHint,
  style,
  testID,
}: ButtonProps) {
  const { palette } = useTheme();
  const inactive = disabled || loading;
  // A filled button that cannot be used goes quiet and flat instead of turning a muddy grey.
  const quiet = disabled && !loading && (variant === 'primary' || variant === 'accent');
  const quietLook = { bg: palette.surface3, fg: palette.muted, border: 'transparent' };
  const look = {
    accent: quiet ? quietLook : { bg: palette.accent, fg: palette.onAccent, border: 'transparent' },
    primary: quiet ? quietLook : { bg: palette.primary, fg: palette.onPrimary, border: 'transparent' },
    secondary: { bg: 'transparent', fg: palette.text, border: palette.border },
    ghost: { bg: 'transparent', fg: palette.text, border: 'transparent' },
    soft: { bg: palette.accentSoft, fg: palette.accent, border: palette.accentBorder },
    danger: { bg: 'transparent', fg: palette.danger, border: palette.border },
  }[variant];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: inactive, busy: loading }}
      disabled={inactive}
      onPress={onPress}
      testID={testID}
      style={({ pressed }) => [
        styles.base,
        {
          backgroundColor: look.bg,
          borderColor: look.border,
          opacity: inactive && !quiet ? 0.5 : pressed ? 0.85 : 1,
          transform: [{ scale: pressed && !inactive ? 0.98 : 1 }],
        },
        fullWidth && styles.full,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={look.fg} />
      ) : (
        <View style={styles.content}>
          {icon ? <Icon name={icon} size={18} color={look.fg} /> : null}
          <Text variant="bodyMedium" color={look.fg}>
            {label}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    minHeight: MIN_TARGET,
    paddingHorizontal: space[4],
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  full: { alignSelf: 'stretch' },
  content: { flexDirection: 'row', alignItems: 'center', gap: space[2] },
});
