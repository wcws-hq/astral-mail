import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import { describeError } from '@/core/errors';
import { GroupBody } from '@/settings/settings-ui';
import { useTheme } from '@/theme/provider';
import { space } from '@/theme/tokens';
import { Banner, Switch, Text, toastError } from '@/ui';
import { disableRealtime, enableRealtime } from '../host';
import { useSyncSettings } from '../settings';
import { mobileStatusKey, useMobileStatus } from '../status';
import { phonePlatform } from './platform';
import {
  describeDeviceResult,
  describeInstantUpdates,
  instantUpdatesNote,
  realtimeSwitchState,
  type RealtimeNotice,
} from './realtime-model';

/** The instant updates switch with the server's honest status and, when turning it on failed, the reason. */
export function InstantUpdates() {
  const { palette } = useTheme();
  const queryClient = useQueryClient();
  const realtime = useSyncSettings((state) => state.realtime);
  const calendar = useSyncSettings((state) => state.calendar);
  const contacts = useSyncSettings((state) => state.contacts);
  const deviceId = useSyncSettings((state) => state.deviceId);
  const status = useMobileStatus();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<RealtimeNotice | null>(null);
  const platform = phonePlatform();

  const control = realtimeSwitchState({ realtime, calendar, contacts, busy });
  // the token is only looked at while the switch is on, and the switch only stays on when a token was issued
  const description = describeInstantUpdates(status, {
    realtime,
    platform,
    calendar,
    contacts,
    registered: deviceId !== null,
    token: 'ok',
  });
  const dot = { ok: palette.green, warn: palette.orange, off: palette.muted }[description.tone];

  const change = async (next: boolean): Promise<void> => {
    setBusy(true);
    setNotice(null);
    try {
      if (next) setNotice(describeDeviceResult(await enableRealtime()));
      else await disableRealtime();
    } catch (error) {
      toastError(describeError(error));
    } finally {
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: mobileStatusKey });
    }
  };

  return (
    <GroupBody>
      <View style={styles.head}>
        <Text variant="bodyMedium" style={styles.title}>
          Instant updates
        </Text>
        <Switch
          value={control.value}
          disabled={control.disabled}
          onValueChange={(next) => {
            void change(next);
          }}
          label="Instant updates"
          testID="realtime-switch"
        />
      </View>

      {control.hint ? (
        <Text variant="caption" color="muted">
          {control.hint}
        </Text>
      ) : null}

      <View
        style={styles.summary}
        accessible
        accessibilityLabel={`${description.title}. ${description.detail}`}
        testID="realtime-summary"
      >
        <View style={[styles.dot, { backgroundColor: dot }]} />
        <View style={styles.summaryText}>
          <Text variant="bodyMedium">{description.title}</Text>
          <Text variant="caption" color="muted">
            {description.detail}
          </Text>
        </View>
      </View>

      {notice ? (
        <Banner
          text={notice.text}
          icon="alert-triangle"
          tone="warning"
          actionLabel={notice.openSettings ? 'Open Settings' : undefined}
          onAction={
            notice.openSettings
              ? () => {
                  void Linking.openSettings();
                }
              : undefined
          }
          testID="realtime-notice"
        />
      ) : null}

      <Text variant="caption" color="muted">
        {instantUpdatesNote(platform, realtime && description.tone === 'ok')}
      </Text>
    </GroupBody>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: space[3] },
  title: { flex: 1 },
  summary: { flexDirection: 'row', alignItems: 'flex-start', gap: space[3] },
  summaryText: { flex: 1, gap: 2 },
  dot: { width: 8, height: 8, borderRadius: 4, marginTop: 7 },
});
