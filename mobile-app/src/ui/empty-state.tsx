import { StyleSheet, View } from 'react-native';
import { useTheme } from '@/theme/provider';
import { space } from '@/theme/tokens';
import { Button } from './button';
import { Icon, type IconName } from './icon';
import { Text } from './text';

interface EmptyStateProps {
  icon: IconName;
  title: string;
  text?: string;
  actionLabel?: string;
  onAction?: () => void;
  testID?: string;
}

/** Plain words about what is missing and what to do. Never a fake count or a sample. */
export function EmptyState({ icon, title, text, actionLabel, onAction, testID }: EmptyStateProps) {
  const { palette } = useTheme();
  return (
    <View style={styles.wrap} testID={testID}>
      <Icon name={icon} size={32} color={palette.muted} />
      <Text variant="heading" align="center" accessibilityRole="header">
        {title}
      </Text>
      {text ? (
        <Text color="text2" align="center">
          {text}
        </Text>
      ) : null}
      {actionLabel && onAction ? <Button label={actionLabel} variant="secondary" onPress={onAction} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: space[3],
    padding: space[8],
    maxWidth: 360,
    alignSelf: 'center',
  },
});
