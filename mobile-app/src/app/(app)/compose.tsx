import { router, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import { ComposerScreen } from '@/mail/compose/composer-screen';
import { startOutbox } from '@/mail/compose/outbox';
import { parseComposeParams } from '@/mail/compose/route';
import { useOpenedDraft } from '@/mail/compose/use-opened-draft';
import { space } from '@/theme/tokens';
import { EmptyState, Header, IconButton, Screen, Skeleton } from '@/ui';

const close = (): void => {
  if (router.canGoBack()) router.back();
  else router.replace('/');
};

/** /compose: opens a draft on the server and hands it to the composer. */
export default function Compose() {
  const params = parseComposeParams(useLocalSearchParams());
  const { state, retry } = useOpenedDraft(params);

  useEffect(() => {
    startOutbox();
  }, []);

  if (state.status === 'ready') {
    return (
      <ComposerScreen opened={state.opened} mode={params.mode} outboxId={params.outbox} defaults={state.defaults} />
    );
  }
  return (
    <Screen>
      <Header left={<IconButton icon="x" label="Close" onPress={close} />} title="Message" />
      {state.status === 'loading' ? (
        <View
          style={styles.skeleton}
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel={params.mode === 'new' ? 'Opening a new message' : 'Preparing your message'}
          accessibilityLiveRegion="polite"
        >
          <Skeleton width="60%" />
          <Skeleton width="40%" />
          <Skeleton width="75%" />
          <Skeleton height={14} width="90%" style={styles.body} />
          <Skeleton height={14} width="70%" />
        </View>
      ) : (
        <View style={styles.center}>
          <EmptyState
            icon="alert-triangle"
            title="The message could not be opened"
            text={state.message}
            actionLabel="Try again"
            onAction={retry}
          />
        </View>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  skeleton: { gap: space[4], padding: space[4] },
  body: { marginTop: space[4] },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space[3] },
});
