import type { ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/theme/provider';
import { HAIRLINE, space } from '@/theme/tokens';
import { IconButton } from './icon-button';
import { Text } from './text';

interface ScreenProps {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  /** Leave the bottom inset to the content (a list or a composer that handles it). */
  bottomInset?: boolean;
  testID?: string;
}

/** The page: graphite background, safe areas on the sides and the top. */
export function Screen({ children, style, bottomInset = true, testID }: ScreenProps) {
  const { palette } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View
      style={[
        styles.screen,
        {
          backgroundColor: palette.bg,
          paddingTop: insets.top,
          paddingBottom: bottomInset ? insets.bottom : 0,
          paddingLeft: insets.left,
          paddingRight: insets.right,
        },
        style,
      ]}
      testID={testID}
    >
      {children}
    </View>
  );
}

interface HeaderProps {
  title?: string;
  onBack?: () => void;
  backLabel?: string;
  left?: ReactNode;
  right?: ReactNode;
  children?: ReactNode;
}

/** A 56 point top bar with a hairline below. `children` replaces the title (a search field). */
export function Header({ title, onBack, backLabel = 'Back', left, right, children }: HeaderProps) {
  const { palette } = useTheme();
  return (
    <View style={[styles.header, { borderBottomColor: palette.border, backgroundColor: palette.bg }]}>
      {onBack ? <IconButton icon="chevron-left" label={backLabel} onPress={onBack} /> : left}
      {children ?? (
        <Text variant="heading" style={styles.title} numberOfLines={1} accessibilityRole="header">
          {title}
        </Text>
      )}
      {right}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  header: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[1],
    paddingHorizontal: space[2],
    borderBottomWidth: HAIRLINE,
  },
  title: { flex: 1, paddingHorizontal: space[2] },
});
