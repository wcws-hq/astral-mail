/** /contact-group-edit?book&id: a new group or editing one: name, description and who is in it. */
import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { describeError } from '@/core/errors';
import { goBack } from '@/settings/settings-ui';
import { requestSync } from '@/sync/runner';
import { useTheme } from '@/theme/provider';
import { radius, space } from '@/theme/tokens';
import {
  Button,
  Dialog,
  EmptyState,
  Header,
  IconButton,
  ListRow,
  Screen,
  Skeleton,
  Text,
  TextField,
  toast,
  toastError,
} from '@/ui';
import { addMember, emptyList, removeMember, validateList, type ListForm } from '../lists';
import { useBooks, useCard, useContactSearch, useSaveList } from '../queries';
import { pickWritableBook } from './books-model';
import { ContactAvatar } from './contact-avatar';
import { EditorHeader } from './editor-header';
import { Section } from './editor-parts';
import { addTypedMember, isListDirty, memberDetail, memberSuggestions } from './group-model';
import { firstParam } from './route-params';
import { useDebounced } from './use-debounced';
import { useDiscardGuard } from './use-discard-guard';

const SEARCH_DELAY_MS = 250;

interface GroupFormProps {
  initial: ListForm;
  bookId: string;
}

function GroupForm({ initial, bookId }: GroupFormProps) {
  const { palette } = useTheme();
  const isNew = initial.id === '';
  const [start] = useState(initial);
  const [form, setForm] = useState(initial);
  const [adding, setAdding] = useState('');
  const [problem, setProblem] = useState('');
  const save = useSaveList();

  const dirty = isListDirty(start, form);
  const guard = useDiscardGuard(dirty);
  const { errors, valid } = validateList(form);
  const term = useDebounced(adding, SEARCH_DELAY_MS);
  const search = useContactSearch(term);
  const suggestions = useMemo(() => memberSuggestions(search.data ?? [], form.members), [search.data, form.members]);
  const searching = adding.trim().length >= 2;

  const add = (member: ListForm['members'][number]): void => {
    setForm((current) => ({ ...current, members: addMember(current.members, member) }));
    setAdding('');
    setProblem('');
  };
  const addTyped = (): void => {
    const result = addTypedMember(form.members, adding);
    if (result.problem !== '') {
      setProblem(result.problem);
      return;
    }
    setForm((current) => ({ ...current, members: result.members }));
    setAdding('');
    setProblem('');
  };

  const submit = async (): Promise<void> => {
    try {
      const result = await save.mutateAsync({ bookId, form: { ...form, pid: bookId } });
      guard.allowLeave();
      toast(isNew ? 'Group added' : 'Group saved');
      void requestSync('app-edit', ['contacts']);
      if (isNew) router.replace({ pathname: '/contact', params: { book: result.pid, id: result.id } });
      else goBack();
    } catch (error) {
      toastError(describeError(error));
    }
  };

  return (
    <Screen testID="group-editor" bottomInset={false}>
      <EditorHeader
        title={isNew ? 'New group' : 'Edit group'}
        canSave={valid && (isNew || dirty)}
        saving={save.isPending}
        onSave={() => void submit()}
      />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        automaticallyAdjustKeyboardInsets
        testID="group-scroll"
      >
        <Section title="Group">
          <TextField
            label="Name"
            value={form.name}
            onChangeText={(name) => {
              setForm((current) => ({ ...current, name }));
            }}
            error={dirty ? errors['name'] : undefined}
            autoCapitalize="words"
            testID="group-name-field"
          />
          <TextField
            label="Description"
            value={form.description}
            onChangeText={(description) => {
              setForm((current) => ({ ...current, description }));
            }}
            multiline
            textAlignVertical="top"
            hint="Optional."
            testID="group-description-field"
          />
        </Section>

        <Section title={form.members.length === 1 ? '1 member' : `${form.members.length} members`}>
          {form.members.map((member, index) => (
            <View key={`${member.id || member.email}-${index}`} style={styles.member} testID={`group-member-${index}`}>
              <ContactAvatar name={member.name} email={member.email} size={40} />
              <View style={styles.memberText}>
                <Text variant="bodyMedium" numberOfLines={1}>
                  {member.name}
                </Text>
                {memberDetail(member) !== '' ? (
                  <Text color="text2" numberOfLines={1}>
                    {memberDetail(member)}
                  </Text>
                ) : null}
              </View>
              <IconButton
                icon="x"
                label={`Remove ${member.name}`}
                size={18}
                onPress={() => {
                  setForm((current) => ({ ...current, members: removeMember(current.members, index) }));
                }}
                testID={`group-remove-${index}`}
              />
            </View>
          ))}
          <View style={styles.addRow}>
            <View style={styles.fill}>
              <TextField
                label="Add people"
                value={adding}
                onChangeText={(text) => {
                  setAdding(text);
                  setProblem('');
                }}
                onSubmitEditing={addTyped}
                error={problem === '' ? undefined : problem}
                placeholder="Search, or type an email address"
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="done"
                testID="group-add-field"
              />
            </View>
            <Button
              label="Add"
              variant="secondary"
              disabled={adding.trim() === ''}
              onPress={addTyped}
              testID="group-add-button"
            />
          </View>
          {suggestions.length > 0 && searching ? (
            <View style={[styles.suggestions, { backgroundColor: palette.surface, borderColor: palette.border }]}>
              {suggestions.map((member) => (
                <ListRow
                  key={`${member.id}-${member.email}`}
                  title={member.name}
                  subtitle={memberDetail(member)}
                  left={<ContactAvatar name={member.name} email={member.email} size={40} />}
                  onPress={() => {
                    add(member);
                  }}
                  testID={`suggestion-${member.email}`}
                />
              ))}
            </View>
          ) : null}
        </Section>
      </ScrollView>
      <Dialog
        visible={guard.asking}
        title="Discard changes?"
        message="What you changed has not been saved."
        confirmLabel="Discard"
        confirmVariant="danger"
        cancelLabel="Keep editing"
        onConfirm={guard.discard}
        onCancel={guard.keep}
        testID="discard-dialog"
      />
    </Screen>
  );
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <Screen testID="group-editor">
      <Header onBack={goBack} backLabel="Close" />
      {children}
    </Screen>
  );
}

