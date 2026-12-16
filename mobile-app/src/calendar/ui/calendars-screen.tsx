/** The calendars: show or hide each one, rename and recolor your own, create new ones, delete or unsubscribe. */
import { useState, type ReactNode } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { describeError } from '@/core/errors';
import { SettingsGroup } from '@/settings/settings-ui';
import { requestSync } from '@/sync/runner';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, space } from '@/theme/tokens';
import {
  Button,
  Dialog,
  EmptyState,
  Header,
  Icon,
  IconButton,
  Screen,
  Sheet,
  Skeleton,
  Switch,
  Text,
  TextField,
  toast,
  toastError,
} from '@/ui';
import { COLOR_PALETTE, contrastingText, propertiesPayload } from '../calendars';
import { useCalendars, useCreateCalendar, useDeleteCalendar, useToggleCalendar, useUpdateCalendar } from '../queries';
import { HIDDEN_NOTE, calendarSections, formFromCalendar, removedMessage, type CalendarRow } from './calendars-model';
import { leave } from './navigation';
import { usePullRefresh } from './use-pull-refresh';

const SWATCH = 28;

export function CalendarsScreen() {
  const { palette } = useTheme();
  const query = useCalendars();
  const toggle = useToggleCalendar();
  const create = useCreateCalendar();
  const remove = useDeleteCalendar();
  const { refreshing, onRefresh } = usePullRefresh(query.refetch);
  const [editing, setEditing] = useState<CalendarRow | null>(null);
  const [removing, setRemoving] = useState<CalendarRow | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const sections = calendarSections(query.data);

  const closeCreate = (): void => {
    setCreating(false);
    setName('');
  };
  const confirmCreate = (): void => {
    create.mutate(name.trim(), {
      onSuccess: () => {
        toast('Calendar created');
        void requestSync('app-edit', ['calendar']);
        closeCreate();
      },
      onError: (error) => {
        toastError(describeError(error, 'The calendar could not be created. Try again.'));
      },
    });
  };
  const confirmRemove = (): void => {
    if (!removing) return;
    const row = removing;
    remove.mutate(
      { id: row.id, isSubscription: row.calendar.isSubscription },
      {
        onSuccess: () => {
          toast(removedMessage(row));
          void requestSync('app-edit', ['calendar']);
          setRemoving(null);
          setEditing(null);
        },
        onError: (error) => {
          toastError(describeError(error, 'This could not be done. Try again.'));
        },
      },
    );
  };

  let body: ReactNode;
  if (query.isLoading) {
    body = (
      <View style={styles.skeletons} accessible accessibilityRole="progressbar" accessibilityLabel="Loading calendars">
        {[0, 1, 2].map((index) => (
          <Skeleton key={index} height={56} radius={14} />
        ))}
      </View>
    );
  } else if (query.data === undefined) {
    body = (
      <EmptyState
        icon="calendar"
        title="Could not load your calendars"
        text="Check your connection and try again."
        actionLabel="Try again"
        onAction={onRefresh}
        testID="calendars-error"
      />
    );
  } else if (sections.length === 0) {
    body = (
      <EmptyState
        icon="calendar"
        title="No calendars yet"
        text="Create one with the plus button."
        testID="calendars-empty"
      />
    );
  } else {
    body = (
      <>
        {sections.map((section) => (
          <SettingsGroup key={section.key} title={section.title}>
            {section.rows.map((row) => (
              <View key={row.id} style={styles.row}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={row.note ? `${row.name}. ${row.note}` : row.name}
                  accessibilityHint="Opens settings for this calendar"
                  onPress={() => {
                    setEditing(row);
                  }}
                  style={({ pressed }) => [
                    styles.rowMain,
                    { backgroundColor: pressed ? palette.hover : 'transparent' },
                  ]}
                  testID={`calendar-${row.id}`}
                >
                  <View style={[styles.dot, { backgroundColor: row.color }]} />
                  <View style={styles.text}>
                    <Text numberOfLines={2}>{row.name}</Text>
                    {row.note !== '' ? (
                      <Text variant="caption" color="muted" numberOfLines={1}>
                        {row.note}
                      </Text>
                    ) : null}
                  </View>
                </Pressable>
                <Switch
                  label={`Show ${row.name}`}
                  value={row.active}
                  onValueChange={(active) => {
                    toggle.mutate(
                      { id: row.id, active },
                      {
                        onError: (error) => {
                          toastError(describeError(error, 'This calendar could not be changed. Try again.'));
                        },
                      },
                    );
                  }}
                  testID={`toggle-${row.id}`}
                />
              </View>
            ))}
          </SettingsGroup>
        ))}
        <Text variant="caption" color="muted" style={styles.note}>
          {HIDDEN_NOTE}
        </Text>
      </>
    );
  }

  return (
    <Screen testID="calendars-screen">
      <Header
        title="Calendars"
        onBack={leave}
        right={
          <IconButton
            icon="plus"
            label="New calendar"
            onPress={() => {
              setCreating(true);
            }}
            testID="calendars-new"
          />
        }
      />
      <ScrollView
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={palette.text2} />}
        contentContainerStyle={styles.content}
        testID="calendars-list"
      >
        {body}
      </ScrollView>

      <Sheet
        visible={editing !== null}
        onClose={() => {
          setEditing(null);
        }}
        title={editing?.name ?? ''}
        testID="calendar-sheet"
      >
        {editing ? (
          <CalendarEditor
            key={editing.id}
            row={editing}
            onDone={() => {
              setEditing(null);
            }}
            onRemove={() => {
              setRemoving(editing);
            }}
          />
        ) : null}
      </Sheet>
      <Dialog
        visible={removing !== null}
        title={
          removing?.removeLabel === 'Unsubscribe'
            ? `Unsubscribe from ${removing.name}?`
            : `Delete ${removing?.name ?? 'calendar'}?`
        }
        message={
          removing?.removeLabel === 'Unsubscribe'
            ? 'The calendar stays with its owner. You can subscribe again later.'
            : 'The calendar and all of its events are removed. This cannot be undone.'
        }
        confirmLabel={removing?.removeLabel ?? 'Delete calendar'}
        confirmVariant="danger"
        onConfirm={confirmRemove}
        onCancel={() => {
          setRemoving(null);
        }}
        confirmLoading={remove.isPending}
        testID="remove-dialog"
      />
      <Dialog
        visible={creating}
        title="New calendar"
        confirmLabel="Create calendar"
        onConfirm={confirmCreate}
        onCancel={closeCreate}
        confirmDisabled={name.trim() === ''}
        confirmLoading={create.isPending}
        testID="create-dialog"
      >
        <TextField
          label="Name"
          value={name}
          onChangeText={setName}
          autoFocus
          returnKeyType="done"
          onSubmitEditing={() => {
            if (name.trim() !== '') confirmCreate();
          }}
          testID="calendar-name"
        />
      </Dialog>
    </Screen>
  );
}

