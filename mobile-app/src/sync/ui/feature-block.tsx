import { useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import { GroupBody } from '@/settings/settings-ui';
import { useNow } from '@/settings/use-now';
import { space } from '@/theme/tokens';
import { Button, Dialog, Switch, Text } from '@/ui';
import type { FeatureId } from '../feature';
import { requestSync, useSyncStatus } from '../runner';
import { FEATURE_COPY } from './copy';
import { phonePlatform } from './platform';
import { describeFeatureStatus, type StatusTone } from './status-lines';
import { useFeatureSwitch } from './use-feature-switch';

const TONE_COLOR: Record<StatusTone, 'muted' | 'orange' | 'danger'> = {
  quiet: 'muted',
  warn: 'orange',
  error: 'danger',
};

/** One feature in "On this phone" (on iPhone, "Copy without an account"): the switch, what it does, and while it is on how the last sync went. */
export function FeatureBlock({ id }: { id: FeatureId }) {
  const copy = FEATURE_COPY[id];
  const feature = useFeatureSwitch(id);
  const { running, lastReports } = useSyncStatus();
  const now = useNow();
  const [pending, setPending] = useState(false);
  const status = describeFeatureStatus(lastReports[id], { running, now });

  const syncNow = (): void => {
    setPending(true);
    void requestSync('manual', [id]).finally(() => {
      setPending(false);
    });
  };

  return (
    <GroupBody>
      <View style={styles.head}>
        <Text variant="bodyMedium" style={styles.title}>
          {copy.title}
        </Text>
        <Switch
          value={feature.enabled}
          onValueChange={feature.ask}
          label={`${copy.title} sync`}
          testID={`${id}-switch`}
        />
      </View>
      <Text variant="caption" color="muted">
        {copy.explanation(phonePlatform())}
      </Text>

      {feature.denied ? (
        <View style={styles.denied} accessibilityRole="alert">
          <Text variant="caption" color="orange">
            {copy.denied}
          </Text>
          <Button
            label="Open Settings"
            variant="secondary"
            onPress={() => {
              void Linking.openSettings();
            }}
            testID={`${id}-open-settings`}
          />
        </View>
      ) : null}

      {feature.enabled ? (
        <View style={styles.status} testID={`${id}-status`}>
          <Text variant="caption" color={TONE_COLOR[status.tone]}>
            {status.headline}
          </Text>
          {status.details.map((line, index) => (
            <Text key={index} variant="caption" color={TONE_COLOR[line.tone]}>
              {line.text}
            </Text>
          ))}
          <Button
            label="Sync now"
            variant="secondary"
            loading={running || pending}
            onPress={syncNow}
            style={styles.syncNow}
            testID={`${id}-sync-now`}
          />
        </View>
      ) : null}

      <Dialog
        visible={feature.dialog === 'on'}
        title={copy.consentTitle}
        confirmLabel="Turn on"
        confirmLoading={feature.busy}
        onConfirm={feature.confirm}
        onCancel={feature.cancel}
        testID={`${id}-consent`}
      >
        {copy.consent.map((paragraph) => (
          <Text key={paragraph} color="text2">
            {paragraph}
          </Text>
        ))}
      </Dialog>

      <Dialog
        visible={feature.dialog === 'off'}
        title={copy.disableTitle}
        confirmLabel="Remove"
        confirmVariant="danger"
        confirmLoading={feature.busy}
        onConfirm={feature.confirm}
        onCancel={feature.cancel}
        testID={`${id}-disable`}
      >
        {copy.disable.map((paragraph) => (
          <Text key={paragraph} color="text2">
            {paragraph}
          </Text>
        ))}
      </Dialog>
    </GroupBody>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: space[3] },
  title: { flex: 1 },
  denied: { gap: space[2] },
  status: { gap: space[1] },
  syncNow: { alignSelf: 'flex-start', marginTop: space[2] },
});
