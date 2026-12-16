/** The event editor, opened as a modal: new events from a day and time, existing events by calendar, id and occurrence. */
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useReducer, useState } from 'react';
import { BackHandler, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { describeError } from '@/core/errors';
import { GroupBody, SettingsGroup } from '@/settings/settings-ui';
import { requestSync } from '@/sync/runner';
import { MIN_TARGET, space } from '@/theme/tokens';
import {
  Dialog,
  EmptyState,
  Header,
  ListRow,
  Screen,
  SegmentedControl,
  Skeleton,
  Switch,
  Text,
  TextField,
  toast,
  toastError,
} from '@/ui';
import { defaultCalendarId, type CalendarGroups } from '../calendars';
import {
  ALARM_PRESETS,
  CLASSIFICATION_OPTIONS,
  conflictFrom,
  presetOfAlarm,
  validateModel,
  type EventModel,
  type SaveConflict,
} from '../event-model';
import { describeRepeat } from '../recurrence';
import { useCalendars, useEvent, useSaveEvent } from '../queries';
import { ChoiceSheet } from './choice-sheet';
import { DeleteFlow } from './delete-flow';
import { isRecurring } from './detail-model';
import {
  calendarChoices,
  conflictCopy,
  editorReducer,
  firstProblem,
  isDirty,
  organizerNote,
  otherProblem,
  parseGuests,
  reminderLabel,
  rowDate,
  rowTime,
  seedEvent,
  startState,
} from './editor-model';
import { DateTimeRow, NotesField, ValueRow } from './editor-rows';
import { GuestField } from './guest-field';
import { firstParam, leave } from './navigation';
import { pickedDay, pickedTime, pickerValue } from './picker-model';
import { PickerSheet } from './picker-sheet';
import { RepeatSheet } from './repeat-sheet';
import { useCalendarContext, type CalendarContext } from './use-calendar-context';

type Sheet = 'calendar' | 'repeat' | 'reminder' | null;
interface PickerTarget {
  field: 'start' | 'end';
  mode: 'date' | 'time';
}

const BUSY_OPTIONS = [
  { value: 'busy', label: 'Busy' },
  { value: 'free', label: 'Free' },
] as const;

const REMINDER_CHOICES = ALARM_PRESETS.map((item) => ({ value: item.id, label: item.label }));
const PRIVACY_OPTIONS: { value: string; label: string }[] = CLASSIFICATION_OPTIONS.map((item) => ({
  value: item.value,
  label: item.label,
}));

export function EditorScreen() {
  const params = useLocalSearchParams<{
    pid?: string | string[];
    id?: string | string[];
    occ?: string | string[];
    day?: string | string[];
    time?: string | string[];
    allDay?: string | string[];
  }>();
  const pid = firstParam(params.pid) ?? '';
  const id = firstParam(params.id) ?? '';
  if (pid !== '' && id !== '') return <ExistingEditor pid={pid} id={id} occurrenceId={firstParam(params.occ) ?? ''} />;
  return <NewEditor day={firstParam(params.day)} time={firstParam(params.time)} allDay={firstParam(params.allDay)} />;
}

/** The header of the editor: Cancel, the title, and Save once the form is there. */
function EditorHeader({
  title,
  onCancel,
  onSave,
  saveDisabled = true,
}: {
  title: string;
  onCancel: () => void;
  onSave?: () => void;
  saveDisabled?: boolean;
}) {
  return (
    <Header
      left={
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Cancel"
          onPress={onCancel}
          style={styles.headerButton}
          testID="editor-cancel"
        >
          <Text variant="bodyMedium">Cancel</Text>
        </Pressable>
      }
      right={
        onSave ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Save"
            accessibilityState={{ disabled: saveDisabled }}
            disabled={saveDisabled}
            onPress={onSave}
            style={[styles.headerButton, { opacity: saveDisabled ? 0.4 : 1 }]}
            testID="editor-save"
          >
            <Text variant="bodyMedium" color="accent">
              Save
            </Text>
          </Pressable>
        ) : (
          <View style={styles.headerButton} />
        )
      }
    >
      <Text variant="heading" align="center" numberOfLines={1} accessibilityRole="header" style={styles.headerTitle}>
        {title}
      </Text>
    </Header>
  );
}

