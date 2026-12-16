import { StyleSheet, View } from 'react-native';
import { GroupBody } from '@/settings/settings-ui';
import { space } from '@/theme/tokens';
import { Banner, Text } from '@/ui';
import { EXCHANGE_COPY } from '../exchange/copy';
import { useExchangeState } from '../exchange/state';
import { useSyncSettings } from '../settings';

/**
 * The top of "Copy without an account (advanced)" on iPhone: what it is, and two neutral notes. The first says the phone
 * has nowhere to put the copy (that is a fact about the phone, not a failure). The second, shown once, warns that the
 * Exchange account and the copy can put the same events on the phone twice.
 */
export function CopyNotes() {
  const calendar = useSyncSettings((state) => state.calendar);
  const contacts = useSyncSettings((state) => state.contacts);
  const started = useExchangeState((state) => state.started);
  const noLocalSource = useExchangeState((state) => state.noLocalSource);
  const seen = useExchangeState((state) => state.duplicateNoticeSeen);
  const setState = useExchangeState((state) => state.set);
  const duplicates = started !== null && (calendar || contacts) && !seen;

  return (
    <GroupBody>
      <Text variant="caption" color="muted">
        {EXCHANGE_COPY.copyIntro}
      </Text>
      {noLocalSource ? (
        <View style={styles.note}>
          <Banner text={EXCHANGE_COPY.noLocalSource} icon="info" testID="no-local-source-note" />
        </View>
      ) : null}
      {duplicates ? (
        <View style={styles.note}>
          <Banner
            text={EXCHANGE_COPY.duplicate}
            icon="info"
            actionLabel={EXCHANGE_COPY.duplicateDismiss}
            onAction={() => {
              setState({ duplicateNoticeSeen: true });
            }}
            testID="duplicate-note"
          />
        </View>
      ) : null}
    </GroupBody>
  );
}

const styles = StyleSheet.create({ note: { marginTop: space[1] } });
