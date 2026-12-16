/** One event in full: when, where, who is coming, notes, and the reply and delete actions. */
import { useLocalSearchParams } from 'expo-router';
import { openBrowserAsync } from 'expo-web-browser';
import { useMemo, useState, type ReactNode } from 'react';
import { Linking, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { describeError } from '@/core/errors';
import { SettingsGroup } from '@/settings/settings-ui';
import { requestSync } from '@/sync/runner';
import { useTheme } from '@/theme/provider';
import { HAIRLINE, MIN_TARGET, radius, space } from '@/theme/tokens';
import {
  Avatar,
  EmptyState,
  Header,
  Icon,
  IconButton,
  ListRow,
  Screen,
  Skeleton,
  Text,
  toast,
  toastError,
  type IconName,
} from '@/ui';
import { useEvent, useRsvp } from '../queries';
import { DeleteFlow } from './delete-flow';
import { REPLY_CHOICES, detailModel, mapsUrl, type DetailModel } from './detail-model';
import { editEvent, firstParam, leave } from './navigation';
import { ScopeSheet, type Scope } from './scope-sheet';
import { useCalendarContext } from './use-calendar-context';
import type { EventModel } from '../event-model';

export function EventScreen() {
  const params = useLocalSearchParams<{ pid?: string | string[]; id?: string | string[]; occ?: string | string[] }>();
  const pid = firstParam(params.pid) ?? '';
  const id = firstParam(params.id) ?? '';
  if (pid === '' || id === '') {
    return (
      <Screen testID="event-unavailable">
        <Header title="Event" onBack={leave} />
        <EmptyState
          icon="calendar"
          title="This event could not be opened"
          text="The link is missing the calendar or the event. Go back and open it again."
        />
      </Screen>
    );
  }
  return <EventPage pid={pid} id={id} occurrenceId={firstParam(params.occ) ?? ''} />;
}

function InfoRow({ icon, children }: { icon: IconName; children: ReactNode }) {
  const { palette } = useTheme();
  return (
    <View style={styles.info}>
      <View style={styles.infoIcon}>
        <Icon name={icon} size={20} color={palette.text2} />
      </View>
      <View style={styles.infoText}>{children}</View>
    </View>
  );
}

function ReplyButton({
  label,
  selected,
  disabled,
  onPress,
}: {
  label: string;
  selected: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const { palette } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[
        styles.reply,
        {
          backgroundColor: selected ? palette.accentSoft : 'transparent',
          borderColor: selected ? palette.accentBorder : palette.border,
          opacity: disabled && !selected ? 0.5 : 1,
        },
      ]}
    >
      <Text variant="bodyMedium" color={selected ? 'accent' : 'text'}>
        {label}
      </Text>
    </Pressable>
  );
}

function ReplyCard({ model, current }: { model: EventModel; current: DetailModel['invitation'] }) {
  const { palette } = useTheme();
  const rsvp = useRsvp();
  if (!current) return null;
  const chosen = rsvp.isPending ? rsvp.variables.reply : current.reply;
  const answer = (choice: (typeof REPLY_CHOICES)[number]): void => {
    rsvp.mutate(
      { model, reply: choice.reply },
      {
        onSuccess: () => {
          toast(choice.done);
          void requestSync('app-edit', ['calendar']);
        },
        onError: (error) => {
          toastError(describeError(error, 'Your reply could not be sent. Try again.'));
        },
      },
    );
  };
  return (
    <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID="rsvp-card">
      <Text variant="heading" accessibilityRole="header">
        Are you going?
      </Text>
      <View style={styles.replies}>
        {REPLY_CHOICES.map((choice) => (
          <ReplyButton
            key={choice.reply}
            label={choice.label}
            selected={chosen === choice.reply}
            disabled={rsvp.isPending}
            onPress={() => {
              answer(choice);
            }}
          />
        ))}
      </View>
    </View>
  );
}

