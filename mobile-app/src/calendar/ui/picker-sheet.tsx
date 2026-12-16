/** A date or time picker. iOS shows the spinner in a sheet; Android opens its own dialog. Values are wall-clock Dates in UTC, see picker-model.ts. */
import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { useEffect, useRef } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { useTheme } from '@/theme/provider';
import { space } from '@/theme/tokens';
import { Button, Sheet } from '@/ui';

const MINUTE_STEP = 5;

interface PickerSheetProps {
  visible: boolean;
  mode: 'date' | 'time';
  title: string;
  value: Date;
  onChange: (value: Date) => void;
  onClose: () => void;
}

export function PickerSheet({ visible, mode, title, value, onChange, onClose }: PickerSheetProps) {
  const { palette, scheme } = useTheme();

  // Android's dialog is opened imperatively when the sheet is asked for; it reports back once, then closes.
  const latest = useRef({ value, onChange, onClose });
  useEffect(() => {
    latest.current = { value, onChange, onClose };
  });
  useEffect(() => {
    if (Platform.OS !== 'android' || !visible) return;
    DateTimePickerAndroid.open({
      value: latest.current.value,
      mode,
      timeZoneName: 'UTC',
      onValueChange: (_event, picked) => {
        latest.current.onChange(picked);
        latest.current.onClose();
      },
      onDismiss: () => {
        latest.current.onClose();
      },
    });
  }, [visible, mode]);

  if (Platform.OS === 'android') return null;
  return (
    <Sheet visible={visible} onClose={onClose} title={title} testID="picker-sheet">
      <View style={styles.body}>
        <DateTimePicker
          value={value}
          mode={mode}
          display="spinner"
          timeZoneName="UTC"
          themeVariant={scheme}
          textColor={palette.text}
          minuteInterval={MINUTE_STEP}
          onValueChange={(_event, picked) => {
            onChange(picked);
          }}
          testID="picker"
        />
        <Button label="Done" onPress={onClose} />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: space[3], paddingHorizontal: space[4] },
});
