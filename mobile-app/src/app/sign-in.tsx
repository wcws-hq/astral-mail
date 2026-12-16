import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View, type TextInputInstance } from 'react-native';
import type { AuthOffer } from '@/auth/passkey';
import { passkeyAvailability } from '@/auth/passkey-availability';
import { clearStalePasskeys, requestOffer, signInWithPasskey } from '@/auth/passkey-flow';
import { OFFLINE_SIGN_IN_MESSAGE } from '@/auth/messages';
import { useSession } from '@/auth/session-store';
import { useCodePrompt } from '@/auth/ui/code-prompt';
import { Banner, Button, Icon, Screen, Text, TextField } from '@/ui';
import { useTheme } from '@/theme/provider';
import { space } from '@/theme/tokens';
import { NetworkError, TimeoutError } from '@/core/errors';

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LOOKUP_DELAY_MS = 600;
/** The server's challenge lives for two minutes; ask for a new one before it runs out. */
const OFFER_MAX_AGE_MS = 90_000;

interface Offer extends AuthOffer {
  fetchedAt: number;
}

export default function SignInScreen() {
  const { palette } = useTheme();
  const {
    serverUrl,
    notice,
    vault,
    resume,
    signInWithPassword,
    completeSignIn,
    signInWithVault,
    resumeNow,
    clearNotice,
    chooseServer,
  } = useSession();
  const [email, setEmail] = useState(vault?.username ?? '');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [needsCode, setNeedsCode] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState<'password' | 'passkey' | 'vault' | 'resume' | null>(null);
  const [foundOffer, setOffer] = useState<Offer | null>(null);
  const passwordRef = useRef<TextInputInstance>(null);
  const { ask: askCode, dialog: codeDialog } = useCodePrompt();
  const availability = useMemo(() => passkeyAvailability(serverUrl), [serverUrl]);
  const passkeysSupported = availability.usable;
  // An offer belongs to the address it was asked for; once the address changes it no longer applies.
  const offer = foundOffer?.email === email.trim().toLowerCase() ? foundOffer : null;

  useEffect(() => {
    clearStalePasskeys();
  }, []);

  // Once the address looks complete, ask the server whether it has a passkey.
  useEffect(() => {
    const typed = email.trim().toLowerCase();
    if (!passkeysSupported || !EMAIL_SHAPE.test(typed)) return undefined;
    let active = true;
    const timer = setTimeout(() => {
      requestOffer(typed).then(
        (found) => {
          if (active) setOffer(found ? { ...found, fetchedAt: Date.now() } : null);
        },
        () => undefined,
      );
    }, LOOKUP_DELAY_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [email, passkeysSupported]);

  const showFailure = useCallback((message: string) => {
    setError(message);
    setBusy(null);
  }, []);

  const submitPassword = async (): Promise<void> => {
    if (busy) return;
    setError(undefined);
    clearNotice();
    setBusy('password');
    const result = await signInWithPassword(email, password, needsCode ? code : undefined);
    if (result.kind === 'totp-required') {
      setNeedsCode(true);
      setBusy(null);
      setError('Enter the verification code from your authenticator app.');
      return;
    }
    if (result.kind === 'failed') {
      showFailure(result.message);
      return;
    }
    setBusy(null);
  };

  const submitPasskey = async (): Promise<void> => {
    if (busy) return;
    setError(undefined);
    clearNotice();
    setBusy('passkey');
    try {
      let current = offer;
      if (!current || Date.now() - current.fetchedAt >= OFFER_MAX_AGE_MS) {
        const fresh = await requestOffer(email);
        if (!fresh) {
          setOffer(null);
          showFailure('That passkey could not be used. Try again or sign in with your password.');
          return;
        }
        current = { ...fresh, fetchedAt: Date.now() };
      }
      // The challenge is single use: the next tap asks for a new one.
      setOffer({ ...current, fetchedAt: 0 });
      const result = await signInWithPasskey(current, askCode);
      if (result.kind === 'signed-in') {
        await completeSignIn(result.session);
        return;
      }
      if (result.kind === 'totp-required') return;
      if (result.kind === 'passkey-error' && result.code === 'cancelled') {
        setBusy(null);
        return;
      }
      showFailure(result.message);
    } catch (caught) {
      showFailure(
        caught instanceof NetworkError || caught instanceof TimeoutError
          ? OFFLINE_SIGN_IN_MESSAGE
          : 'Sign in failed. Try again.',
      );
    } finally {
      setBusy(null);
    }
  };

  const submitResume = async (): Promise<void> => {
    if (busy) return;
    setError(undefined);
    setBusy('resume');
    const result = await resumeNow();
    setBusy(null);
    if (result.kind === 'locked') setError('Unlock Astral Mail to continue.');
    else if (result.kind === 'offline') setError(OFFLINE_SIGN_IN_MESSAGE);
    else if (result.kind === 'unavailable') setError('The mail server is busy right now. Try again shortly.');
  };

  const submitVault = async (): Promise<void> => {
    if (busy) return;
    setError(undefined);
    setBusy('vault');
    const result = await signInWithVault();
    setBusy(null);
    if (result.kind === 'failed') setError(result.message);
    if (result.kind === 'totp-required') {
      setEmail(vault?.username ?? email);
      setNeedsCode(true);
      setError('Enter your verification code, then type your password to finish signing in.');
    }
  };

  const canSubmit = EMAIL_SHAPE.test(email.trim()) && password !== '' && (!needsCode || code.trim() !== '');

  return (
    <Screen>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.fill}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={[styles.mark, { backgroundColor: palette.accent }]}>
            <Icon name="mail" size={28} color={palette.onAccent} />
          </View>
          <Text variant="display" accessibilityRole="header">
            Sign in
          </Text>
          <Text color="text2">Use your mailbox email address and password.</Text>

          {notice ? <Banner text={notice} tone="warning" /> : null}

          {resume ? (
            <Button
              label="Continue on this phone"
              icon="smartphone"
              variant="soft"
              onPress={() => void submitResume()}
              loading={busy === 'resume'}
              fullWidth
              testID="resume-sign-in"
            />
          ) : null}

          {vault ? (
            <Button
              label={`Sign in as ${vault.username} with Face ID or fingerprint`}
              icon="lock"
              variant="soft"
              onPress={() => void submitVault()}
              loading={busy === 'vault'}
              fullWidth
              testID="vault-sign-in"
            />
          ) : null}

          <TextField
            label="Email address"
            value={email}
            onChangeText={(text) => {
              setEmail(text);
              setError(undefined);
            }}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
            textContentType="username"
            autoComplete="username"
            returnKeyType="next"
            onSubmitEditing={() => passwordRef.current?.focus()}
            testID="email-input"
          />

          {offer ? (
            <View style={styles.passkey}>
              <Button
                label="Sign in with passkey"
                icon="key"
                onPress={() => void submitPasskey()}
                loading={busy === 'passkey'}
                fullWidth
                testID="passkey-sign-in"
              />
              <Text variant="caption" color="muted" align="center">
                Recommended. Nothing readable is kept on this phone.
              </Text>
            </View>
          ) : null}

          <TextField
            ref={passwordRef}
            label="Password"
            value={password}
            onChangeText={(text) => {
              setPassword(text);
              setError(undefined);
              clearStalePasskeys();
            }}
            secureTextEntry
            revealable
            textContentType="password"
            autoComplete="current-password"
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType={needsCode ? 'next' : 'go'}
            onSubmitEditing={() => {
              if (canSubmit && !needsCode) void submitPassword();
            }}
            testID="password-input"
          />

          {needsCode ? (
            <TextField
              label="Verification code"
              value={code}
              onChangeText={(text) => {
                setCode(text.replace(/\D/g, '').slice(0, 6));
              }}
              keyboardType="number-pad"
              textContentType="oneTimeCode"
              autoComplete="one-time-code"
              maxLength={6}
              hint="The 6 digit code from your authenticator app."
              returnKeyType="go"
              onSubmitEditing={() => void submitPassword()}
              testID="code-input"
            />
          ) : null}

          {error ? <Banner text={error} tone="error" icon="alert-triangle" testID="sign-in-error" /> : null}

          <Button
            label="Sign in"
            variant={offer ? 'secondary' : 'primary'}
            onPress={() => void submitPassword()}
            loading={busy === 'password'}
            disabled={!canSubmit}
            fullWidth
            testID="sign-in-submit"
          />

          {!availability.usable && EMAIL_SHAPE.test(email.trim()) ? (
            <Text variant="caption" color="muted" align="center" testID="passkey-unavailable">
              {`Passkey sign-in is not available here. ${availability.reason}`}
            </Text>
          ) : null}

          <View style={styles.footer}>
            <Text variant="caption" color="muted" align="center" numberOfLines={1}>
              {serverUrl}
            </Text>
            <Button
              label="Change server"
              variant="ghost"
              onPress={() => {
                chooseServer(true);
              }}
            />
          </View>
        </ScrollView>
      </KeyboardAvoidingView>

      {codeDialog}
    </Screen>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: {
    flexGrow: 1,
    justifyContent: 'center',
    gap: space[4],
    padding: space[6],
    maxWidth: 520,
    width: '100%',
    alignSelf: 'center',
  },
  mark: { width: 56, height: 56, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  passkey: { gap: space[2] },
  footer: { alignItems: 'center', gap: space[1], marginTop: space[4] },
});
