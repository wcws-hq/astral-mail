import { useEffect, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import { useAppLock } from '@/auth/app-lock';
import { useSession } from '@/auth/session-store';
import { Button, Icon, Text } from '@/ui';
import { useTheme } from '@/theme/provider';
import { space } from '@/theme/tokens';

/**
 * Two layers over the mail while the app is not in use:
 *  - a solid cover while the app is inactive or in the background, so the app switcher never shows a message;
 *  - the lock screen when the app lock is on and the time away passed the chosen limit (or on a cold start).
 * No blur: a flat opaque surface hides more than any blur does.
 */
export function PrivacyGate() {
  const { palette } = useTheme();
  const signedIn = useSession((state) => state.status === 'signed-in');
  const { enabled, locked, unlock, appStateChanged } = useAppLock();
  const [appState, setAppState] = useState(AppState.currentState);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      setAppState(next);
      appStateChanged(next === 'active' ? 'active' : next === 'inactive' ? 'inactive' : 'background');
    });
    return () => {
      subscription.remove();
    };
  }, [appStateChanged]);

  // Ask as soon as the lock shows, once the app is in front.
  useEffect(() => {
    if (signedIn && enabled && locked && appState === 'active') void unlock();
  }, [signedIn, enabled, locked, appState, unlock]);

  if (!signedIn) return null;
  const covered = appState !== 'active';
  if (!covered && !(enabled && locked)) return null;
  return (
    <View
      style={[StyleSheet.absoluteFill, styles.cover, { backgroundColor: palette.bg }]}
      accessibilityViewIsModal
      testID="privacy-gate"
    >
      <Icon name="lock" size={32} color={palette.muted} />
      {!covered ? (
        <>
          <Text variant="heading">Astral Mail is locked</Text>
          <Button label="Unlock" onPress={() => void unlock()} />
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  cover: { alignItems: 'center', justifyContent: 'center', gap: space[4], zIndex: 100 },
});
