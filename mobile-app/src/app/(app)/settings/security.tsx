import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Platform, ScrollView, StyleSheet, View } from 'react-native';
import { LOCK_TIMEOUTS, lockIsAvailable, useAppLock } from '@/auth/app-lock';
import { VAULT_EXPLANATION, enableSavedSignIn } from '@/auth/enable-vault';
import { enableStaySignedIn, forgetThisPhone } from '@/auth/resume';
import { passkeyAvailability } from '@/auth/passkey-availability';
import { enrollPasskeyWithCode, listPasskeys, removePasskey } from '@/auth/passkey-flow';
import { useSession } from '@/auth/session-store';
import { useCodePrompt } from '@/auth/ui/code-prompt';
import { usePasswordPrompt } from '@/auth/ui/password-prompt';
import { secureStoreVault } from '@/auth/vault';
import { describeError } from '@/core/errors';
import { mailKeys } from '@/mail/keys';
import { useTheme } from '@/theme/provider';
import { radius, space } from '@/theme/tokens';
import { Banner, Dialog, Divider, Header, ListRow, Screen, Sheet, Switch, Text, toast, toastError } from '@/ui';

const BIOMETRIC = Platform.OS === 'ios' ? 'Face ID or Touch ID' : 'your fingerprint or face';

function Section({ title, children, footer }: { title: string; children: React.ReactNode; footer?: string }) {
  const { palette } = useTheme();
  return (
    <View style={styles.section}>
      <Text variant="label" color="muted" style={styles.sectionTitle} accessibilityRole="header">
        {title}
      </Text>
      <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>{children}</View>
      {footer ? (
        <Text variant="caption" color="muted" style={styles.footer}>
          {footer}
        </Text>
      ) : null}
    </View>
  );
}

function when(timestamp: number | null): string {
  return timestamp === null ? 'Never used' : `Last used ${new Date(timestamp).toLocaleDateString()}`;
}