function CalendarEditor({ row, onDone, onRemove }: { row: CalendarRow; onDone: () => void; onRemove: () => void }) {
  const [name, setName] = useState(row.name);
  const [color, setColor] = useState(row.color);
  const update = useUpdateCalendar();
  const changed = name.trim() !== row.name || color !== row.color;

  const save = (): void => {
    const payload = propertiesPayload(formFromCalendar(row.calendar, { name, color }), row.calendar);
    update.mutate(
      { id: row.id, payload },
      {
        onSuccess: () => {
          toast('Calendar saved');
          void requestSync('app-edit', ['calendar']);
          onDone();
        },
        onError: (error) => {
          toastError(describeError(error, 'The calendar could not be saved. Try again.'));
        },
      },
    );
  };

  return (
    <ScrollView contentContainerStyle={styles.editor} keyboardShouldPersistTaps="handled" style={styles.editorScroll}>
      {row.editable ? (
        <>
          <TextField label="Name" value={name} onChangeText={setName} returnKeyType="done" testID="calendar-rename" />
          <View style={styles.swatches} accessibilityRole="radiogroup" accessibilityLabel="Color">
            {COLOR_PALETTE.map((swatch, index) => {
              const selected = swatch.toUpperCase() === color.toUpperCase();
              return (
                <Pressable
                  key={swatch}
                  accessibilityRole="radio"
                  accessibilityLabel={`Color ${index + 1} of ${COLOR_PALETTE.length}`}
                  accessibilityState={{ checked: selected }}
                  onPress={() => {
                    setColor(swatch.toUpperCase());
                  }}
                  style={styles.swatchTarget}
                  testID={`swatch-${swatch}`}
                >
                  <View style={[styles.swatch, { backgroundColor: swatch }]}>
                    {selected ? <Icon name="check" size={16} color={contrastingText(swatch)} /> : null}
                  </View>
                </Pressable>
              );
            })}
          </View>
          <Button
            label="Save"
            onPress={save}
            disabled={!changed || name.trim() === ''}
            loading={update.isPending}
            testID="calendar-save"
          />
        </>
      ) : (
        <Text color="text2">
          This calendar belongs to someone else. You can only show it, hide it or unsubscribe from it.
        </Text>
      )}
      {row.removeLabel ? (
        <Button label={row.removeLabel} variant="danger" onPress={onRemove} testID="calendar-remove" />
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: space[4], gap: space[5], paddingBottom: space[10] },
  skeletons: { gap: space[3] },
  row: { flexDirection: 'row', alignItems: 'center', paddingRight: space[3], minHeight: MIN_TARGET + space[3] },
  rowMain: {
    flex: 1,
    minHeight: MIN_TARGET + space[3],
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[3],
    paddingHorizontal: space[4],
    paddingVertical: space[2],
  },
  dot: { width: 20, height: 20, borderRadius: 10 },
  text: { flex: 1, gap: 2 },
  note: { paddingHorizontal: space[2] },
  editorScroll: { flexGrow: 0, flexShrink: 1 },
  editor: { gap: space[4], paddingHorizontal: space[4], paddingBottom: space[2] },
  swatches: { flexDirection: 'row', flexWrap: 'wrap', gap: space[1] },
  swatchTarget: { width: MIN_TARGET, height: MIN_TARGET, alignItems: 'center', justifyContent: 'center' },
  swatch: { width: SWATCH, height: SWATCH, borderRadius: SWATCH / 2, alignItems: 'center', justifyContent: 'center' },
});
