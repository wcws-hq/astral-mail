import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { GroupBody } from '@/settings/settings-ui';
import { space } from '@/theme/tokens';
import { Banner, Button, Dialog, Text } from '@/ui';
import type { PhonePassword } from '../exchange/api';
import { EXCHANGE_COPY } from '../exchange/copy';
import { useExchangeSetup, type ExchangeSetup } from '../exchange/use-exchange';

type Question = { kind: 'steps' } | { kind: 'remove' } | { kind: 'revoke'; password: PhonePassword };

/** What the person is told while nothing is set up: the server's answer, or the button. */
function Offer({ exchange, onSetUp }: { exchange: ExchangeSetup; onSetUp: () => void }) {
  const { view } = exchange;
  if (view.state === 'failed') {
    return (
      <View style={styles.block} testID="exchange-unavailable">
        <Text variant="caption" color="muted">
          {view.error.message}
        </Text>
        {view.error.kind === 'unsupported' ? null : (
          <Button label={EXCHANGE_COPY.retry} variant="secondary" onPress={exchange.retry} style={styles.start} />
        )}
      </View>
    );
  }
  const full = view.state === 'ready' && view.status.passwords.length >= view.status.max;
  return (
    <View style={styles.block}>
      {view.state === 'loading' ? (
        <Text variant="caption" color="muted">
          {EXCHANGE_COPY.loading}
        </Text>
      ) : (
        <Text variant="caption" color="muted">
          {EXCHANGE_COPY.host(view.status.host)}
        </Text>
      )}
      {full ? (
        <Text variant="caption" color="orange" testID="exchange-full">
          {EXCHANGE_COPY.limit(view.status.max)}
        </Text>
      ) : null}
      <Button
        label={EXCHANGE_COPY.setUp}
        onPress={onSetUp}
        disabled={view.state !== 'ready' || full}
        loading={exchange.launching}
        style={styles.start}
        testID="exchange-set-up"
      />
    </View>
  );
}

/**
 * Settings, Calendar and contacts, on iPhone: sync through an Exchange account that is installed with one profile. The
 * card says what is created before anything is, shows the two confirmations iOS asks for, and keeps the way out
 * (Remove, and a Revoke for each password the server lists) within reach.
 */
export function ExchangeCard() {
  const exchange = useExchangeSetup();
  const [question, setQuestion] = useState<Question | null>(null);
  const { started, view } = exchange;
  const others =
    view.state === 'ready' ? view.status.passwords.filter((password) => password.id !== started?.passwordId) : [];

  const close = (): void => {
    if (!exchange.revoking) setQuestion(null);
  };
  const revoke = (password: PhonePassword): void => {
    void exchange.revoke(password).finally(() => {
      setQuestion(null);
    });
  };

  return (
    <GroupBody>
      <Text color="text2">{EXCHANGE_COPY.intro}</Text>

      {started === null ? (
        <>
          <Text variant="caption" color="muted">
            {EXCHANGE_COPY.consent}
          </Text>
          <Offer
            exchange={exchange}
            onSetUp={() => {
              setQuestion({ kind: 'steps' });
            }}
          />
        </>
      ) : (
        <View style={styles.block} testID={started.done ? 'exchange-done' : 'exchange-waiting'}>
          <Text variant="bodyMedium">{started.done ? EXCHANGE_COPY.doneTitle : EXCHANGE_COPY.waitingTitle}</Text>
          <Text variant="caption" color="muted">
            {started.done ? EXCHANGE_COPY.done : EXCHANGE_COPY.waiting}
          </Text>
          <View style={styles.actions}>
            {started.done ? null : <Button label="Done" onPress={exchange.finish} testID="exchange-finish" />}
            <Button
              label="Remove"
              variant="secondary"
              onPress={() => {
                setQuestion({ kind: 'remove' });
              }}
              testID="exchange-remove"
            />
          </View>
        </View>
      )}

      {exchange.notice ? <Banner text={exchange.notice} icon="info" tone="warning" testID="exchange-notice" /> : null}

      {others.length > 0 ? (
        <View style={styles.block} testID="exchange-others">
          <Text variant="bodyMedium">
            {started === null ? EXCHANGE_COPY.othersTitleAlone : EXCHANGE_COPY.othersTitle}
          </Text>
          <Text variant="caption" color="muted">
            {EXCHANGE_COPY.others}
          </Text>
          {others.map((password) => (
            <View key={password.id} style={styles.password}>
              <Text style={styles.passwordName}>{password.name}</Text>
              <Button
                label="Revoke"
                variant="ghost"
                accessibilityHint={`Revokes ${password.name}`}
                onPress={() => {
                  setQuestion({ kind: 'revoke', password });
                }}
                testID={`exchange-revoke-${String(password.id)}`}
              />
            </View>
          ))}
        </View>
      ) : null}

      <Dialog
        visible={question?.kind === 'steps'}
        title={EXCHANGE_COPY.stepsTitle}
        confirmLabel="Continue"
        onConfirm={() => {
          setQuestion(null);
          void exchange.begin();
        }}
        onCancel={close}
        testID="exchange-steps"
      >
        {EXCHANGE_COPY.steps.map((step) => (
          <Text key={step} color="text2">
            {step}
          </Text>
        ))}
        <Text color="text2">{EXCHANGE_COPY.mailOff}</Text>
      </Dialog>

      <Dialog
        visible={question?.kind === 'remove'}
        title={EXCHANGE_COPY.removeTitle}
        confirmLabel="Remove"
        confirmVariant="danger"
        confirmLoading={exchange.revoking}
        onConfirm={() => {
          if (started) revoke({ id: started.passwordId, name: started.name });
        }}
        onCancel={close}
        testID="exchange-remove-dialog"
      >
        {EXCHANGE_COPY.remove.map((paragraph) => (
          <Text key={paragraph} color="text2">
            {paragraph}
          </Text>
        ))}
      </Dialog>

      <Dialog
        visible={question?.kind === 'revoke'}
        title={EXCHANGE_COPY.revokeTitle}
        confirmLabel="Revoke"
        confirmVariant="danger"
        confirmLoading={exchange.revoking}
        onConfirm={() => {
          if (question?.kind === 'revoke') revoke(question.password);
        }}
        onCancel={close}
        testID="exchange-revoke-dialog"
      >
        {question?.kind === 'revoke' ? <Text>{question.password.name}</Text> : null}
        {EXCHANGE_COPY.revoke.map((paragraph) => (
          <Text key={paragraph} color="text2">
            {paragraph}
          </Text>
        ))}
      </Dialog>
    </GroupBody>
  );
}

const styles = StyleSheet.create({
  block: { gap: space[2] },
  start: { alignSelf: 'flex-start', marginTop: space[1] },
  actions: { flexDirection: 'row', gap: space[2], marginTop: space[1] },
  password: { flexDirection: 'row', alignItems: 'center', gap: space[2] },
  passwordName: { flex: 1 },
});