export function GroupEditorScreen() {
  const params = useLocalSearchParams<{ book?: string | string[]; id?: string | string[] }>();
  const requestedBook = firstParam(params.book);
  const id = firstParam(params.id);
  const isNew = id === '';
  const books = useBooks();
  const entry = useCard(isNew ? undefined : requestedBook, isNew ? undefined : id);

  if (isNew) {
    if (books.isLoading)
      return (
        <Frame>
          <GroupLoading />
        </Frame>
      );
    const target = pickWritableBook(books.data ?? [], requestedBook);
    if (!target) {
      return (
        <Frame>
          <EmptyState
            icon="folder"
            title="No address book can take new groups"
            text="Ask the owner of a shared address book for edit access, or create your own."
            testID="group-no-book"
          />
        </Frame>
      );
    }
    return <GroupForm initial={emptyList(target.id)} bookId={target.id} />;
  }

  if (!entry.data) {
    if (entry.isError) {
      return (
        <Frame>
          <EmptyState
            icon="alert-triangle"
            title="Could not open this group"
            text={describeError(entry.error)}
            actionLabel="Try again"
            onAction={() => {
              void entry.refetch();
            }}
            testID="group-error"
          />
        </Frame>
      );
    }
    return (
      <Frame>
        <GroupLoading />
      </Frame>
    );
  }
  if (entry.data.kind === 'card') {
    return <Redirect href={{ pathname: '/contact-edit', params: { book: requestedBook, id } }} />;
  }
  return <GroupForm initial={entry.data.list} bookId={requestedBook} />;
}

function GroupLoading() {
  return (
    <View style={styles.loading} accessible accessibilityRole="progressbar" accessibilityLabel="Loading group">
      <Skeleton height={48} radius={8} />
      <Skeleton height={96} radius={8} />
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: space[4], gap: space[6], paddingBottom: space[12] * 2 },
  loading: { padding: space[4], gap: space[3] },
  member: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: space[3] },
  memberText: { flex: 1 },
  addRow: { flexDirection: 'row', alignItems: 'flex-end', gap: space[2] },
  fill: { flex: 1 },
  suggestions: { borderRadius: radius.card, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
});
