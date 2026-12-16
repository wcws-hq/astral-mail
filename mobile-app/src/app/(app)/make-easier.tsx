import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { VAULT_EXPLANATION, enableSavedSignIn } from '@/auth/enable-vault';
import { passkeyAvailability } from '@/auth/passkey-availability';
import { enrollPasskeyWithCode } from '@/auth/passkey-flow';
import { useSession } from '@/auth/session-store';
import { peekSecret } from '@/auth/transient-secret';
import { useCodePrompt } from '@/auth/ui/code-prompt';
import { enableStaySignedIn } from '@/auth/resume';
import { secureStoreVault } from '@/auth/vault';
import { getMobileStatus } from '@/sync/devices-api';
import { useTheme } from '@/theme/provider';
import { radius, space } from '@/theme/tokens';
import { Banner, Button, Dialog, Header, Icon, Screen, Switch, Text, toast } from '@/ui';

const BIOMETRIC = Platform.OS === 'ios' ? 'Face ID or Touch ID' : 'your fingerprint or face';

export const STAY_SIGNED_IN_TEXT =
  'You will not need to sign in again for up to 30 days. Your password is not stored on this phone. You can remove this phone any time in Settings or in the Security centre of the web app.';

/**
 * Shown once after a password sign-in. "Stay signed in on this phone" is on by default and takes one tap to turn off: the
 * server gives this phone its own token, so no password is kept anywhere. A passkey and the saved password (both need the
 * password just typed, which is held in memory only until this screen closes) are under Advanced.
 */
