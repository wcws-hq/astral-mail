/** A recipient field: address chips, a text input, and contact suggestions under it (web/js/views/mail/recipients.js). */
import { useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import { Pressable, StyleSheet, TextInput, View, type TextInputInstance } from 'react-native';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, fontFamily, radius, space } from '@/theme/tokens';
import { Icon, Text } from '@/ui';
import { searchContacts } from '../api';
import { addRecipients } from '../compose-model';
import { parseAddress, isValidEmail } from '../messages';
import { MIN_SEARCH_LENGTH } from '../query';
import { FieldRow } from './field-row';
import { SEARCH_DELAY_MS, suggestionsFrom, type Suggestion } from './recipients';

export interface RecipientFieldHandle {
  /** Turns the typed text into chips. False (and an error under the field) when it is not an address. */
  commit: () => boolean;
}

interface RecipientFieldProps {
  label: string;
  list: string[];
  onChange: (list: string[]) => void;
  autoFocus?: boolean;
  placeholder?: string;
  trailing?: ReactNode;
  ref?: Ref<RecipientFieldHandle>;
  testID?: string;
}

interface Found {
  query: string;
  items: Suggestion[];
}

/** Contact suggestions for what is typed: asked 250 ms after the last key, cancelled when the text changes. */
function useSuggestions(text: string, list: string[]): Suggestion[] {
  const [found, setFound] = useState<Found>({ query: '', items: [] });
  useEffect(() => {
    const query = text.trim();
    if (query.length < MIN_SEARCH_LENGTH || query.includes('<')) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      searchContacts(query, controller.signal).then(
        (answer) => {
          setFound({ query, items: suggestionsFrom(answer) });
        },
        () => {
          // Suggestions are a convenience: a failed or cancelled search just shows none.
        },
      );
    }, SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [text]);
  if (found.query !== text.trim()) return [];
  const taken = list.map((entry) => parseAddress(entry).email.toLowerCase());
  return found.items.filter((item) => !taken.includes(item.email.toLowerCase()));
}

export function RecipientField({
  label,
  list,
  onChange,
  autoFocus = false,
  placeholder,
  trailing,
  ref,
  testID,
}: RecipientFieldProps) {
  const { palette } = useTheme();
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const input = useRef<TextInputInstance>(null);
  const suggestions = useSuggestions(text, list);

  const commit = (value: string): boolean => {
    if (value.trim() === '') return true;
    const result = addRecipients(list, value);
    if (result.list.length !== list.length) onChange(result.list);
    if (result.invalid.length > 0) {
      setError(`"${result.invalid[0] ?? value}" is not a valid e-mail address.`);
      setText(result.invalid.join(', '));
      return false;
    }
    setError('');
    setText('');
    return true;
  };

  useImperativeHandle(ref, () => ({ commit: () => commit(text) }));

  const change = (next: string): void => {
    setError('');
    // A comma, a semicolon or a line break ends an address (typed or pasted).
    if (/[,;\n]/.test(next)) {
      commit(next.replace(/\n/g, ','));
      return;
    }
    // A space after a complete address ends it too.
    if (/\s$/.test(next) && isValidEmail(parseAddress(next.trim()).email)) {
      commit(next.trim());
      return;
    }
    setText(next);
  };

  const pick = (suggestion: Suggestion): void => {
    commit(suggestion.text);
    input.current?.focus();
  };

  const remove = (index: number): void => {
    onChange(list.filter((_entry, at) => at !== index));
    input.current?.focus();
  };

  return (
    <View testID={testID}>
      <FieldRow label={label} trailing={trailing}>
        <View style={styles.chips}>
          {list.map((entry, index) => {
            const address = parseAddress(entry);
            const shown = address.name || address.email;
            return (
              <Pressable
                key={`${entry}-${index}`}
                accessibilityRole="button"
                accessibilityLabel={`Remove ${shown}`}
                accessibilityHint={address.name ? address.email : undefined}
                onPress={() => {
                  remove(index);
                }}
                hitSlop={6}
                style={styles.chipTarget}
              >
                <View style={[styles.chip, { borderColor: palette.border, backgroundColor: palette.surface2 }]}>
                  <Text variant="label" numberOfLines={1} style={styles.chipText}>
                    {shown}
                  </Text>
                  <Icon name="x" size={14} color={palette.text2} />
                </View>
              </Pressable>
            );
          })}
          <TextInput
            ref={input}
            accessibilityLabel={label}
            value={text}
            onChangeText={change}
            onBlur={() => {
              commit(text);
            }}
            onSubmitEditing={() => {
              commit(text);
            }}
            onKeyPress={(event) => {
              if (event.nativeEvent.key === 'Backspace' && text === '' && list.length > 0) onChange(list.slice(0, -1));
            }}
            autoFocus={autoFocus}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="off"
            keyboardType="email-address"
            returnKeyType="done"
            submitBehavior="submit"
            placeholder={placeholder}
            placeholderTextColor={palette.muted}
            selectionColor={palette.accent}
            maxFontSizeMultiplier={1.4}
            style={[styles.input, { color: palette.text, fontFamily: fontFamily.regular }]}
          />
        </View>
      </FieldRow>
      {error ? (
        <Text variant="caption" color="danger" style={styles.error} accessibilityRole="alert">
          {error}
        </Text>
      ) : null}
      {suggestions.length > 0 ? (
        <View
          accessibilityLabel={`${label} suggestions`}
          accessibilityLiveRegion="polite"
          style={[styles.suggestions, { backgroundColor: palette.surface, borderColor: palette.border }]}
        >
          {suggestions.map((item) => (
            <Pressable
              key={item.email}
              accessibilityRole="button"
              accessibilityLabel={item.name ? `${item.name}, ${item.email}` : item.email}
              accessibilityHint={`Adds this address to ${label}`}
              onPress={() => {
                pick(item);
              }}
              style={({ pressed }) => [styles.suggestion, pressed && { backgroundColor: palette.hover }]}
            >
              <Text numberOfLines={1}>{item.name || item.email}</Text>
              {item.name ? (
                <Text variant="caption" color="muted" numberOfLines={1}>
                  {item.email}
                </Text>
              ) : null}
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: space[1], paddingVertical: space[1] },
  chipTarget: { minHeight: 40, justifyContent: 'center' },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[1] + 2,
    height: 30,
    maxWidth: 240,
    paddingHorizontal: space[3],
    borderRadius: radius.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
  chipText: { flexShrink: 1 },
  input: { flexGrow: 1, minWidth: 120, minHeight: 40, fontSize: 16, paddingVertical: 0 },
  error: { paddingHorizontal: space[4], paddingVertical: space[1] },
  suggestions: {
    marginHorizontal: space[4],
    marginVertical: space[1],
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  suggestion: {
    minHeight: MIN_TARGET,
    justifyContent: 'center',
    paddingHorizontal: space[3],
    paddingVertical: space[2],
  },
});
