import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, radius, space } from '@/theme/tokens';
import { Button, Icon, ListRow, SegmentedControl, Sheet, Text } from '@/ui';
import { WEEKDAY_CODES, isoDay, parseDay } from '../dates';
import type { CalendarFormat } from '../format';
import {
  REPEAT_PRESETS,
  WEEKDAY_NAMES,
  describeRepeat,
  presetOfRepeat,
  repeatFromPreset,
  validateRepeat,
  type RepeatModel,
} from '../recurrence';
import { Stepper } from './editor-rows';
import { PickerSheet } from './picker-sheet';
import { pickedDay, pickerValue } from './picker-model';
import {
  MAX_COUNT,
  MAX_INTERVAL,
  MONTH_MODE_OPTIONS,
  REPEAT_END_OPTIONS,
  REPEAT_UNITS,
  setCount,
  setEnd,
  setEvery,
  setMonthMode,
  setUnit,
  startCustom,
  toggleWeekday,
  type RepeatUnit,
} from './repeat-model';

const WEEK = 7;

interface RepeatSheetProps {
  visible: boolean;
  repeat: RepeatModel;
  /** "YYYY-MM-DD" of the event's first and last day. */
  startDate: string;
  endDate: string;
  firstDay: number;
  fmt: CalendarFormat;
  onPick: (repeat: RepeatModel) => void;
  onClose: () => void;
}

/** The repeat choices: the common rules in one tap, and Custom for the full editor, all inside one sheet. */
export function RepeatSheet({ visible, onClose, ...body }: RepeatSheetProps) {
  return (
    <Sheet visible={visible} onClose={onClose} title="Repeat" testID="repeat-sheet">
      <RepeatBody {...body} onClose={onClose} />
    </Sheet>
  );
}

