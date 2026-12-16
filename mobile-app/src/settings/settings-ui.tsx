import { router } from 'expo-router';
import { Children, type ReactNode } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { Divider, Header, Screen, Text } from '@/ui';
import { useTheme } from '@/theme/provider';
import { radius, space } from '@/theme/tokens';

/** Back to where Settings was opened from; to the mail screen when it was opened directly. */
export function goBack(): void {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

interface SettingsPageProps {
  title: string;
  children: ReactNode;
  testID?: string;
}

/** A settings page: the header with a back button and a scrolling column of groups. */
export function SettingsPage({ title, children, testID }: SettingsPageProps) {
  return (
    <Screen testID={testID}>
      <Header title={title} onBack={goBack} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {children}
      </ScrollView>
    </Screen>
  );
}

interface SettingsGroupProps {
  title?: string;
  footer?: string;
  children: ReactNode;
}

/** A 14 radius card on the page background; a hairline separates its rows. */
export function SettingsGroup({ title, footer, children }: SettingsGroupProps) {
  const { palette } = useTheme();
  const rows = Children.toArray(children);
  return (
    <View style={styles.group}>
      {title ? (
        <Text variant="label" color="muted" accessibilityRole="header" style={styles.title}>
          {title}
        </Text>
      ) : null}
      <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>
        {rows.map((row, index) => (
          <View key={index}>
            {index > 0 ? <Divider style={styles.divider} /> : null}
            {row}
          </View>
        ))}
      </View>
      {footer ? (
        <Text variant="caption" color="muted" style={styles.footer}>
          {footer}
        </Text>
      ) : null}
    </View>
  );
}

/** Padding for content that sits inside a group card but is not a row (a control, a paragraph). */
export function GroupBody({ children }: { children: ReactNode }) {
  return <View style={styles.body}>{children}</View>;
}

const styles = StyleSheet.create({
  content: {
    padding: space[4],
    gap: space[5],
    paddingBottom: space[10],
    // On a tablet the groups stay a readable column.
    maxWidth: 640,
    width: '100%',
    alignSelf: 'center',
  },
  group: { gap: space[2] },
  title: { paddingHorizontal: space[1] },
  card: { borderRadius: radius.card, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  divider: { marginLeft: space[4] },
  footer: { paddingHorizontal: space[1] },
  body: { padding: space[4], gap: space[3] },
});
