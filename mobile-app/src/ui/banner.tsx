import { StyleSheet, View } from 'react-native';
import { useTheme } from '@/theme/provider';
import { radius, space } from '@/theme/tokens';
import { Button } from './button';
import { Icon, type IconName } from './icon';
import { Text } from './text';

interface BannerProps {
  text: string;
  icon?: IconName;
  tone?: 'neutral' | 'warning' | 'error' | 'accent';
  actionLabel?: string;
  onAction?: () => void;
  testID?: string;
}

/** An inline notice: offline, tracker summary, a failed send. Flat, with a hairline outline. */
export function Banner({ text, icon = 'info', tone = 'neutral', actionLabel, onAction, testID }: BannerProps) {
  const { palette } = useTheme();
  const color = { neutral: palette.text2, warning: palette.orange, error: palette.danger, accent: palette.accent }[
    tone
  ];
  return (
    <View
      accessibilityRole="alert"
      style={[styles.banner, { backgroundColor: palette.surface2, borderColor: palette.border }]}
      testID={testID}
    >
      <Icon name={icon} size={18} color={color} />
      <Text variant="body" style={styles.text} color="text2">
        {text}
      </Text>
      {actionLabel && onAction ? <Button label={actionLabel} variant="ghost" onPress={onAction} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[3],
    paddingHorizontal: space[4],
    paddingVertical: space[2],
    minHeight: 44,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
  },
  text: { flex: 1 },
});
