/** /contact-edit?book&id&name&email: a new contact (or "Add to contacts" from a message) and editing an existing one. */
import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { describeError } from '@/core/errors';
import { goBack } from '@/settings/settings-ui';
import { requestSync } from '@/sync/runner';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, radius, space } from '@/theme/tokens';
import { Dialog, EmptyState, Header, Icon, Screen, Skeleton, Text, TextField, toast, toastError } from '@/ui';
import { DuplicateCardError } from '../api';
import type { CardSummary } from '../cards';
import { addCategory, type CardForm } from '../card-form';
import { useBooks, useCard, useSaveCard } from '../queries';
import { pickWritableBook, writableBooks } from './books-model';
import {
  addAddress,
  addTyped,
  canSave,
  cloneForm,
  editorErrors,
  isDirty,
  newCardForm,
  notesText,
  removeAddress,
  removeTyped,
  setAddress,
  setTyped,
  withNotes,
  withValue,
  withoutCategory,
} from './editor-model';
import { AddressRows, BirthdayField, CategoryField, Section, TypedRows } from './editor-parts';
import { OptionSheet } from './option-sheet';
import { firstParam } from './route-params';
import { EditorHeader } from './editor-header';
import { useDiscardGuard } from './use-discard-guard';

interface EditorFormProps {
  initial: CardForm;
  /** The book of an existing card; '' for a new one, which takes the book chosen in the form. */
  existingBookId: string;
  books: { id: string; name: string }[];
  defaultBookId: string;
}