function EventPage({ pid, id, occurrenceId }: { pid: string; id: string; occurrenceId: string }) {
  const { palette } = useTheme();
  const ctx = useCalendarContext();
  const query = useEvent({ pid, id, occurrenceId });
  const model = query.data;
  const [asking, setAsking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const detail = useMemo(() => (model ? detailModel(model, ctx.fmt) : null), [model, ctx.fmt]);

  if (!model || !detail) {
    return (
      <Screen testID="event-screen">
        <Header title="Event" onBack={leave} />
        {query.isError ? (
          <EmptyState
            icon="calendar"
            title="This event could not be opened"
            text="It may have been deleted, or the connection dropped."
            actionLabel="Try again"
            onAction={() => {
              void query.refetch();
            }}
            testID="event-error"
          />
        ) : (
          <View style={styles.loading} accessible accessibilityRole="progressbar" accessibilityLabel="Loading event">
            <Skeleton width="70%" height={28} />
            <Skeleton width="40%" />
            <Skeleton height={120} radius={14} />
          </View>
        )}
      </Screen>
    );
  }

  const calendarName = model.calendarName || ctx.byId.get(model.pid)?.name || '';
  const color = ctx.colorOf(model.pid);
  const edit = (scope: Scope | null): void => {
    setAsking(false);
    editEvent({ pid: model.pid, id: model.id, occurrenceId: scope === 'this' ? model.occurrenceId : '' });
  };

  return (
    <Screen testID="event-screen">
      <Header
        title="Event"
        onBack={leave}
        right={
          <>
            {detail.canEdit ? (
              <IconButton
                icon="edit"
                label="Edit event"
                onPress={() => {
                  if (detail.canScope) setAsking(true);
                  else edit(null);
                }}
                testID="event-edit"
              />
            ) : null}
            {detail.canDelete ? (
              <IconButton
                icon="trash"
                label="Delete event"
                onPress={() => {
                  setDeleting(true);
                }}
                testID="event-delete"
              />
            ) : null}
          </>
        }
      />
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.titleBlock}>
          <Text variant="display" accessibilityRole="header">
            {detail.title}
          </Text>
          {calendarName !== '' ? (
            <View style={styles.calendar} accessible accessibilityLabel={`Calendar: ${calendarName}`}>
              <View style={[styles.dot, { backgroundColor: color }]} />
              <Text variant="label" color="text2">
                {calendarName}
              </Text>
            </View>
          ) : null}
        </View>

        <ReplyCard model={model} current={detail.invitation} />

        <SettingsGroup>
          {[
            <InfoRow key="when" icon="clock">
              {detail.when.map((line, index) => (
                <Text key={line} variant={index === 0 ? 'bodyMedium' : 'body'} color={index === 0 ? 'text' : 'text2'}>
                  {line}
                </Text>
              ))}
            </InfoRow>,
            detail.repeat ? (
              <InfoRow key="repeat" icon="repeat">
                <Text>{detail.repeat}</Text>
              </InfoRow>
            ) : null,
            detail.location !== '' ? (
              <ListRow
                key="location"
                icon="map-pin"
                title={detail.location}
                chevron
                accessibilityHint="Opens in your maps app"
                onPress={() => {
                  Linking.openURL(mapsUrl(detail.location, Platform.OS)).catch(() => {
                    toastError('No maps app could be opened.');
                  });
                }}
                testID="event-location"
              />
            ) : null,
            detail.reminder ? (
              <InfoRow key="reminder" icon="bell">
                <Text>{detail.reminder}</Text>
              </InfoRow>
            ) : null,
          ]}
        </SettingsGroup>

        {detail.guests.length > 0 ? (
          <SettingsGroup title={`Guests (${detail.guests.length})`}>
            {detail.guests.map((guest) => (
              <ListRow
                key={guest.key}
                left={<Avatar name={guest.name} email={guest.email} size={36} />}
                title={guest.name}
                subtitle={guest.detail}
                testID={`guest-${guest.email}`}
              />
            ))}
          </SettingsGroup>
        ) : null}

        {detail.notes !== '' ? (
          <SettingsGroup title="Notes">
            <InfoRow icon="file-text">
              <Text selectable>{detail.notes}</Text>
            </InfoRow>
          </SettingsGroup>
        ) : null}

        {detail.links.length > 0 ? (
          <SettingsGroup title="Web addresses">
            {detail.links.map((url) => (
              <ListRow
                key={url}
                icon="link"
                title={url}
                chevron
                accessibilityHint="Opens in the browser"
                onPress={() => {
                  void openBrowserAsync(url);
                }}
              />
            ))}
          </SettingsGroup>
        ) : null}

        <Text variant="caption" color="muted" style={[styles.footer, { borderTopColor: palette.border }]}>
          {detail.footer}
        </Text>
      </ScrollView>

      <ScopeSheet
        visible={asking}
        title="Edit repeating event"
        onPick={edit}
        onClose={() => {
          setAsking(false);
        }}
      />
      <DeleteFlow
        target={
          deleting
            ? {
                pid: model.pid,
                id: model.id,
                occurrenceId: model.occurrenceId,
                title: detail.title,
                repeating: detail.recurring,
                canScope: detail.canScope,
              }
            : null
        }
        onClose={() => {
          setDeleting(false);
        }}
        onDeleted={leave}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  loading: { gap: space[4], padding: space[4] },
  content: { padding: space[4], gap: space[5], paddingBottom: space[10] },
  titleBlock: { gap: space[2], paddingHorizontal: space[1], paddingTop: space[2] },
  calendar: { flexDirection: 'row', alignItems: 'center', gap: space[2] },
  dot: { width: 10, height: 10, borderRadius: 5 },
  card: { borderRadius: radius.card, borderWidth: StyleSheet.hairlineWidth, padding: space[4], gap: space[3] },
  replies: { flexDirection: 'row', gap: space[2] },
  reply: {
    flex: 1,
    minHeight: MIN_TARGET,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  info: {
    flexDirection: 'row',
    gap: space[3],
    paddingHorizontal: space[4],
    paddingVertical: space[3],
    minHeight: MIN_TARGET + space[2],
  },
  infoIcon: { width: 20, paddingTop: 1 },
  infoText: { flex: 1, gap: 2 },
  footer: { paddingTop: space[3], paddingHorizontal: space[1], borderTopWidth: HAIRLINE },
});
