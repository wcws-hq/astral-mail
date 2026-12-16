import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, fontFamily, radius, space } from '@/theme/tokens';
import { Icon, ListRow, Text } from '@/ui';

/** A row of the form that opens a sheet: its name, the current value in words and a chevron. */
export function ValueRow({
  title,
  value,
  onPress,
  left,
  testID,
}: {
  title: string;
  value: string;
  onPress: () => void;
  left?: ReactNode;
  testID?: string;
}) {
  return (
    <ListRow
      title={title}
      left={left}
      right={
        <Text color="text2" numberOfLines={1} style={styles.value}>
          {value}
        </Text>
      }
      chevron
      onPress={onPress}
      accessibilityHint="Opens choices"
      testID={testID}
    />
  );
}

/** A pill that opens a picker: a date or a time. */
function PickerPill({
  label,
  text,
  onPress,
  testID,
}: {
  label: string;
  text: string;
  onPress: () => void;
  testID?: string;
}) {
  const { palette } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${text}`}
      accessibilityHint="Opens a picker"
      onPress={onPress}
      style={({ pressed }) => [styles.pill, { backgroundColor: pressed ? palette.surface3 : palette.surface2 }]}
      testID={testID}
    >
      <Text>{text}</Text>
    </Pressable>
  );
}

/** Starts and Ends: the name on the left, the date and (unless all day) the time as tappable pills on the right. */
export function DateTimeRow({
  name,
  date,
  time,
  onDate,
  onTime,
  testID,
}: {
  name: string;
  date: string;
  /** Null for an all-day event, which has no time. */
  time: string | null;
  onDate: () => void;
  onTime: () => void;
  testID: string;
}) {
  return (
    <View style={styles.dateRow}>
      <Text style={styles.dateName}>{name}</Text>
      <PickerPill label={`${name} date`} text={date} onPress={onDate} testID={`${testID}-date`} />
      {time === null ? null : (
        <PickerPill label={`${name} time`} text={time} onPress={onTime} testID={`${testID}-time`} />
      )}
    </View>
  );
}

/** A field for several lines of text, drawn like a TextField but starting tall. */
export function NotesField({ value, onChangeText }: { value: string; onChangeText: (value: string) => void }) {
  const { palette } = useTheme();
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.notesWrap}>
      <Text variant="label" color="text2">
        Notes
      </Text>
      <TextInput
        accessibilityLabel="Notes"
        multiline
        value={value}
        onChangeText={onChangeText}
        onFocus={() => {
          setFocused(true);
        }}
        onBlur={() => {
          setFocused(false);
        }}
        selectionColor={palette.accent}
        maxFontSizeMultiplier={1.4}
        textAlignVertical="top"
        style={[
          styles.notes,
          {
            backgroundColor: palette.input,
            borderColor: focused ? palette.accent : palette.border,
            color: palette.text,
            fontFamily: fontFamily.regular,
          },
        ]}
        testID="editor-notes"
      />
    </View>
  );
}

/** Minus and plus around a number, for the repeat interval and count. */
export function Stepper({
  value,
  min,
  max,
  label,
  onChange,
}: {
  value: number;
  min: number;
  max: number;
  label: string;
  onChange: (value: number) => void;
}) {
  const { palette } = useTheme();
  const button = (name: 'Decrease' | 'Increase', enabled: boolean, next: number) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${name} ${label}`}
      accessibilityState={{ disabled: !enabled }}
      disabled={!enabled}
      onPress={() => {
        onChange(next);
      }}
      style={[styles.step, { borderColor: palette.border, opacity: enabled ? 1 : 0.4 }]}
    >
      {name === 'Increase' ? (
        <Icon name="plus" size={18} color={palette.text} />
      ) : (
        <View style={[styles.minus, { backgroundColor: palette.text }]} />
      )}
    </Pressable>
  );
  return (
    <View style={styles.stepper} accessibilityLabel={`${label}: ${value}`}>
      {button('Decrease', value > min, value - 1)}
      <Text variant="bodyMedium" align="center" style={styles.stepValue} accessibilityLiveRegion="polite">
        {value}
      </Text>
      {button('Increase', value < max, value + 1)}
    </View>
  );
}

const styles = StyleSheet.create({
  notesWrap: { gap: space[1] + 2 },
  notes: {
    minHeight: 96,
    fontSize: 16,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth + 0.5,
    paddingHorizontal: space[3],
    paddingVertical: space[3],
  },
  value: { flexShrink: 1, maxWidth: '55%' },
  dateRow: {
    minHeight: MIN_TARGET + space[3],
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[2],
    paddingHorizontal: space[4],
    paddingVertical: space[1],
  },
  dateName: { flex: 1 },
  pill: { minHeight: MIN_TARGET, justifyContent: 'center', paddingHorizontal: space[3], borderRadius: radius.control },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: space[1] },
  step: {
    width: MIN_TARGET,
    height: MIN_TARGET,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  minus: { width: 14, height: 2, borderRadius: 1 },
  stepValue: { minWidth: 36 },
});