/** The form itself. It starts from `initial` and never reads it again, so reloads of the card do not erase typing. */
function EditorForm({ initial, existingBookId, books, defaultBookId }: EditorFormProps) {
  const { palette } = useTheme();
  const isNew = existingBookId === '';
  const [start] = useState(initial);
  const [form, setForm] = useState(() => cloneForm(initial));
  const [bookId, setBookId] = useState(isNew ? defaultBookId : existingBookId);
  const [pickingBook, setPickingBook] = useState(false);
  const [duplicate, setDuplicate] = useState<CardSummary | null>(null);
  const save = useSaveCard();

  const { errors } = useMemo(() => editorErrors(start, form), [start, form]);
  const guard = useDiscardGuard(isDirty(start, form) || (isNew && bookId !== defaultBookId));
  const allowed = canSave(start, form, isNew);

  const text = (path: string) => (value: string) => {
    setForm((current) => withValue(current, path, value));
  };

  const submit = async (ignoreDuplicate: boolean): Promise<void> => {
    try {
      const result = await save.mutateAsync({
        bookId,
        form: { ...form, id: isNew ? '' : form.id, pid: bookId },
        ignoreDuplicate,
      });
      guard.allowLeave();
      toast(isNew ? 'Contact added' : 'Contact saved');
      void requestSync('app-edit', ['contacts']);
      if (isNew) router.replace({ pathname: '/contact', params: { book: result.pid, id: result.id } });
      else goBack();
    } catch (error) {
      if (error instanceof DuplicateCardError) setDuplicate(error.similar);
      else toastError(describeError(error));
    }
  };

  const bookName = books.find((entry) => entry.id === bookId)?.name ?? '';

  return (
    <Screen testID="contact-editor" bottomInset={false}>
      <EditorHeader
        title={isNew ? 'New contact' : 'Edit contact'}
        canSave={allowed}
        saving={save.isPending}
        onSave={() => void submit(false)}
      />
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        automaticallyAdjustKeyboardInsets
        testID="editor-scroll"
      >
        <Section title="Name">
          <TextField
            label="First name"
            value={form.givenName}
            onChangeText={text('givenName')}
            error={errors['givenName']}
            autoCapitalize="words"
            textContentType="givenName"
            testID="field-givenName"
          />
          <TextField
            label="Last name"
            value={form.surname}
            onChangeText={text('surname')}
            error={errors['surname']}
            autoCapitalize="words"
            textContentType="familyName"
            testID="field-surname"
          />
        </Section>
        <Section title="Work">
          <TextField
            label="Organization"
            value={form.org}
            onChangeText={text('org')}
            autoCapitalize="words"
            textContentType="organizationName"
            testID="field-org"
          />
          <TextField
            label="Job title"
            value={form.title}
            onChangeText={text('title')}
            autoCapitalize="words"
            textContentType="jobTitle"
            testID="field-title"
          />
        </Section>
        <TypedRows
          kind="phones"
          title="Phone"
          noun="Phone"
          rows={form.phones}
          errors={errors}
          keyboardType="phone-pad"
          contentType="telephoneNumber"
          onAdd={() => {
            setForm((current) => addTyped(current, 'phones'));
          }}
          onRemove={(index) => {
            setForm((current) => removeTyped(current, 'phones', index));
          }}
          onType={(index, type) => {
            setForm((current) => setTyped(current, 'phones', index, { type }));
          }}
          onValue={(index, value) => {
            setForm((current) => setTyped(current, 'phones', index, { value }));
          }}
        />
        <TypedRows
          kind="emails"
          title="Email"
          noun="Email"
          rows={form.emails}
          errors={errors}
          keyboardType="email-address"
          contentType="emailAddress"
          onAdd={() => {
            setForm((current) => addTyped(current, 'emails'));
          }}
          onRemove={(index) => {
            setForm((current) => removeTyped(current, 'emails', index));
          }}
          onType={(index, type) => {
            setForm((current) => setTyped(current, 'emails', index, { type }));
          }}
          onValue={(index, value) => {
            setForm((current) => setTyped(current, 'emails', index, { value }));
          }}
        />
        <TypedRows
          kind="urls"
          title="Web"
          noun="Web address"
          rows={form.urls}
          errors={errors}
          keyboardType="url"
          contentType="URL"
          onAdd={() => {
            setForm((current) => addTyped(current, 'urls'));
          }}
          onRemove={(index) => {
            setForm((current) => removeTyped(current, 'urls', index));
          }}
          onType={(index, type) => {
            setForm((current) => setTyped(current, 'urls', index, { type }));
          }}
          onValue={(index, value) => {
            setForm((current) => setTyped(current, 'urls', index, { value }));
          }}
        />
        <AddressRows
          addresses={form.addresses}
          onAdd={() => {
            setForm((current) => addAddress(current));
          }}
          onRemove={(index) => {
            setForm((current) => removeAddress(current, index));
          }}
          onField={(index, field, value) => {
            setForm((current) => setAddress(current, index, { [field]: value }));
          }}
        />
        <BirthdayField
          value={form.birthday}
          error={errors['birthday']}
          onChange={(birthday) => {
            setForm((current) => ({ ...cloneForm(current), birthday }));
          }}
        />
        <Section title="Notes">
          <TextField
            label="Notes"
            value={notesText(form)}
            onChangeText={(value) => {
              setForm((current) => withNotes(current, value));
            }}
            multiline
            textAlignVertical="top"
            testID="field-notes"
          />
        </Section>
        <CategoryField
          categories={form.categories}
          allCategories={form.allCategories}
          onAdd={(name) => {
            setForm((current) => ({ ...cloneForm(current), categories: addCategory(current.categories, name) }));
          }}
          onRemove={(name) => {
            setForm((current) => withoutCategory(current, name));
          }}
        />
        {isNew && books.length > 1 ? (
          <Section title="Address book">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Address book: ${bookName}`}
              accessibilityHint="Choose where to save this contact"
              onPress={() => {
                setPickingBook(true);
              }}
              style={[styles.book, { backgroundColor: palette.input, borderColor: palette.border }]}
              testID="editor-book"
            >
              <Text style={styles.bookName} numberOfLines={1}>
                {bookName}
              </Text>
              <Icon name="chevron-down" size={18} color={palette.muted} />
            </Pressable>
          </Section>
        ) : null}
      </ScrollView>
      <OptionSheet
        visible={pickingBook}
        title="Save in"
        options={books.map((entry) => ({ key: entry.id, label: entry.name }))}
        selectedKey={bookId}
        onChoose={(id) => {
          setBookId(id);
          setPickingBook(false);
        }}
        onClose={() => {
          setPickingBook(false);
        }}
        testID="editor-book-sheet"
      />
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
      <Dialog
        visible={duplicate !== null}
        title="Already in your contacts?"
        message={
          duplicate
            ? `${duplicate.email !== '' && duplicate.email !== duplicate.name ? `${duplicate.name} (${duplicate.email})` : duplicate.name} looks like the same person.`
            : ''
        }
        confirmLabel="Save anyway"
        onConfirm={() => {
          setDuplicate(null);
          void submit(true);
        }}
        onCancel={() => {
          setDuplicate(null);
        }}
        testID="duplicate-dialog"
      />
    </Screen>
  );
}

export function ContactEditorScreen() {
  const params = useLocalSearchParams<{
    book?: string | string[];
    id?: string | string[];
    name?: string | string[];
    email?: string | string[];
  }>();
  const requestedBook = firstParam(params.book);
  const id = firstParam(params.id);
  const isNew = id === '';
  const books = useBooks();
  const entry = useCard(isNew ? undefined : requestedBook, isNew ? undefined : id);

  const chrome = (children: ReactNode) => (
    <Screen testID="contact-editor">
      <Header onBack={goBack} backLabel="Close" />
      {children}
    </Screen>
  );

  if (isNew) {
    if (books.isLoading) return chrome(<EditorLoading />);
    const choices = writableBooks(books.data ?? []);
    const target = pickWritableBook(books.data ?? [], requestedBook);
    if (!target) {
      return chrome(
        <EmptyState
          icon="folder"
          title="No address book can take new contacts"
          text="Ask the owner of a shared address book for edit access, or create your own."
          testID="editor-no-book"
        />,
      );
    }
    return (
      <EditorForm
        initial={newCardForm(target.id, { name: firstParam(params.name), email: firstParam(params.email) })}
        existingBookId=""
        books={choices}
        defaultBookId={target.id}
      />
    );
  }

  if (!entry.data) {
    if (entry.isError) {
      return chrome(
        <EmptyState
          icon="alert-triangle"
          title="Could not open this contact"
          text={describeError(entry.error)}
          actionLabel="Try again"
          onAction={() => {
            void entry.refetch();
          }}
          testID="editor-error"
        />,
      );
    }
    return chrome(<EditorLoading />);
  }
  if (entry.data.kind === 'list') {
    return <Redirect href={{ pathname: '/contact-group-edit', params: { book: requestedBook, id } }} />;
  }
  return (
    <EditorForm initial={entry.data.card} existingBookId={requestedBook} books={[]} defaultBookId={requestedBook} />
  );
}

function EditorLoading() {
  return (
    <View style={styles.loading} accessible accessibilityRole="progressbar" accessibilityLabel="Loading contact">
      <Skeleton height={48} radius={8} />
      <Skeleton height={48} radius={8} />
      <Skeleton height={48} radius={8} />
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: space[4], gap: space[6], paddingBottom: space[12] * 2 },
  loading: { padding: space[4], gap: space[3] },
  book: {
    minHeight: MIN_TARGET + 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[2],
    paddingHorizontal: space[3],
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth + 0.5,
  },
  bookName: { flex: 1 },
});