function RepeatBody({ repeat, startDate, endDate, firstDay, fmt, onPick, onClose }: Omit<RepeatSheetProps, 'visible'>) {
  const { palette } = useTheme();
  const startDay = parseDay(startDate) ?? new Date(0);
  const [custom, setCustom] = useState(false);
  const [draft, setDraft] = useState(() => startCustom(repeat, startDay));
  const [picking, setPicking] = useState(false);

  if (!custom) {
    const current = presetOfRepeat(repeat);
    return (
      <ScrollView style={styles.scroll}>
        {REPEAT_PRESETS.map((preset) => (
          <ListRow
            key={preset.id}
            title={preset.label}
            selected={current === preset.id}
            right={current === preset.id ? <Icon name="check" size={18} color={palette.accent} /> : undefined}
            onPress={() => {
              onPick(repeatFromPreset(preset.id));
            }}
          />
        ))}
        <ListRow
          title="Custom"
          subtitle={current === 'custom' ? describeRepeat(repeat) : undefined}
          selected={current === 'custom'}
          chevron
          onPress={() => {
            setCustom(true);
          }}
          testID="repeat-custom"
        />
      </ScrollView>
    );
  }

  const problem = validateRepeat(draft, endDate)[0];
  const unit = REPEAT_UNITS.find((item) => item.value === draft.frequency);
  const weekdays = Array.from({ length: WEEK }, (_, index) => (firstDay + index) % WEEK);
  const until = parseDay(draft.until);

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
      <View style={styles.block}>
        <Text variant="label" color="muted">
          Every
        </Text>
        <View style={styles.line}>
          <Stepper
            value={draft.interval}
            min={1}
            max={MAX_INTERVAL}
            label={unit ? `number of ${unit.noun}s` : 'interval'}
            onChange={(value) => {
              setDraft(setEvery(draft, value));
            }}
          />
        </View>
        <SegmentedControl
          options={REPEAT_UNITS}
          value={unit?.value ?? 'weekly'}
          onChange={(value: RepeatUnit) => {
            setDraft(setUnit(draft, value, startDay));
          }}
          label="Repeat unit"
        />
      </View>

      {draft.frequency === 'weekly' ? (
        <View style={styles.block}>
          <Text variant="label" color="muted">
            On
          </Text>
          <View style={styles.weekdays}>
            {weekdays.map((weekday) => {
              const code = WEEKDAY_CODES[weekday] ?? 'MO';
              const name = WEEKDAY_NAMES[weekday] ?? code;
              const selected = draft.days.includes(code);
              return (
                <Pressable
                  key={code}
                  accessibilityRole="button"
                  accessibilityLabel={name}
                  accessibilityState={{ selected }}
                  onPress={() => {
                    setDraft(toggleWeekday(draft, code));
                  }}
                  style={[
                    styles.weekday,
                    {
                      backgroundColor: selected ? palette.accentSoft : 'transparent',
                      borderColor: selected ? palette.accentBorder : palette.border,
                    },
                  ]}
                >
                  <Text variant="bodyMedium" color={selected ? 'accent' : 'text2'}>
                    {name.slice(0, 1)}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}

      {draft.frequency === 'monthly' ? (
        <View style={styles.block}>
          <Text variant="label" color="muted">
            Each month on
          </Text>
          <SegmentedControl
            options={MONTH_MODE_OPTIONS}
            value={draft.monthMode === 'byday' ? 'byday' : 'same'}
            onChange={(mode) => {
              setDraft(setMonthMode(draft, mode, startDay));
            }}
            label="How a month repeats"
          />
        </View>
      ) : null}

      <View style={styles.block}>
        <Text variant="label" color="muted">
          Ends
        </Text>
        <SegmentedControl
          options={REPEAT_END_OPTIONS}
          value={draft.end}
          onChange={(end) => {
            setDraft(setEnd(draft, end, startDay));
          }}
          label="When the repeat ends"
        />
        {draft.end === 'count' ? (
          <View style={styles.line}>
            <Stepper
              value={draft.count}
              min={1}
              max={MAX_COUNT}
              label="number of times"
              onChange={(value) => {
                setDraft(setCount(draft, value));
              }}
            />
            <Text color="text2">{draft.count === 1 ? 'time' : 'times'}</Text>
          </View>
        ) : null}
        {draft.end === 'until' ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Last day, ${until ? fmt.shortDate(until) : 'not set'}`}
            accessibilityHint="Opens a date picker"
            onPress={() => {
              setPicking(true);
            }}
            style={[styles.until, { backgroundColor: palette.surface2 }]}
            testID="repeat-until"
          >
            <Text>{until ? fmt.shortDate(until) : 'Pick a date'}</Text>
          </Pressable>
        ) : null}
      </View>

      <Text color={problem ? 'danger' : 'text2'} variant="caption" accessibilityLiveRegion="polite">
        {problem ?? describeRepeat(draft)}
      </Text>
      <View style={styles.actions}>
        <Button label="Cancel" variant="ghost" onPress={onClose} />
        <Button
          label="Done"
          disabled={problem !== undefined}
          onPress={() => {
            onPick(draft);
          }}
          testID="repeat-done"
        />
      </View>
      <PickerSheet
        visible={picking}
        mode="date"
        title="Last day"
        value={pickerValue(draft.until === '' ? isoDay(startDay) : draft.until, '00:00')}
        onChange={(value) => {
          setDraft({ ...draft, until: pickedDay(value) });
        }}
        onClose={() => {
          setPicking(false);
        }}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0, flexShrink: 1 },
  body: { gap: space[5], paddingHorizontal: space[4], paddingBottom: space[2] },
  block: { gap: space[2] },
  line: { flexDirection: 'row', alignItems: 'center', gap: space[3] },
  weekdays: { flexDirection: 'row', gap: space[1] },
  weekday: {
    flex: 1,
    minHeight: MIN_TARGET,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  until: {
    minHeight: MIN_TARGET,
    alignSelf: 'flex-start',
    justifyContent: 'center',
    paddingHorizontal: space[3],
    borderRadius: radius.control,
  },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: space[2] },
});
