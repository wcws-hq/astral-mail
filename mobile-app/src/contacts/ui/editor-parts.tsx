/** The repeatable and special fields of the contact editor: typed rows, addresses, birthday, categories. */
import DateTimePicker, { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { useState, type ReactNode } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  View,
  type KeyboardTypeOptions,
  type TextInputProps,
} from 'react-native';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, fontFamily, radius, space } from '@/theme/tokens';
import { Button, Chip, Icon, IconButton, Sheet, Text, TextField } from '@/ui';
import { typeLabel, type Address, type AddressField } from '../card-form';
import { parseCategories, type Typed } from '../cards';
import { TYPE_CHOICES, birthdayToDate, dateToBirthday, type TypedKind } from './editor-model';
import { formatBirthday } from './detail-model';
import { OptionSheet } from './option-sheet';

/** A titled block of fields. */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Text variant="label" color="muted" accessibilityRole="header" style={styles.sectionTitle}>
        {title}
      </Text>
      {children}
    </View>
  );
}

/** A quiet text button with a plus, under a group of rows. */
export function AddButton({ label, onPress, testID }: { label: string; onPress: () => void; testID?: string }) {
  const { palette } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={styles.add}
      hitSlop={4}
      testID={testID}
    >
      <Icon name="plus" size={18} color={palette.accent} />
      <Text variant="bodyMedium" color="accent">
        {label}
      </Text>
    </Pressable>
  );
}

/** The options of a type sheet: the known types, and the stored one when it is none of them. */
function typeOptions(kind: TypedKind | 'addresses', current: string) {
  const types = TYPE_CHOICES[kind];
  const all = current !== '' && !types.includes(current) ? [current, ...types] : types;
  return all.map((type) => ({ key: type, label: typeLabel(type) }));
}

interface TypeButtonProps {
  type: string;
  what: string;
  onPress: () => void;
  testID?: string;
}

