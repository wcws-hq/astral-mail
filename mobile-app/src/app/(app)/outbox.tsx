import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useConnectivity } from '@/core/connectivity';
import {
  canDelete,
  canEdit,
  canSendNow,
  describeItem,
  itemLabel,
  recipientsLine,
  type OutboxItem,
} from '@/mail/compose/outbox-model';
import { startOutbox, useOutbox } from '@/mail/compose/outbox';
import { outboxEditHref } from '@/mail/compose/route';
import { useTheme } from '@/theme/provider';
import { radius, space } from '@/theme/tokens';
import { Banner, Button, Dialog, EmptyState, Header, Icon, Screen, Text, toast, type IconName } from '@/ui';

const STATE_ICONS: Record<OutboxItem['state'], IconName> = {
  waiting: 'clock',
  sending: 'loader',
  failed: 'alert-triangle',
  editing: 'edit',
};

/** /outbox: messages written offline, waiting to go out. */
export default function Outbox() {
  const items = useOutbox((state) => state.items);
  const offline = useConnectivity((state) => state.offline);
  const [deleting, setDeleting] = useState<OutboxItem | null>(null);

  useEffect(() => {
    startOutbox();
  }, []);

  const ordered = [...items].sort((a, b) => a.createdAt - b.createdAt);
  return (
    <Screen>
      <Header
        title="Outbox"
        onBack={() => {
          if (router.canGoBack()) router.back();
          else router.replace('/');
        }}
      />
      <ScrollView contentContainerStyle={styles.content}>
        {offline ? (
          <Banner
            tone="warning"
            icon="info"
            text="You are offline. These messages are sent when you are back online."
          />
        ) : null}
        {ordered.length === 0 ? (
          <EmptyState
            icon="send"
            title="Nothing is waiting to be sent"
            text="Messages you send while you are offline wait here until they can go out."
          />
        ) : (
          ordered.map((item) => (
            <OutboxCard
              key={item.id}
              item={item}
              offline={offline}
              onDelete={() => {
                setDeleting(item);
              }}
            />
          ))
        )}
      </ScrollView>
      <Dialog
        visible={deleting !== null}
        title="Delete this message?"
        message="It will not be sent."
        confirmLabel="Delete message"
        confirmVariant="danger"
        onCancel={() => {
          setDeleting(null);
        }}
        onConfirm={() => {
          if (deleting) {
            useOutbox.getState().remove(deleting.id);
            toast('Message deleted from the outbox');
          }
          setDeleting(null);
        }}
      />
    </Screen>
  );
}

interface OutboxCardProps {
  item: OutboxItem;
  offline: boolean;
  onDelete: () => void;
}

function OutboxCard({ item, offline, onDelete }: OutboxCardProps) {
  const { palette } = useTheme();
  const view = describeItem(item, offline);
  const color = view.tone === 'danger' ? palette.danger : view.tone === 'accent' ? palette.accent : palette.text2;
  const subject = item.payload.subject.trim() === '' ? 'No subject' : item.payload.subject;
  return (
    <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>
      <View
        accessible
        accessibilityLabel={itemLabel(item, offline)}
        accessibilityLiveRegion="polite"
        style={styles.text}
      >
        <Text variant="bodyMedium" numberOfLines={1}>
          {subject}
        </Text>
        <Text variant="caption" color="muted" numberOfLines={1}>
          To {recipientsLine(item.payload)}
        </Text>
        <View style={styles.state}>
          <Icon name={STATE_ICONS[item.state]} size={16} color={color} />
          <Text variant="label" color={color}>
            {view.label}
          </Text>
        </View>
        <Text variant="caption" color="text2">
          {view.detail}
        </Text>
      </View>
      <View style={styles.actions}>
        <Button
          label="Send now"
          variant="secondary"
          disabled={!canSendNow(item)}
          accessibilityHint={`Sends ${subject} now`}
          onPress={() => {
            useOutbox.getState().sendNow(item.id);
          }}
        />
        <Button
          label="Edit"
          variant="secondary"
          disabled={!canEdit(item)}
          accessibilityHint={`Opens ${subject} in the composer`}
          onPress={() => {
            router.push(outboxEditHref(item.id));
          }}
        />
        <Button
          label="Delete"
          variant="danger"
          disabled={!canDelete(item)}
          accessibilityHint={`Deletes ${subject} without sending it`}
          onPress={onDelete}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: space[4], gap: space[3], flexGrow: 1 },
  card: { gap: space[3], padding: space[4], borderRadius: radius.card, borderWidth: StyleSheet.hairlineWidth },
  text: { gap: space[1] },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space[2] },
  state: { flexDirection: 'row', alignItems: 'center', gap: space[1] + 2, marginTop: space[1] },
});
