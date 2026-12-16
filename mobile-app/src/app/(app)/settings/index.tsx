import { router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSession } from '@/auth/session-store';
import { describeError } from '@/core/errors';
import { useFolders } from '@/mail/queries';
import { usePreferences } from '@/settings/preferences';
import {
  appearanceLabel,
  parseUndoSeconds,
  swipeSummary,
  undoDescription,
  undoShortLabel,
  UNDO_SECONDS,
} from '@/settings/settings-model';
import { AboutGroup } from '@/settings/about-group';
import { GroupBody, SettingsGroup, SettingsPage } from '@/settings/settings-ui';
import { exchangeStage, useExchangeState } from '@/sync/exchange/state';
import { useSyncSettings } from '@/sync/settings';
import { phonePlatform } from '@/sync/ui/platform';
import { syncSummary } from '@/sync/ui/sync-summary';
import { space } from '@/theme/tokens';
import { Dialog, ListRow, SegmentedControl, Text, toastError } from '@/ui';

const UNDO_OPTIONS = UNDO_SECONDS.map((seconds) => ({ value: String(seconds), label: undoShortLabel(seconds) }));

export default function SettingsHome() {
  const session = useSession((state) => state.session);
  const signOut = useSession((state) => state.signOut);
  const { quota } = useFolders();
  const appearance = usePreferences((state) => state.appearance);
  const swipeLeft = usePreferences((state) => state.swipeLeft);
  const swipeRight = usePreferences((state) => state.swipeRight);
  const undoSendSeconds = usePreferences((state) => state.undoSendSeconds);
  const syncCalendar = useSyncSettings((state) => state.calendar);
  const syncContacts = useSyncSettings((state) => state.contacts);
  const exchangeStarted = useExchangeState((state) => state.started);
  const setPreferences = usePreferences((state) => state.set);
  const [asking, setAsking] = useState(false);
  const [working, setWorking] = useState(false);

  const confirm = async (): Promise<void> => {
    setWorking(true);
    try {
      await signOut();
    } catch (error) {
      toastError(describeError(error));
    } finally {
      setWorking(false);
      setAsking(false);
    }
  };

  const openAccountPage = (): void => {
    if (session?.mailcowUiUrl) {
      WebBrowser.openBrowserAsync(session.mailcowUiUrl).catch(() => {
        toastError('The account page could not be opened.');
      });
    }
  };

  return (
    <SettingsPage title="Settings" testID="settings-home">
      <SettingsGroup title="Account">
        <ListRow
          title={session?.displayName || session?.username || 'Signed in'}
          subtitle={session?.username ?? ''}
          icon="user"
          chevron
          onPress={() => {
            router.push('/settings/account');
          }}
        />
        {quota ? <ListRow icon="inbox" title="Mailbox storage" subtitle={quota.label} /> : null}
        {session?.mailcowUiUrl ? (
          <ListRow
            title="Open mail server account page"
            subtitle="Passwords, app passwords and two-step sign-in are managed there."
            icon="external-link"
            chevron
            onPress={openAccountPage}
            accessibilityHint="Opens the page in an in-app browser"
          />
        ) : null}
      </SettingsGroup>

      <SettingsGroup title="Mail">
        <ListRow
          title="Appearance"
          subtitle={appearanceLabel(appearance)}
          icon="palette"
          chevron
          onPress={() => {
            router.push('/settings/appearance');
          }}
        />
        <ListRow
          title="Swipe actions"
          subtitle={swipeSummary(swipeLeft, swipeRight)}
          icon="sliders"
          chevron
          onPress={() => {
            router.push('/settings/swipe');
          }}
        />
      </SettingsGroup>

      <SettingsGroup title="Sending" footer={undoDescription(undoSendSeconds)}>
        <GroupBody>
          <Text variant="bodyMedium">Undo send delay</Text>
          <SegmentedControl
            label="Undo send delay"
            options={UNDO_OPTIONS}
            value={String(undoSendSeconds)}
            onChange={(value) => {
              const seconds = parseUndoSeconds(value);
              if (seconds !== null) setPreferences({ undoSendSeconds: seconds });
            }}
            testID="undo-send"
          />
        </GroupBody>
        <ListRow
          title="Outbox"
          subtitle="Messages waiting to be sent"
          icon="send"
          chevron
          onPress={() => {
            router.push('/outbox');
          }}
        />
        <ListRow
          title="Scheduled messages"
          subtitle="Messages that go out at a time you chose"
          icon="clock"
          chevron
          onPress={() => {
            router.push('/scheduled');
          }}
        />
        <ListRow
          title="Reminders"
          subtitle="Snoozed messages and follow-ups"
          icon="bell"
          chevron
          onPress={() => {
            router.push('/reminders');
          }}
        />
      </SettingsGroup>

      <SettingsGroup title="Privacy and alerts">
        <ListRow
          title="Security"
          subtitle="Saved sign-in, passkeys and app lock"
          icon="shield"
          chevron
          onPress={() => {
            router.push('/settings/security');
          }}
        />
        <ListRow
          title="Calendar and contacts"
          subtitle={syncSummary({
            calendar: syncCalendar,
            contacts: syncContacts,
            exchange: phonePlatform() === 'ios' ? exchangeStage(exchangeStarted) : 'none',
          })}
          icon="calendar"
          chevron
          onPress={() => {
            router.push('/settings/sync');
          }}
        />
        <ListRow
          title="Mail notifications"
          subtitle="Mail alerts are not set up yet in this release. Until then, open the app to check for new mail."
          icon="bell-off"
        />
      </SettingsGroup>

      <AboutGroup />

      <View style={styles.signOut}>
        <SettingsGroup>
          <ListRow
            title="Sign out"
            icon="log-out"
            destructive
            onPress={() => {
              setAsking(true);
            }}
          />
        </SettingsGroup>
      </View>

      <Dialog
        visible={asking}
        title="Sign out of Astral Mail?"
        message="This removes saved mail and any saved sign-in from this phone. Your mail stays on the server."
        confirmLabel="Sign out"
        confirmVariant="danger"
        confirmLoading={working}
        onConfirm={() => {
          void confirm();
        }}
        onCancel={() => {
          setAsking(false);
        }}
        testID="sign-out-dialog"
      />
    </SettingsPage>
  );
}

const styles = StyleSheet.create({ signOut: { marginTop: space[2] } });