/** The label of a row's type ("Mobile"), which opens the choice of types. */
function TypeButton({ type, what, onPress, testID }: TypeButtonProps) {
  const { palette } = useTheme();
  const label = typeLabel(type) || 'Other';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${what} type: ${label}`}
      accessibilityHint="Choose another type"
      onPress={onPress}
      style={styles.type}
      testID={testID}
    >
      <Text variant="label" color="text2" numberOfLines={1}>
        {label}
      </Text>
      <Icon name="chevron-down" size={14} color={palette.muted} />
    </Pressable>
  );
}

interface TypedRowsProps {
  kind: TypedKind;
  title: string;
  /** "Phone" in "Add phone", "Phone type", "Remove phone". */
  noun: string;
  rows: Typed[];
  errors: Record<string, string>;
  keyboardType: KeyboardTypeOptions;
  contentType: TextInputProps['textContentType'];
  onAdd: () => void;
  onRemove: (index: number) => void;
  onType: (index: number, type: string) => void;
  onValue: (index: number, value: string) => void;
}

/** Phones, emails or web addresses: each row has a type, a value and a remove button. */
export function TypedRows({
  kind,
  title,
  noun,
  rows,
  errors,
  keyboardType,
  contentType,
  onAdd,
  onRemove,
  onType,
  onValue,
}: TypedRowsProps) {
  const { palette } = useTheme();
  const [choosing, setChoosing] = useState<number | null>(null);
  const [focus, setFocus] = useState<number | null>(null);
  const current = choosing === null ? '' : (rows[choosing]?.type ?? '');
  return (
    <Section title={title}>
      {rows.map((row, index) => {
        const error = errors[`${kind}.${index}`];
        return (
          <View key={index} style={styles.rowWrap}>
            <View
              style={[
                styles.row,
                { backgroundColor: palette.input, borderColor: error ? palette.danger : palette.border },
              ]}
            >
              <TypeButton
                type={row.type}
                what={noun}
                onPress={() => {
                  setChoosing(index);
                }}
                testID={`${kind}-type-${index}`}
              />
              <View style={[styles.rule, { backgroundColor: palette.border }]} />
              <TextInput
                value={row.value}
                onChangeText={(text) => {
                  onValue(index, text);
                }}
                accessibilityLabel={`${noun} ${index + 1}`}
                placeholder={noun}
                placeholderTextColor={palette.muted}
                selectionColor={palette.accent}
                keyboardType={keyboardType}
                textContentType={contentType}
                autoCapitalize="none"
                autoCorrect={false}
                autoFocus={focus === index}
                maxFontSizeMultiplier={1.4}
                style={[styles.input, { color: palette.text, fontFamily: fontFamily.regular }]}
                testID={`${kind}-value-${index}`}
              />
              <IconButton
                icon="x"
                label={`Remove ${noun.toLowerCase()} ${index + 1}`}
                size={18}
                onPress={() => {
                  onRemove(index);
                }}
                testID={`${kind}-remove-${index}`}
              />
            </View>
            {error ? (
              <Text variant="caption" color="danger" accessibilityLiveRegion="polite" testID={`${kind}-error-${index}`}>
                {error}
              </Text>
            ) : null}
          </View>
        );
      })}
      <AddButton
        label={`Add ${noun.toLowerCase()}`}
        onPress={() => {
          setFocus(rows.length);
          onAdd();
        }}
        testID={`${kind}-add`}
      />
      <OptionSheet
        visible={choosing !== null}
        title={`${noun} type`}
        options={typeOptions(kind, current)}
        selectedKey={current}
        onChoose={(type) => {
          if (choosing !== null) onType(choosing, type);
          setChoosing(null);
        }}
        onClose={() => {
          setChoosing(null);
        }}
      />
    </Section>
  );
}

interface AddressRowsProps {
  addresses: Address[];
  onAdd: () => void;
  onRemove: (index: number) => void;
  onField: (index: number, field: AddressField | 'type', value: string) => void;
}

/** Postal addresses: a card for each, with its type and the lines. */
export function AddressRows({ addresses, onAdd, onRemove, onField }: AddressRowsProps) {
  const { palette } = useTheme();
  const [choosing, setChoosing] = useState<number | null>(null);
  const current = choosing === null ? '' : (addresses[choosing]?.type ?? '');
  return (
    <Section title="Address">
      {addresses.map((address, index) => (
        <View key={index} style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}>
          <View style={styles.cardHead}>
            <TypeButton
              type={address.type}
              what="Address"
              onPress={() => {
                setChoosing(index);
              }}
              testID={`address-type-${index}`}
            />
            <IconButton
              icon="x"
              label={`Remove address ${index + 1}`}
              size={18}
              onPress={() => {
                onRemove(index);
              }}
              testID={`address-remove-${index}`}
            />
          </View>
          <View style={styles.fields}>
            <TextField
              label="Street"
              value={address.street}
              onChangeText={(text) => {
                onField(index, 'street', text);
              }}
              autoCapitalize="words"
              textContentType="streetAddressLine1"
              testID={`address-street-${index}`}
            />
            <View style={styles.pair}>
              <View style={styles.wide}>
                <TextField
                  label="City"
                  value={address.locality}
                  onChangeText={(text) => {
                    onField(index, 'locality', text);
                  }}
                  autoCapitalize="words"
                  textContentType="addressCity"
                  testID={`address-locality-${index}`}
                />
              </View>
              <View style={styles.narrow}>
                <TextField
                  label="Postal code"
                  value={address.postalcode}
                  onChangeText={(text) => {
                    onField(index, 'postalcode', text);
                  }}
                  autoCapitalize="characters"
                  textContentType="postalCode"
                  testID={`address-postalcode-${index}`}
                />
              </View>
            </View>
            <TextField
              label="State or region"
              value={address.region}
              onChangeText={(text) => {
                onField(index, 'region', text);
              }}
              autoCapitalize="words"
              textContentType="addressState"
              testID={`address-region-${index}`}
            />
            <TextField
              label="Country"
              value={address.country}
              onChangeText={(text) => {
                onField(index, 'country', text);
              }}
              autoCapitalize="words"
              textContentType="countryName"
              testID={`address-country-${index}`}
            />
          </View>
        </View>
      ))}
      <AddButton label="Add address" onPress={onAdd} testID="address-add" />
      <OptionSheet
        visible={choosing !== null}
        title="Address type"
        options={typeOptions('addresses', current)}
        selectedKey={current}
        onChoose={(type) => {
          if (choosing !== null) onField(choosing, 'type', type);
          setChoosing(null);
        }}
        onClose={() => {
          setChoosing(null);
        }}
      />
    </Section>
  );
}

interface BirthdayFieldProps {
  /** YYYY-MM-DD or ''. */
  value: string;
  error?: string | undefined;
  onChange: (birthday: string) => void;
}

/**
 * The birthday as a civil date. The picker is given UTC midnight and told to work in UTC, so the day shown is the day
 * stored, in every time zone. iOS shows it in a sheet; Android has its own dialog.
 */
export function BirthdayField({ value, error, onChange }: BirthdayFieldProps) {
  const { palette, scheme } = useTheme();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(() => birthdayToDate(value));
  const today = birthdayToDate('');
  const words = formatBirthday(value);

  const show = (): void => {
    const start = birthdayToDate(value);
    if (Platform.OS === 'android') {
      DateTimePickerAndroid.open({
        value: start,
        mode: 'date',
        timeZoneName: 'UTC',
        maximumDate: today,
        onValueChange: (_event, date) => {
          onChange(dateToBirthday(date));
        },
      });
      return;
    }
    setDraft(start);
    setOpen(true);
  };

  return (
    <Section title="Birthday">
      <View
        style={[styles.row, { backgroundColor: palette.input, borderColor: error ? palette.danger : palette.border }]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={words === '' ? 'Add birthday' : `Birthday ${words}`}
          accessibilityHint="Opens a date picker"
          onPress={show}
          style={styles.birthday}
          testID="birthday-field"
        >
          <Icon name="calendar" size={18} color={palette.muted} />
          <Text color={words === '' ? 'accent' : 'text'}>{words === '' ? 'Add birthday' : words}</Text>
        </Pressable>
        {words === '' ? null : (
          <IconButton
            icon="x"
            label="Remove birthday"
            size={18}
            onPress={() => {
              onChange('');
            }}
            testID="birthday-clear"
          />
        )}
      </View>
      {error ? (
        <Text variant="caption" color="danger" accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
      <Sheet
        visible={open}
        onClose={() => {
          setOpen(false);
        }}
        title="Birthday"
        testID="birthday-sheet"
      >
        <View style={styles.picker}>
          <DateTimePicker
            value={draft}
            mode="date"
            display="spinner"
            timeZoneName="UTC"
            maximumDate={today}
            themeVariant={scheme}
            onValueChange={(_event, date) => {
              setDraft(date);
            }}
            testID="birthday-picker"
          />
          <Button
            label="Done"
            variant="primary"
            fullWidth
            onPress={() => {
              onChange(dateToBirthday(draft));
              setOpen(false);
            }}
            testID="birthday-done"
          />
        </View>
      </Sheet>
    </Section>
  );
}

interface CategoryFieldProps {
  categories: string[];
  allCategories: string[];
  onAdd: (name: string) => void;
  onRemove: (name: string) => void;
}

/** Categories as chips: tap one to take it off, tap a suggestion or type a new name to add it. */
export function CategoryField({ categories, allCategories, onAdd, onRemove }: CategoryFieldProps) {
  const [text, setText] = useState('');
  const suggestions = parseCategories(allCategories).filter(
    (name) => !categories.some((entry) => entry.toLowerCase() === name.toLowerCase()),
  );
  const submit = (): void => {
    if (text.trim() === '') return;
    onAdd(text);
    setText('');
  };
  return (
    <Section title="Categories">
      {categories.length > 0 ? (
        <View style={styles.chips}>
          {categories.map((name) => (
            <Chip
              key={name}
              label={name}
              icon="x"
              selected
              onPress={() => {
                onRemove(name);
              }}
              testID={`category-${name}`}
            />
          ))}
        </View>
      ) : null}
      {suggestions.length > 0 ? (
        <View style={styles.chips}>
          {suggestions.map((name) => (
            <Chip
              key={name}
              label={name}
              icon="plus"
              onPress={() => {
                onAdd(name);
              }}
              testID={`suggest-${name}`}
            />
          ))}
        </View>
      ) : null}
      <View style={styles.categoryInput}>
        <View style={styles.fill}>
          <TextField
            label="New category"
            value={text}
            onChangeText={setText}
            onSubmitEditing={submit}
            returnKeyType="done"
            autoCapitalize="words"
            testID="category-input"
          />
        </View>
        <Button label="Add" variant="secondary" disabled={text.trim() === ''} onPress={submit} testID="category-add" />
      </View>
    </Section>
  );
}

const styles = StyleSheet.create({
  section: { gap: space[2] },
  sectionTitle: {},
  add: { minHeight: MIN_TARGET, flexDirection: 'row', alignItems: 'center', gap: space[2], alignSelf: 'flex-start' },
  rowWrap: { gap: space[1] },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: MIN_TARGET + 4,
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth + 0.5,
    paddingLeft: space[1],
  },
  type: {
    minWidth: 92,
    minHeight: MIN_TARGET,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: space[1],
    paddingHorizontal: space[2],
  },
  rule: { width: StyleSheet.hairlineWidth, alignSelf: 'stretch', marginVertical: space[2] },
  input: { flex: 1, fontSize: 16, minHeight: MIN_TARGET, paddingVertical: 0, paddingLeft: space[3] },
  card: { borderRadius: radius.card, borderWidth: StyleSheet.hairlineWidth, padding: space[3], gap: space[2] },
  cardHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  fields: { gap: space[3] },
  pair: { flexDirection: 'row', gap: space[3] },
  wide: { flex: 3 },
  narrow: { flex: 2 },
  birthday: {
    flex: 1,
    minHeight: MIN_TARGET,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[2],
    paddingHorizontal: space[2],
  },
  picker: { paddingHorizontal: space[4], paddingBottom: space[2], gap: space[3] },
  chips: { flexDirection: 'row', flexWrap: 'wrap', columnGap: space[2] },
  categoryInput: { flexDirection: 'row', alignItems: 'flex-end', gap: space[2] },
  fill: { flex: 1 },
});
