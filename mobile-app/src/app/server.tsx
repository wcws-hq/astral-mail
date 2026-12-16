import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { useSession } from '@/auth/session-store';
import { NetworkError, TimeoutError } from '@/core/errors';
import { SERVER_URL_MESSAGES, normalizeServerUrl } from '@/core/server-url';
import { useTheme } from '@/theme/provider';
import { space } from '@/theme/tokens';
import { Button, Icon, Screen, Text, TextField } from '@/ui';

const CHECK_TIMEOUT_MS = 10_000;

/** Asks the address for its version, which only an Astral Mail server answers. */
async function checkServer(url: string): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, CHECK_TIMEOUT_MS);
  try {
    const response = await fetch(`${url}/api/app-version`, { credentials: 'omit', signal: controller.signal });
    if (!response.ok) return 'That address answered, but it does not look like an Astral Mail server.';
    const body = (await response.json()) as { build?: unknown };
    return typeof body.build === 'string'
      ? null
      : 'That address answered, but it does not look like an Astral Mail server.';
  } catch (error) {
    if (error instanceof SyntaxError) return 'That address answered, but it does not look like an Astral Mail server.';
    if (error instanceof TimeoutError || error instanceof NetworkError || error instanceof Error) {
      return 'The server could not be reached. Check the address and your connection.';
    }
    return 'The server could not be reached.';
  } finally {
    clearTimeout(timer);
  }
}

export default function ServerScreen() {
  const { palette } = useTheme();
  const current = useSession((state) => state.serverUrl);
  const setServer = useSession((state) => state.setServer);
  const chooseServer = useSession((state) => state.chooseServer);
  const [value, setValue] = useState(current ?? '');
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const submit = async (): Promise<void> => {
    const parsed = normalizeServerUrl(value);
    if (!parsed.ok) {
      setError(SERVER_URL_MESSAGES[parsed.problem]);
      return;
    }
    setBusy(true);
    setError(undefined);
    const problem = await checkServer(parsed.url);
    if (problem) {
      setBusy(false);
      setError(problem);
      return;
    }
    await setServer(parsed.url);
    setBusy(false);
  };

  return (
    <Screen>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.fill}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={[styles.mark, { backgroundColor: palette.accent }]}>
            <Icon name="mail" size={28} color={palette.onAccent} />
          </View>
          <Text variant="display" accessibilityRole="header">
            Astral Mail
          </Text>
          <Text color="text2">
            Connect to your mail server. This is the address your team or provider gave you, the one you open in a
            browser.
          </Text>
          <TextField
            label="Server address"
            value={value}
            onChangeText={(text) => {
              setValue(text);
              setError(undefined);
            }}
            error={error}
            hint="For example mail.example.com"
            placeholder="mail.example.com"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            textContentType="URL"
            returnKeyType="go"
            onSubmitEditing={() => void submit()}
            testID="server-input"
          />
          <Button label="Continue" onPress={() => void submit()} loading={busy} fullWidth testID="server-continue" />
          {current ? (
            <Button
              label="Cancel"
              variant="ghost"
              onPress={() => {
                chooseServer(false);
              }}
              fullWidth
            />
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: {
    flexGrow: 1,
    justifyContent: 'center',
    gap: space[5],
    padding: space[6],
    maxWidth: 520,
    width: '100%',
    alignSelf: 'center',
  },
  mark: { width: 56, height: 56, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
});