function Waiting({ title, failed, onRetry }: { title: string; failed: boolean; onRetry: () => void }) {
  return (
    <Screen testID="editor-waiting">
      <EditorHeader title={title} onCancel={leave} />
      {failed ? (
        <EmptyState
          icon="calendar"
          title="The event could not be opened"
          text="It may have been deleted, or the connection dropped."
          actionLabel="Try again"
          onAction={onRetry}
          testID="editor-error"
        />
      ) : (
        <View style={styles.loading} accessible accessibilityRole="progressbar" accessibilityLabel="Loading event">
          <Skeleton height={56} radius={14} />
          <Skeleton height={168} radius={14} />
        </View>
      )}
    </Screen>
  );
}

function ExistingEditor({ pid, id, occurrenceId }: { pid: string; id: string; occurrenceId: string }) {
  const ctx = useCalendarContext();
  const query = useEvent({ pid, id, occurrenceId });
  if (!query.data) {
    return (
      <Waiting
        title="Edit event"
        failed={query.isError}
        onRetry={() => {
          void query.refetch();
        }}
      />
    );
  }
  return <EditorForm initial={query.data} ctx={ctx} />;
}

function NewEditor({
  day,
  time,
  allDay,
}: {
  day: string | undefined;
  time: string | undefined;
  allDay: string | undefined;
}) {
  const ctx = useCalendarContext();
  const calendars = useCalendars();
  if (!ctx.groups) {
    return (
      <Waiting
        title="New event"
        failed={calendars.isError}
        onRetry={() => {
          void calendars.refetch();
        }}
      />
    );
  }
  return <NewEventForm ctx={ctx} groups={ctx.groups} day={day} time={time} allDay={allDay} />;
}

function NewEventForm({
  ctx,
  groups,
  day,
  time,
  allDay,
}: {
  ctx: CalendarContext;
  groups: CalendarGroups;
  day: string | undefined;
  time: string | undefined;
  allDay: string | undefined;
}) {
  const { settings } = ctx;
  const [initial] = useState(() =>
    seedEvent({
      pid: defaultCalendarId(groups, settings.defaultCalendarPreference),
      day,
      time,
      allDay,
      today: ctx.today,
      nowMinute: ctx.nowMinute,
      dayStart: settings.dayStart,
      defaults: settings.defaults,
    }),
  );
  return <EditorForm initial={initial} ctx={ctx} />;
}