export default function SecuritySettings() {
  const queryClient = useQueryClient();
  const session = useSession((state) => state.session);
  const serverUrl = useSession((state) => state.serverUrl);
  const availability = passkeyAvailability(serverUrl);
  const vault = useSession((state) => state.vault);
  const refreshVault = useSession((state) => state.refreshVault);
  const resume = useSession((state) => state.resume);
  const refreshResume = useSession((state) => state.refreshResume);
  const [stayBusy, setStayBusy] = useState(false);
  const [forgetPhone, setForgetPhone] = useState(false);
  const lock = useAppLock();
  const [lockAvailable, setLockAvailable] = useState(false);
  const [vaultSupported, setVaultSupported] = useState(false);
  const [explainVault, setExplainVault] = useState(false);
  const [timeoutSheet, setTimeoutSheet] = useState(false);
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);
  const [turnOffVault, setTurnOffVault] = useState(false);
  const { ask: askCode, dialog: codeDialog } = useCodePrompt();
  const { ask: askPassword, dialog: passwordDialog } = usePasswordPrompt();
  const passkeysOn = session?.passkeys === true;

  useEffect(() => {
    void lockIsAvailable().then(setLockAvailable);
    void secureStoreVault.isSupported().then(setVaultSupported);
  }, []);

  const passkeys = useQuery({ queryKey: mailKeys.passkeys(), queryFn: listPasskeys, enabled: passkeysOn });

  const addPasskey = useMutation({
    mutationFn: async () => {
      const password = await askPassword(
        'Your password is checked with the mail server and wrapped by the new passkey. It is not stored on this phone.',
      );
      if (password === null || !session) return null;
      return enrollPasskeyWithCode({ email: session.username, password }, askCode);
    },
    onSuccess: (result) => {
      if (result?.kind === 'added') {
        toast('Passkey added.');
        void queryClient.invalidateQueries({ queryKey: mailKeys.passkeys() });
      } else if (result?.kind === 'error') {
        toastError(result.message);
      }
    },
    onError: (error) => {
      toastError(describeError(error));
    },
  });

  const remove = useMutation({
    mutationFn: removePasskey,
    onSuccess: () => {
      toast('Passkey removed.');
      void queryClient.invalidateQueries({ queryKey: mailKeys.passkeys() });
    },
    onError: (error) => {
      toastError(describeError(error));
    },
  });

  const turnStayOn = async (): Promise<void> => {
    setStayBusy(true);
    const result = await enableStaySignedIn();
    setStayBusy(false);
    refreshResume();
    if (result.kind === 'enabled')
      toast(`You will stay signed in until ${new Date(result.expiresAt).toLocaleDateString()}.`);
    else if (result.kind === 'unsupported') toastError('This server cannot keep phones signed in.');
    else if (result.kind === 'limit')
      toastError('This account already has the most phones the server allows. Remove one in the web Security centre.');
    else if (result.kind === 'offline') toastError('The server could not be reached. Try again.');
    else toastError(result.message);
  };

  const forgetThisPhoneNow = async (): Promise<void> => {
    setForgetPhone(false);
    await forgetThisPhone();
    refreshResume();
    toast('This phone was removed. You will sign in again when your session ends.');
  };

  const saveSignIn = async (): Promise<void> => {
    setExplainVault(false);
    if (!session || !serverUrl) return;
    const password = await askPassword(
      'Enter your password once to save it. It is checked with the mail server first.',
    );
    if (password === null) return;
    const result = await enableSavedSignIn(session.username, password, serverUrl, { verify: true });
    if (result.kind === 'saved') toast('Your sign-in is saved on this phone.');
    else toastError(result.message);
  };

  const timeoutLabel = LOCK_TIMEOUTS.find((option) => option.value === lock.timeoutMs)?.label ?? 'After 1 minute';

  return (
    <Screen>
      <Header
        title="Security"
        onBack={() => {
          router.back();
        }}
      />
      <ScrollView contentContainerStyle={styles.content}>
        <Section
          title="Stay signed in"
          footer="You will not need to sign in again for up to 30 days. Your password is not stored on this phone. You can also remove this phone in the Security centre of the web app."
        >
          <ListRow
            title="Stay signed in on this phone"
            subtitle={resume ? `Signed in until ${new Date(resume.expiresAt).toLocaleDateString()}` : 'Off'}
            icon="smartphone"
            right={
              <Switch
                label="Stay signed in on this phone"
                value={resume !== null}
                disabled={stayBusy}
                onValueChange={(next) => {
                  if (next) void turnStayOn();
                  else setForgetPhone(true);
                }}
                testID="stay-switch"
              />
            }
          />
          {resume ? (
            <>
              <Divider />
              <ListRow
                title="Forget this phone"
                destructive
                icon="trash"
                onPress={() => {
                  setForgetPhone(true);
                }}
                testID="forget-phone"
              />
            </>
          ) : null}
        </Section>

        <Section
          title="Passkeys"
          footer="A passkey signs you in with Face ID or your fingerprint and keeps nothing readable on this phone. The server stores your password only in a form that needs the passkey to open."
        >
          {!passkeysOn ? (
            <ListRow
              title="Passkeys are not turned on"
              subtitle="Ask your administrator to turn on passkeys for this server."
            />
          ) : !availability.usable ? (
            <ListRow title="Passkeys are not available here" subtitle={availability.reason} />
          ) : (
            <>
              {(passkeys.data?.passkeys ?? []).map((passkey) => (
                <View key={passkey.id}>
                  <ListRow
                    title={passkey.name}
                    subtitle={`Added ${new Date(passkey.createdAt).toLocaleDateString()}. ${when(passkey.lastUsedAt)}.`}
                    icon="key"
                    onPress={() => {
                      setRemoving({ id: passkey.id, name: passkey.name });
                    }}
                    accessibilityHint="Opens the option to remove this passkey"
                  />
                  <Divider />
                </View>
              ))}
              {passkeys.isError ? (
                <ListRow title="Passkeys could not be loaded" subtitle={describeError(passkeys.error)} />
              ) : null}
              <ListRow
                title="Add a passkey"
                icon="plus-circle"
                onPress={() => {
                  addPasskey.mutate();
                }}
                disabled={
                  addPasskey.isPending ||
                  (passkeys.data !== undefined && passkeys.data.passkeys.length >= passkeys.data.max)
                }
              />
            </>
          )}
        </Section>

        <Section
          title="Saved sign-in"
          footer="Off by default. When on, your mailbox password is kept encrypted on this phone, unlocked by your face or fingerprint. Staying signed in does not keep your password at all."
        >
          {vault ? (
            <>
              <ListRow
                title={`Saved for ${vault.username}`}
                subtitle={`Unlocked with ${BIOMETRIC}. Last used ${new Date(vault.lastUsedAt).toLocaleDateString()}.`}
                icon="lock"
              />
              <Divider />
              <ListRow
                title="Remove saved sign-in"
                destructive
                icon="trash"
                onPress={() => {
                  setTurnOffVault(true);
                }}
              />
            </>
          ) : vaultSupported ? (
            <ListRow
              title="Stay signed in with Face ID or fingerprint"
              subtitle="Saves your password on this phone"
              icon="lock"
              chevron
              onPress={() => {
                setExplainVault(true);
              }}
            />
          ) : (
            <ListRow
              title="Not available"
              subtitle="This needs Face ID, Touch ID or a fingerprint, and a screen lock on this phone."
            />
          )}
        </Section>

        <Section
          title="App lock"
          footer="Asks for Face ID, a fingerprint or your passcode when you come back to the app. The app switcher always shows a plain cover instead of your mail."
        >
          <ListRow
            title="Lock Astral Mail"
            subtitle={lockAvailable ? undefined : 'Set up a screen lock on this phone first.'}
            icon="shield"
            right={
              <Switch
                label="Lock Astral Mail"
                value={lock.enabled}
                disabled={!lockAvailable && !lock.enabled}
                onValueChange={(next) => {
                  void (next ? lock.enable() : lock.disable()).then((ok) => {
                    if (!ok) toastError(next ? 'The app lock was not turned on.' : 'The app lock was not turned off.');
                  });
                }}
              />
            }
          />
          {lock.enabled ? (
            <>
              <Divider />
              <ListRow
                title="Lock after"
                subtitle={timeoutLabel}
                icon="clock"
                chevron
                onPress={() => {
                  setTimeoutSheet(true);
                }}
              />
            </>
          ) : null}
        </Section>

        <Banner
          icon="info"
          text="Your mail is read through the server. This phone keeps only a short-lived session and a copy of the mail you opened, which is removed when you sign out."
        />
      </ScrollView>

      <Sheet
        visible={timeoutSheet}
        title="Lock after"
        onClose={() => {
          setTimeoutSheet(false);
        }}
      >
        {LOCK_TIMEOUTS.map((option) => (
          <ListRow
            key={option.value}
            title={option.label}
            selected={option.value === lock.timeoutMs}
            right={option.value === lock.timeoutMs ? <Text color="accent">Selected</Text> : undefined}
            onPress={() => {
              lock.setTimeoutMs(option.value);
              setTimeoutSheet(false);
            }}
          />
        ))}
      </Sheet>

      <Dialog
        visible={forgetPhone}
        title="Forget this phone?"
        message="This phone is removed from your account and its saved access is deleted. You will sign in again when your session ends."
        confirmLabel="Forget this phone"
        confirmVariant="danger"
        onConfirm={() => void forgetThisPhoneNow()}
        onCancel={() => {
          setForgetPhone(false);
        }}
      />
      <Dialog
        visible={explainVault}
        title="Save your password on this phone?"
        message={VAULT_EXPLANATION}
        confirmLabel="Continue"
        onConfirm={() => void saveSignIn()}
        onCancel={() => {
          setExplainVault(false);
        }}
      />
      <Dialog
        visible={removing !== null}
        title="Remove this passkey?"
        message={removing ? `${removing.name} will no longer sign you in. You can add it again any time.` : ''}
        confirmLabel="Remove passkey"
        confirmVariant="danger"
        onConfirm={() => {
          if (removing) remove.mutate(removing.id);
          setRemoving(null);
        }}
        onCancel={() => {
          setRemoving(null);
        }}
      />
      <Dialog
        visible={turnOffVault}
        title="Remove the saved sign-in?"
        message="Your password is deleted from this phone. You will type it, or use a passkey, the next time your session ends."
        confirmLabel="Remove"
        confirmVariant="danger"
        onConfirm={() => {
          setTurnOffVault(false);
          void secureStoreVault.wipe().then(refreshVault);
        }}
        onCancel={() => {
          setTurnOffVault(false);
        }}
      />
      {codeDialog}
      {passwordDialog}
    </Screen>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: space[4],
    padding: space[4],
    paddingBottom: space[12],
    maxWidth: 640,
    width: '100%',
    alignSelf: 'center',
  },
  section: { gap: space[2] },
  sectionTitle: { paddingHorizontal: space[1] },
  card: { borderRadius: radius.card, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  footer: { paddingHorizontal: space[1] },
});
