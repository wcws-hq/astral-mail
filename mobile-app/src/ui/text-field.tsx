import { forwardRef, useState } from 'react';
import { Pressable, StyleSheet, TextInput, View, type TextInputInstance, type TextInputProps } from 'react-native';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, fontFamily, radius, space } from '@/theme/tokens';
import { Icon } from './icon';
import { Text } from './text';

interface TextFieldProps extends Omit<TextInputProps, 'style'> {
  label: string;
  error?: string | undefined;
  hint?: string;
  /** Adds a show/hide control for passwords. */
  revealable?: boolean;
}

export const TextField = forwardRef<TextInputInstance, TextFieldProps>(function TextField(
  { label, error, hint, revealable = false, secureTextEntry, onFocus, onBlur, ...rest },
  ref,
) {
  const { palette } = useTheme();
  const [focused, setFocused] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const hidden = secureTextEntry === true && !revealed;
  const borderColor = error ? palette.danger : focused ? palette.accent : palette.border;
  return (
    <View style={styles.wrap}>
      <Text variant="label" color="text2">
        {label}
      </Text>
      <View style={[styles.field, { backgroundColor: palette.input, borderColor }]}>
        <TextInput
          ref={ref}
          accessibilityLabel={label}
          placeholderTextColor={palette.muted}
          selectionColor={palette.accent}
          secureTextEntry={hidden}
          maxFontSizeMultiplier={1.4}
          {...rest}
          onFocus={(event) => {
            setFocused(true);
            onFocus?.(event);
          }}
          onBlur={(event) => {
            setFocused(false);
            onBlur?.(event);
          }}
          style={[styles.input, { color: palette.text, fontFamily: fontFamily.regular }]}
        />
        {revealable ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={revealed ? 'Hide password' : 'Show password'}
            onPress={() => {
              setRevealed(!revealed);
            }}
            style={styles.reveal}
            hitSlop={4}
          >
            <Icon name={revealed ? 'eye-off' : 'eye'} size={20} color={palette.muted} />
          </Pressable>
        ) : null}
      </View>
      {error ? (
        <Text variant="caption" color="danger" accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : hint ? (
        <Text variant="caption" color="muted">
          {hint}
        </Text>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: { gap: space[1] + 2 },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: MIN_TARGET + 4,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth + 0.5,
    paddingLeft: space[3],
  },
  input: { flex: 1, fontSize: 16, minHeight: MIN_TARGET, paddingVertical: 0 },
  reveal: { width: MIN_TARGET, height: MIN_TARGET, alignItems: 'center', justifyContent: 'center' },
});