function EditorForm({ initial, ctx }: { initial: EventModel; ctx: CalendarContext }) {
  const { settings, fmt, today, groups } = ctx;
  const [state, dispatch] = useReducer(editorReducer, initial, startState);
  const { model } = state;
  const save = useSaveEvent();
  const [sheet, setSheet] = useState<Sheet>(null);
  const [picker, setPicker] = useState<PickerTarget | null>(null);
  const [conflict, setConflict] = useState<{ conflict: SaveConflict; model: EventModel } | null>(null);
  const [asking, setAsking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [touched, setTouched] = useState(false);
  const [guestText, setGuestText] = useState('');

  const errors = validateModel(model);
  const dirty = isDirty(state) || guestText.trim() !== '';
  const recurring = isRecurring(model);

  const close = (): void => {
    if (dirty) setAsking(true);
    else leave();
  };
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (dirty) setAsking(true);
      else leave();
      return true;
    });
    return () => {
      subscription.remove();
    };
  }, [dirty]);

  const submit = (target: EventModel, ignoreConflicts: boolean): void => {
    save.mutate(
      { model: target, ignoreConflicts },
      {
        onSuccess: () => {
          setConflict(null);
          toast('Event saved');
          void requestSync('app-edit', ['calendar']);
          leave();
        },
        onError: (error) => {
          const found = conflictFrom(error);
          if (found) setConflict({ conflict: found, model: target });
          else toastError(describeError(error, 'The event could not be saved. Try again.'));
        },
      },
    );
  };
  const onSave = (): void => {
    let target = model;
    if (guestText.trim() !== '') {
      const pending = parseGuests(guestText);
      if (pending.invalid.length > 0) {
        toastError(`"${pending.invalid.join(', ')}" is not a valid email address.`);
        return;
      }
      const action = { type: 'add-guests', guests: pending.guests } as const;
      target = editorReducer(state, action).model;
      dispatch(action);
      setGuestText('');
    }
    submit(target, false);
  };

  const changePicked = (picked: Date): void => {
    if (!picker) return;
    const patch = picker.mode === 'date' ? { date: pickedDay(picked) } : { time: pickedTime(picked) };
    dispatch({ type: picker.field, ...patch });
  };
  const pickerDay = picker?.field === 'end' ? model.endDate : model.startDate;
  const pickerClock = picker?.field === 'end' ? model.endTime : model.startTime;
  const calendar = calendarChoices(groups, model.calendar).find((item) => item.id === model.calendar);
  const conflictWords = conflict ? conflictCopy(conflict.conflict) : null;
  const problem = otherProblem(errors);
  const reminderPreset = presetOfAlarm(model.alarm);

  return (
    <Screen testID="editor-screen">
      <Stack.Screen options={{ gestureEnabled: !dirty }} />
      <EditorHeader
        title={model.isNew ? 'New event' : 'Edit event'}
        onCancel={close}
        onSave={onSave}
        saveDisabled={save.isPending || firstProblem(errors) !== null}
      />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.fill}>
        <ScrollView
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          testID="editor-form"
        >
          {model.occurrenceId !== '' ? (
            <Text variant="caption" color="muted" style={styles.note}>
              You are changing only this event. The rest of the series stays as it is.
            </Text>
          ) : null}

          <SettingsGroup>
            <GroupBody>
              <TextField
                label="Title"
                value={model.summary}
                onChangeText={(value) => {
                  dispatch({ type: 'text', field: 'summary', value });
                }}
                onBlur={() => {
                  setTouched(true);
                }}
                error={touched ? errors.summary : undefined}
                autoFocus={model.isNew}
                returnKeyType="next"
                testID="editor-title"
              />
              <TextField
                label="Location"
                value={model.location}
                onChangeText={(value) => {
                  dispatch({ type: 'text', field: 'location', value });
                }}
                returnKeyType="done"
                testID="editor-location"
              />
            </GroupBody>
          </SettingsGroup>

          <SettingsGroup>
            <ValueRow
              title="Calendar"
              value={calendar?.name ?? model.calendarName}
              left={calendar ? <View style={[styles.dot, { backgroundColor: calendar.color }]} /> : undefined}
              onPress={() => {
                setSheet('calendar');
              }}
              testID="editor-calendar"
            />
            <ListRow
              title="All-day"
              right={
                <Switch
                  label="All-day"
                  value={model.isAllDay}
                  onValueChange={(value) => {
                    dispatch({ type: 'all-day', value, defaults: settings.defaults });
                  }}
                  testID="editor-all-day"
                />
              }
            />
            <DateTimeRow
              name="Starts"
              date={rowDate(model.startDate, today, fmt)}
              time={model.isAllDay ? null : rowTime(model.startDate, model.startTime, fmt)}
              onDate={() => {
                setPicker({ field: 'start', mode: 'date' });
              }}
              onTime={() => {
                setPicker({ field: 'start', mode: 'time' });
              }}
              testID="editor-start"
            />
            <DateTimeRow
              name="Ends"
              date={rowDate(model.endDate, today, fmt)}
              time={model.isAllDay ? null : rowTime(model.endDate, model.endTime, fmt)}
              onDate={() => {
                setPicker({ field: 'end', mode: 'date' });
              }}
              onTime={() => {
                setPicker({ field: 'end', mode: 'time' });
              }}
              testID="editor-end"
            />
            {errors.dates ? (
              <GroupBody>
                <Text variant="caption" color="danger" accessibilityLiveRegion="polite" testID="editor-dates-error">
                  {errors.dates}
                </Text>
              </GroupBody>
            ) : null}
            {model.occurrenceId === '' ? (
              <ValueRow
                title="Repeat"
                value={describeRepeat(model.repeat)}
                onPress={() => {
                  setSheet('repeat');
                }}
                testID="editor-repeat"
              />
            ) : null}
            {errors.repeat ? (
              <GroupBody>
                <Text variant="caption" color="danger" accessibilityLiveRegion="polite">
                  {errors.repeat}
                </Text>
              </GroupBody>
            ) : null}
            <ValueRow
              title="Reminder"
              value={reminderLabel(model.alarm)}
              onPress={() => {
                setSheet('reminder');
              }}
              testID="editor-reminder"
            />
          </SettingsGroup>

          <SettingsGroup>
            <GroupBody>
              <GuestField
                guests={model.attendees}
                text={guestText}
                onText={setGuestText}
                onAdd={(guests) => {
                  dispatch({ type: 'add-guests', guests });
                }}
                onRemove={(email) => {
                  dispatch({ type: 'remove-guest', email });
                }}
                note={organizerNote(model)}
              />
            </GroupBody>
          </SettingsGroup>

          <SettingsGroup>
            <GroupBody>
              <NotesField
                value={model.comment}
                onChangeText={(value) => {
                  dispatch({ type: 'text', field: 'comment', value });
                }}
              />
            </GroupBody>
          </SettingsGroup>

          <SettingsGroup title="More">
            <GroupBody>
              <Text variant="label" color="text2">
                Show as
              </Text>
              <SegmentedControl
                options={BUSY_OPTIONS}
                value={model.isTransparent ? 'free' : 'busy'}
                onChange={(value) => {
                  dispatch({ type: 'busy', transparent: value === 'free' });
                }}
                label="Show as"
              />
            </GroupBody>
            <GroupBody>
              <Text variant="label" color="text2">
                Privacy
              </Text>
              <SegmentedControl
                options={PRIVACY_OPTIONS}
                value={model.classification}
                onChange={(value) => {
                  dispatch({ type: 'privacy', value });
                }}
                label="Privacy"
              />
            </GroupBody>
          </SettingsGroup>
          {problem ? (
            <Text variant="caption" color="danger" accessibilityLiveRegion="polite" style={styles.note}>
              {problem}
            </Text>
          ) : null}

          {!model.isNew && model.isErasable ? (
            <SettingsGroup>
              <ListRow
                title="Delete event"
                icon="trash"
                destructive
                onPress={() => {
                  setDeleting(true);
                }}
                testID="editor-delete"
              />
            </SettingsGroup>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>

      <ChoiceSheet
        visible={sheet === 'calendar'}
        title="Calendar"
        options={calendarChoices(groups, model.calendar).map((item) => ({
          value: item.id,
          label: item.name,
          color: item.color,
        }))}
        value={model.calendar}
        onPick={(id) => {
          dispatch({ type: 'calendar', id });
          setSheet(null);
        }}
        onClose={() => {
          setSheet(null);
        }}
        testID="calendar-choices"
      />
      <RepeatSheet
        visible={sheet === 'repeat'}
        repeat={model.repeat}
        startDate={model.startDate}
        endDate={model.endDate}
        firstDay={settings.firstDay}
        fmt={fmt}
        onPick={(repeat) => {
          dispatch({ type: 'repeat', repeat });
          setSheet(null);
        }}
        onClose={() => {
          setSheet(null);
        }}
      />
      <ChoiceSheet
        visible={sheet === 'reminder'}
        title="Reminder"
        options={REMINDER_CHOICES}
        value={reminderPreset === 'custom' ? null : reminderPreset}
        onPick={(preset) => {
          dispatch({ type: 'reminder', preset });
          setSheet(null);
        }}
        onClose={() => {
          setSheet(null);
        }}
        testID="reminder-choices"
      />
      <PickerSheet
        visible={picker !== null}
        mode={picker?.mode ?? 'date'}
        title={`${picker?.field === 'end' ? 'End' : 'Start'} ${picker?.mode === 'time' ? 'time' : 'date'}`}
        value={pickerValue(pickerDay, pickerClock)}
        onChange={changePicked}
        onClose={() => {
          setPicker(null);
        }}
      />
      <Dialog
        visible={asking}
        title="Discard changes?"
        message="What you changed in this event will be lost."
        confirmLabel="Discard"
        confirmVariant="danger"
        cancelLabel="Keep editing"
        onConfirm={() => {
          setAsking(false);
          leave();
        }}
        onCancel={() => {
          setAsking(false);
        }}
        testID="discard-dialog"
      />
      <Dialog
        visible={conflictWords !== null}
        title={conflictWords?.title ?? ''}
        message={conflictWords?.message ?? ''}
        confirmLabel="Save anyway"
        onConfirm={() => {
          if (conflict) submit(conflict.model, true);
        }}
        onCancel={() => {
          setConflict(null);
        }}
        confirmLoading={save.isPending}
        testID="conflict-dialog"
      />
      <DeleteFlow
        target={
          deleting
            ? {
                pid: model.pid,
                id: model.id,
                occurrenceId: model.occurrenceId,
                title: model.summary.trim() === '' ? 'event' : model.summary,
                repeating: recurring,
                canScope: recurring && model.occurrenceId !== '',
              }
            : null
        }
        onClose={() => {
          setDeleting(false);
        }}
        onDeleted={() => {
          router.dismissTo('/calendar');
        }}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  loading: { gap: space[4], padding: space[4] },
  content: { padding: space[4], gap: space[5], paddingBottom: space[10] },
  note: { paddingHorizontal: space[2] },
  headerButton: { minHeight: MIN_TARGET, minWidth: 72, justifyContent: 'center', paddingHorizontal: space[2] },
  headerTitle: { flex: 1 },
  dot: { width: 20, height: 20, borderRadius: 10 },
});
