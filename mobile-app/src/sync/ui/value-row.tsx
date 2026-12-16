import * as Clipboard from 'expo-clipboard';
import { Pressable, StyleSheet, View } from 'react-native';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, space } from '@/theme/tokens';
import { IconButton, Text, toast, toastError } from '@/ui';
import type { ValueItem } from './native-model';

/** A value to type into the system's account form. Tapping the row copies it, and so does the button at its end. */
export function ValueRow({ item }: { item: ValueItem }) {
  const { palette } = useTheme();
  const copy = (): void => {
    Clipboard.setStringAsync(item.value).then(
      () => {
        toast(`${item.name} copied`);
      },
      () => {
        toastError(`${item.name} could not be copied.`);
      },
    );
  };
  return (
    <View style={styles.row}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${item.name}: ${item.value}`}
        accessibilityHint="Copies the value"
        onPress={copy}
        style={({ pressed }) => [styles.text, { backgroundColor: pressed ? palette.hover : 'transparent' }]}
        testID={`value-${item.name}`}
      >
        <Text variant="caption" color="muted">
          {item.label}
        </Text>
        <Text>{item.value}</Text>
      </Pressable>
      <IconButton icon="copy" label={`Copy ${item.name}`} onPress={copy} />
    </View>
  );
}

/** A row that explains something and has nothing to copy. */
export function NoteRow({ label, text }: { label: string; text: string }) {
  return (
    <View style={styles.note}>
      <Text variant="caption" color="muted">
        {label}
      </Text>
      <Text>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', paddingRight: space[2] },
  text: {
    flex: 1,
    minHeight: MIN_TARGET + space[2],
    justifyContent: 'center',
    gap: 2,
    paddingHorizontal: space[4],
    paddingVertical: space[2],
  },
  note: { gap: 2, paddingHorizontal: space[4], paddingVertical: space[3] },
});
