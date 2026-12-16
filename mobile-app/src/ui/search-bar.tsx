import { forwardRef } from 'react';
import {
  Pressable,
  StyleSheet,
  TextInput,
  View,
  type TextInputInstance,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, fontFamily, radius, space } from '@/theme/tokens';
import { Icon } from './icon';

interface SearchBarProps {
  value: string;
  onChangeText: (text: string) => void;
  placeholder?: string;
  onSubmit?: () => void;
  autoFocus?: boolean;
  onFocus?: () => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

export const SearchBar = forwardRef<TextInputInstance, SearchBarProps>(function SearchBar(
  { value, onChangeText, placeholder = 'Search mail', onSubmit, autoFocus, onFocus, style, testID },
  ref,
) {
  const { palette } = useTheme();
  return (
    <View style={[styles.bar, { backgroundColor: palette.surface, borderColor: palette.border }, style]}>
      <Icon name="search" size={18} color={palette.muted} />
      <TextInput
        ref={ref}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={palette.muted}
        returnKeyType="search"
        onSubmitEditing={onSubmit}
        autoFocus={autoFocus}
        onFocus={onFocus}
        autoCapitalize="none"
        autoCorrect={false}
        accessibilityLabel={placeholder}
        selectionColor={palette.accent}
        style={[styles.input, { color: palette.text, fontFamily: fontFamily.regular }]}
        maxFontSizeMultiplier={1.4}
        testID={testID}
      />
      {value !== '' ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Clear search"
          onPress={() => {
            onChangeText('');
          }}
          hitSlop={8}
          style={styles.clear}
        >
          <Icon name="x" size={16} color={palette.muted} />
        </Pressable>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[2],
    minHeight: MIN_TARGET,
    paddingLeft: space[3],
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
  },
  input: { flex: 1, fontSize: 16, minHeight: MIN_TARGET, paddingVertical: 0 },
  clear: { width: MIN_TARGET, height: MIN_TARGET, alignItems: 'center', justifyContent: 'center' },
});
