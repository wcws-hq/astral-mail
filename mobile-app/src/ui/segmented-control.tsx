import { Pressable, StyleSheet, View } from 'react-native';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, radius, space } from '@/theme/tokens';
import { Text } from './text';

interface Option<T extends string> {
  value: T;
  label: string;
}

interface SegmentedControlProps<T extends string> {
  options: readonly Option<T>[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  testID?: string;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  label,
  testID,
}: SegmentedControlProps<T>) {
  const { palette, scheme } = useTheme();
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={[styles.group, { backgroundColor: palette.surface2, borderColor: palette.border }]}
      testID={testID}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{ checked: selected }}
            onPress={() => {
              onChange(option.value);
            }}
            style={[
              styles.segment,
              selected && {
                backgroundColor: scheme === 'dark' ? palette.surface3 : palette.surface,
                borderColor: palette.border,
              },
            ]}
          >
            <Text variant="label" color={selected ? 'text' : 'text2'}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { flexDirection: 'row', padding: 2, borderRadius: radius.control, borderWidth: StyleSheet.hairlineWidth },
  segment: {
    flex: 1,
    minHeight: MIN_TARGET - 4,
    paddingHorizontal: space[2],
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.control - 2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'transparent',
  },
});
