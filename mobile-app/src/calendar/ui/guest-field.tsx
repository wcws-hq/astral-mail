import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, space } from '@/theme/tokens';
import { Avatar, IconButton, TextField, Text } from '@/ui';
import { newAttendee, type AttendeeModel } from '../event-model';
import { usePeopleSearch } from '../queries';
import { parseGuests } from './editor-model';

const MAX_SUGGESTIONS = 5;

interface GuestFieldProps {
  guests: readonly AttendeeModel[];
  text: string;
  onText: (text: string) => void;
  onAdd: (guests: AttendeeModel[]) => void;
  onRemove: (email: string) => void;
  /** The line under the list: who organizes and whether guests are emailed. */
  note: string;
}

/** Invite people: search the address books while typing, or type an address and end it with a comma or return. */
export function GuestField({ guests, text, onText, onAdd, onRemove, note }: GuestFieldProps) {
  const { palette } = useTheme();
  const [error, setError] = useState<string | undefined>();
  const token = (text.split(/[,;]/).at(-1) ?? '').trim();
  const people = usePeopleSearch(token);
  const known = new Set(guests.map((guest) => guest.email.toLowerCase()));
  const suggestions = (token.length >= 2 ? (people.data ?? []) : [])
    .filter((person) => !known.has(person.email.toLowerCase()))
    .slice(0, MAX_SUGGESTIONS);

  const commit = (value: string): void => {
    const { guests: added, invalid } = parseGuests(value);
    if (added.length > 0) onAdd(added);
    onText(invalid.join(', '));
    setError(invalid.length > 0 ? `"${invalid.join(', ')}" is not a valid email address.` : undefined);
  };

  return (
    <View style={styles.wrap}>
      <TextField
        label="Invite people"
        value={text}
        placeholder="Name or email address"
        onChangeText={(next) => {
          if (/[,;\n]$/.test(next)) commit(next);
          else {
            onText(next);
            setError(undefined);
          }
        }}
        onSubmitEditing={() => {
          commit(text);
        }}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="email-address"
        returnKeyType="done"
        submitBehavior="submit"
        error={error}
      />
      {suggestions.map((person) => (
        <Pressable
          key={person.email}
          accessibilityRole="button"
          accessibilityLabel={`Invite ${person.name || person.email}, ${person.email}`}
          onPress={() => {
            onAdd([newAttendee({ name: person.name, email: person.email, uid: person.uid })]);
            onText('');
            setError(undefined);
          }}
          style={({ pressed }) => [styles.person, { backgroundColor: pressed ? palette.hover : 'transparent' }]}
          testID={`suggestion-${person.email}`}
        >
          <Avatar name={person.name} email={person.email} size={36} />
          <View style={styles.names}>
            <Text variant="bodyMedium" numberOfLines={1}>
              {person.name || person.email}
            </Text>
            {person.name ? (
              <Text variant="caption" color="muted" numberOfLines={1}>
                {person.email}
              </Text>
            ) : null}
          </View>
        </Pressable>
      ))}
      {guests.map((guest) => (
        <View key={guest.email} style={styles.person} testID={`guest-${guest.email}`}>
          <Avatar name={guest.name} email={guest.email} size={36} />
          <View style={styles.names}>
            <Text variant="bodyMedium" numberOfLines={1}>
              {guest.name || guest.email}
            </Text>
            {guest.name ? (
              <Text variant="caption" color="muted" numberOfLines={1}>
                {guest.email}
              </Text>
            ) : null}
          </View>
          <IconButton
            icon="x"
            label={`Remove ${guest.name || guest.email}`}
            onPress={() => {
              onRemove(guest.email);
            }}
          />
        </View>
      ))}
      {note !== '' ? (
        <Text variant="caption" color="muted">
          {note}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: space[2] },
  person: { minHeight: MIN_TARGET, flexDirection: 'row', alignItems: 'center', gap: space[3] },
  names: { flex: 1, gap: 1 },
});