export default function MakeEasierScreen() {
  const { palette } = useTheme();
  const session = useSession((state) => state.session);
  const serverUrl = useSession((state) => state.serverUrl);
  const dismissOffer = useSession((state) => state.dismissOffer);
  const secret = peekSecret();
  const [passkeyDone, setPasskeyDone] = useState(false);
  const [vaultDone, setVaultDone] = useState(false);
  const [busy, setBusy] = useState<'passkey' | 'vault' | null>(null);
  const [error, setError] = useState<string | undefined>();
  const [explain, setExplain] = useState(false);
  const [vaultSupported, setVaultSupported] = useState(false);
  const [stay, setStay] = useState(true);
  const [staySupported, setStaySupported] = useState(true);
  const [advanced, setAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const { ask, dialog } = useCodePrompt();
  const availability = passkeyAvailability(serverUrl);
  const passkeyOn = session?.passkeys === true;
  const passkeyAvailable = passkeyOn && availability.usable;

  useEffect(() => {
    void secureStoreVault.isSupported().then(setVaultSupported);
    // A server without the phone registry cannot keep a phone signed in: say so instead of offering it.
    getMobileStatus().then(
      (status) => {
        setStaySupported(status.registry);
      },
      () => undefined,
    );
  }, []);

  const finish = (): void => {
    dismissOffer();
    if (router.canGoBack()) router.back();
  };

  const addPasskey = async (): Promise<void> => {
    if (!secret || !session) return;
    setBusy('passkey');
    setError(undefined);
    const result = await enrollPasskeyWithCode({ email: session.username, password: secret.password }, ask);
    setBusy(null);
    if (result.kind === 'added') {
      setPasskeyDone(true);
      toast('Passkey added. Next time, sign in with it.');
    } else if (result.kind === 'error') {
      setError(result.message);
    }
  };

  const saveSignIn = async (): Promise<void> => {
    setExplain(false);
    if (!secret || !session || !serverUrl) return;
    setBusy('vault');
    setError(undefined);
    const result = await enableSavedSignIn(secret.username, secret.password, serverUrl, { verify: false });
    setBusy(null);
    if (result.kind === 'saved') {
      setVaultDone(true);
      toast('Your sign-in is saved on this phone.');
    } else {
      setError(result.message);
    }
  };

  const applyChoice = async (): Promise<void> => {
    if (!stay || !staySupported) {
      finish();
      return;
    }
    setSaving(true);
    setError(undefined);
    const result = await enableStaySignedIn();
    setSaving(false);
    if (result.kind === 'enabled') {
      useSession.getState().refreshResume();
      toast(`You will stay signed in on this phone until ${new Date(result.expiresAt).toLocaleDateString()}.`);
      finish();
    } else if (result.kind === 'unsupported') {
      toast('This server cannot keep phones signed in. You will sign in again when your session ends.');
      finish();
    } else if (result.kind === 'offline') {
      setError('The server could not be reached. Try again, or turn this off to continue.');
    } else if (result.kind === 'limit') {
      setError(
        'This account already has the most phones the server allows. Remove one in the Security centre of the web app.',
      );
    } else {
      setError(result.message);
    }
  };

  return (
    <Screen>
      <Header title="Stay signed in" onBack={finish} backLabel="Close" />
      <ScrollView contentContainerStyle={styles.content}>
        {error ? <Banner text={error} tone="error" icon="alert-triangle" /> : null}

        <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.accentBorder }]}>
          <View style={styles.cardHead}>
            <Icon name="smartphone" size={22} color={palette.accent} />
            <Text variant="heading" accessibilityRole="header" style={styles.fill}>
              Stay signed in on this phone
            </Text>
            {staySupported ? (
              <Switch label="Stay signed in on this phone" value={stay} onValueChange={setStay} testID="stay-switch" />
            ) : null}
          </View>
          <Text color="text2">
            {staySupported
              ? STAY_SIGNED_IN_TEXT
              : 'This server does not keep phones signed in. You will sign in again when your session ends.'}
          </Text>
        </View>

        <Button
          label={stay && staySupported ? 'Continue' : 'Not now'}
          variant="primary"
          onPress={() => void applyChoice()}
          loading={saving}
          fullWidth
          testID="make-easier-done"
        />

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Advanced"
          accessibilityState={{ expanded: advanced }}
          onPress={() => {
            setAdvanced(!advanced);
          }}
          style={styles.disclosure}
          testID="advanced-toggle"
        >
          <Text variant="bodyMedium" color="text2">
            Advanced
          </Text>
          <Icon name={advanced ? 'chevron-up' : 'chevron-down'} size={18} color={palette.text2} />
        </Pressable>

        {advanced ? (
          secret ? (
            <>
              {passkeyAvailable ? (
                <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>
                  <View style={styles.cardHead}>
                    <Icon name="key" size={22} color={palette.text2} />
                    <Text variant="heading" accessibilityRole="header">
                      Add a passkey
                    </Text>
                  </View>
                  <Text color="text2">
                    Sign in with {BIOMETRIC}. Your password is not stored on this phone. The server keeps it only in a
                    form that needs your passkey to open.
                  </Text>
                  {passkeyDone ? (
                    <Text variant="bodyMedium" color="green">
                      Passkey added
                    </Text>
                  ) : (
                    <Button
                      label="Add a passkey"
                      onPress={() => void addPasskey()}
                      loading={busy === 'passkey'}
                      fullWidth
                      testID="add-passkey"
                    />
                  )}
                </View>
              ) : null}

              {passkeyOn && !availability.usable ? (
                <Banner
                  text={`Passkeys are not available here. ${availability.reason}`}
                  icon="info"
                  testID="passkey-unavailable"
                />
              ) : null}

              {vaultSupported ? (
                <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>
                  <View style={styles.cardHead}>
                    <Icon name="lock" size={22} color={palette.text2} />
                    <Text variant="heading" accessibilityRole="header">
                      Save your password with {Platform.OS === 'ios' ? 'Face ID' : 'a fingerprint'}
                    </Text>
                  </View>
                  <Text color="text2">
                    Save your password on this phone, locked by {BIOMETRIC}. You will see exactly what that means before
                    anything is saved.
                  </Text>
                  {vaultDone ? (
                    <Text variant="bodyMedium" color="green">
                      Saved on this phone
                    </Text>
                  ) : (
                    <Button
                      label="Review and save"
                      variant="secondary"
                      onPress={() => {
                        setExplain(true);
                      }}
                      loading={busy === 'vault'}
                      fullWidth
                      testID="review-vault"
                    />
                  )}
                </View>
              ) : null}
            </>
          ) : (
            <Text color="text2">
              These options need your password, which is no longer held. You can add a passkey or a saved sign-in any
              time in Settings, under Security.
            </Text>
          )
        ) : null}
      </ScrollView>

      <Dialog
        visible={explain}
        title="Save your password on this phone?"
        message={VAULT_EXPLANATION}
        confirmLabel="Save password"
        onConfirm={() => void saveSignIn()}
        onCancel={() => {
          setExplain(false);
        }}
      />
      {dialog}
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: { gap: space[4], padding: space[4], maxWidth: 560, width: '100%', alignSelf: 'center' },
  card: { gap: space[3], padding: space[4], borderRadius: radius.card, borderWidth: StyleSheet.hairlineWidth },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: space[2], flexWrap: 'wrap' },
  fill: { flex: 1 },
  disclosure: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space[2] },
});
