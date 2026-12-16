import * as WebBrowser from 'expo-web-browser';
import { StyleSheet, View } from 'react-native';
import { useSession } from '@/auth/session-store';
import { useFolders } from '@/mail/queries';
import { serverHost } from '@/settings/settings-model';
import { GroupBody, SettingsGroup, SettingsPage } from '@/settings/settings-ui';
import { useTheme } from '@/theme/provider';
import { radius } from '@/theme/tokens';
import { Button, ListRow, Text, toastError } from '@/ui';

export default function AccountScreen() {
  const { palette } = useTheme();
  const session = useSession((state) => state.session);
  const serverUrl = useSession((state) => state.serverUrl);
  const { quota, accounts } = useFolders();
  const accountPage = session?.mailcowUiUrl ?? '';

  return (
    <SettingsPage title="Account" testID="account-screen">
      <SettingsGroup title="Signed in as">
        <ListRow title="Name" subtitle={session?.displayName || session?.username || ''} />
        <ListRow title="Email address" subtitle={session?.username ?? ''} />
        <ListRow title="Mail server" subtitle={serverHost(serverUrl)} />
      </SettingsGroup>

      {quota ? (
        <SettingsGroup title="Mailbox storage">
          <GroupBody>
            <Text>{quota.label}</Text>
            <View
              accessible
              accessibilityRole="progressbar"
              accessibilityLabel="Mailbox storage used"
              accessibilityValue={{ min: 0, max: 100, now: Math.round(quota.percent) }}
              style={[styles.track, { backgroundColor: palette.surface3 }]}
            >
              <View
                style={[
                  styles.fill,
                  { backgroundColor: palette.accent, width: `${Math.max(0, Math.min(100, quota.percent))}%` },
                ]}
              />
            </View>
            <Text variant="caption" color="muted">
              {`${Math.round(quota.percent)} percent used`}
            </Text>
          </GroupBody>
        </SettingsGroup>
      ) : null}

      {accounts.length > 1 ? (
        <SettingsGroup title="Mail accounts">
          {accounts.map((account) => (
            <ListRow key={account.id} title={account.name ?? `Account ${account.id}`} />
          ))}
        </SettingsGroup>
      ) : null}

      {accountPage ? (
        <SettingsGroup footer="Opens in a browser inside the app. Passwords, app passwords and two-step sign-in are managed there.">
          <GroupBody>
            <Button
              label="Open mail server account page"
              variant="secondary"
              icon="external-link"
              accessibilityHint="Opens the page in an in-app browser"
              onPress={() => {
                WebBrowser.openBrowserAsync(accountPage).catch(() => {
                  toastError('The account page could not be opened.');
                });
              }}
            />
          </GroupBody>
        </SettingsGroup>
      ) : null}
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  track: { height: 8, borderRadius: radius.pill, overflow: 'hidden' },
  fill: { height: 8, borderRadius: radius.pill },
});
