/** The address book sheet: switch book, make a new one, and rename, delete or leave the ones that allow it. */
import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { describeError } from '@/core/errors';
import { useTheme } from '@/theme/provider';
import { space } from '@/theme/tokens';
import { Dialog, Icon, IconButton, ListRow, Sheet, Text, TextField, toast, toastError } from '@/ui';
import { validateBookName, type Book } from '../books';
import { useCreateBook, useDeleteBook, useSaveBook } from '../queries';
import { bookActions, bookGroups, bookSubtitle, type BookActions } from './books-model';

type Step = { kind: 'create' } | { kind: 'rename'; book: Book } | { kind: 'delete'; book: Book };

interface BookPickerProps {
  visible: boolean;
  onClose: () => void;
  books: Book[];
  currentId: string | undefined;
  /** A book was chosen, or made; undefined when the current book was deleted. */
  onSelect: (bookId: string | undefined) => void;
}

export function BookPicker({ visible, onClose, books, currentId, onSelect }: BookPickerProps) {
  const { palette } = useTheme();
  const [managing, setManaging] = useState<Book | null>(null);
  const [step, setStep] = useState<Step | null>(null);
  const [name, setName] = useState('');
  const create = useCreateBook();
  const rename = useSaveBook();
  const remove = useDeleteBook();

  const manage = (book: Book): void => {
    onClose();
    setManaging(book);
  };
  const begin = (next: Step): void => {
    onClose();
    setManaging(null);
    setName(next.kind === 'rename' ? next.book.name : '');
    setStep(next);
  };
  const end = (): void => {
    setStep(null);
  };

  const ignoreId = step?.kind === 'rename' ? step.book.id : undefined;
  const nameError = validateBookName(name, books, ignoreId);
  const busy = create.isPending || rename.isPending || remove.isPending;

  const confirm = async (): Promise<void> => {
    if (!step) return;
    try {
      if (step.kind === 'create') {
        const id = await create.mutateAsync(name.trim());
        toast('Address book created');
        if (id !== '') onSelect(id);
      } else if (step.kind === 'rename') {
        await rename.mutateAsync({ id: step.book.id, name: name.trim() });
        toast('Address book renamed');
      } else {
        await remove.mutateAsync(step.book);
        toast(step.book.isSubscription ? 'Address book removed from your list' : 'Address book deleted');
        if (step.book.id === currentId) onSelect(undefined);
      }
      end();
    } catch (error) {
      toastError(describeError(error));
    }
  };

  const actions: BookActions = managing ? bookActions(managing) : { rename: false, remove: null };
  const deleting = step?.kind === 'delete' ? step.book : null;

  return (
    <>
      {visible ? (
        <Sheet visible onClose={onClose} title="Address books" testID="book-sheet">
          <ScrollView>
            {bookGroups(books).map((group) => (
              <View key={group.title} style={styles.group}>
                <Text variant="label" color="muted" accessibilityRole="header" style={styles.groupTitle}>
                  {group.title}
                </Text>
                {group.books.map((book) => {
                  const actions = bookActions(book);
                  const manageable = actions.rename || actions.remove !== null;
                  return (
                    <ListRow
                      key={book.id}
                      title={book.name}
                      {...(bookSubtitle(book) !== '' ? { subtitle: bookSubtitle(book) } : {})}
                      selected={book.id === currentId}
                      right={
                        <>
                          {book.id === currentId ? <Icon name="check" size={20} color={palette.accent} /> : null}
                          {manageable ? (
                            <IconButton
                              icon="more"
                              label={`Manage ${book.name}`}
                              onPress={() => {
                                manage(book);
                              }}
                              testID={`manage-${book.id}`}
                            />
                          ) : null}
                        </>
                      }
                      onPress={() => {
                        onSelect(book.id);
                        onClose();
                      }}
                      onLongPress={
                        manageable
                          ? () => {
                              manage(book);
                            }
                          : undefined
                      }
                      testID={`book-${book.id}`}
                    />
                  );
                })}
              </View>
            ))}
            <ListRow
              title="New address book"
              icon="folder-plus"
              onPress={() => {
                begin({ kind: 'create' });
              }}
              testID="book-new"
            />
          </ScrollView>
        </Sheet>
      ) : null}
      {managing ? (
        <Sheet
          visible
          onClose={() => {
            setManaging(null);
          }}
          title={managing.name}
          testID="book-manage-sheet"
        >
          {actions.rename ? (
            <ListRow
              title="Rename"
              icon="edit"
              onPress={() => {
                begin({ kind: 'rename', book: managing });
              }}
              testID="book-rename"
            />
          ) : null}
          {actions.remove ? (
            <ListRow
              title={actions.remove === 'delete' ? 'Delete address book' : 'Remove from my list'}
              icon="trash"
              destructive
              onPress={() => {
                begin({ kind: 'delete', book: managing });
              }}
              testID="book-delete"
            />
          ) : null}
        </Sheet>
      ) : null}
      <Dialog
        visible={step?.kind === 'create' || step?.kind === 'rename'}
        title={step?.kind === 'rename' ? 'Rename address book' : 'New address book'}
        confirmLabel={step?.kind === 'rename' ? 'Rename' : 'Create'}
        confirmDisabled={nameError !== '' || (step?.kind === 'rename' && name.trim() === step.book.name)}
        confirmLoading={busy}
        onConfirm={() => void confirm()}
        onCancel={end}
        testID="book-name-dialog"
      >
        <TextField
          label="Name"
          value={name}
          onChangeText={setName}
          error={name.trim() === '' ? undefined : nameError || undefined}
          autoFocus
          returnKeyType="done"
          maxLength={255}
        />
      </Dialog>
      <Dialog
        visible={deleting !== null}
        title={deleting?.isSubscription ? `Remove ${deleting.name}?` : `Delete ${deleting?.name ?? ''}?`}
        message={
          deleting?.isSubscription
            ? 'It goes from your list. The person who shared it keeps it.'
            : 'The address book and every contact in it are deleted. This cannot be undone.'
        }
        confirmLabel={deleting?.isSubscription ? 'Remove' : 'Delete address book'}
        confirmVariant="danger"
        confirmLoading={busy}
        onConfirm={() => void confirm()}
        onCancel={end}
        testID="book-delete-dialog"
      />
    </>
  );
}

const styles = StyleSheet.create({
  group: { paddingBottom: space[2] },
  groupTitle: { paddingHorizontal: space[4], paddingVertical: space[1] },
});
