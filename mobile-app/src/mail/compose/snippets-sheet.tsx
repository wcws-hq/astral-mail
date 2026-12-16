/** Snippets in the composer: a sheet that inserts one, and adds, edits and deletes them (snippets.ts). */
import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { space } from '@/theme/tokens';
import { Button, Dialog, IconButton, ListRow, Sheet, Text, TextField } from '@/ui';
import {
  MAX_BODY_BYTES,
  MAX_NAME_LENGTH,
  MAX_SNIPPETS,
  MAX_SUBJECT_LENGTH,
  loadSnippets,
  removeSnippet,
  saveSnippets,
  snippetPreview,
  upsertSnippet,
  validateSnippet,
  type Snippet,
  type SnippetInput,
} from './snippets';

interface SnippetsSheetProps {
  visible: boolean;
  onClose: () => void;
  onInsert: (snippet: Snippet) => void;
}

const EMPTY: SnippetInput = { name: '', subject: '', body: '' };

export function SnippetsSheet({ visible, onClose, onInsert }: SnippetsSheetProps) {
  return (
    <Sheet visible={visible} onClose={onClose} title="Snippets">
      {visible ? <SnippetsBody onClose={onClose} onInsert={onInsert} /> : null}
    </Sheet>
  );
}

function SnippetsBody({ onClose, onInsert }: Omit<SnippetsSheetProps, 'visible'>) {
  const [snippets, setSnippets] = useState<Snippet[]>(loadSnippets);
  const [editing, setEditing] = useState<SnippetInput | null>(null);
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState<Snippet | null>(null);

  const store = (next: Snippet[]): void => {
    setSnippets(next);
    saveSnippets(next);
  };

  const save = (): void => {
    if (!editing) return;
    const result = validateSnippet(editing, snippets);
    if ('error' in result) {
      setError(result.error);
      return;
    }
    store(upsertSnippet(snippets, result.snippet));
    setEditing(null);
    setError('');
  };

  if (editing) {
    return (
      <ScrollView keyboardShouldPersistTaps="handled" style={styles.scroll} contentContainerStyle={styles.form}>
        <TextField
          label="Name"
          value={editing.name}
          maxLength={MAX_NAME_LENGTH}
          onChangeText={(name) => {
            setEditing({ ...editing, name });
          }}
          autoFocus
        />
        <TextField
          label="Subject (optional)"
          hint="Fills an empty subject when the snippet is inserted."
          value={editing.subject}
          maxLength={MAX_SUBJECT_LENGTH}
          onChangeText={(subject) => {
            setEditing({ ...editing, subject });
          }}
        />
        <TextField
          label="Text"
          hint={`Up to ${MAX_BODY_BYTES / 1024} KB.`}
          value={editing.body}
          multiline
          textAlignVertical="top"
          numberOfLines={6}
          onChangeText={(body) => {
            setEditing({ ...editing, body });
          }}
          error={error || undefined}
        />
        <View style={styles.actions}>
          <Button
            label="Back to the list"
            variant="ghost"
            onPress={() => {
              setEditing(null);
              setError('');
            }}
          />
          <Button label="Save snippet" onPress={save} />
        </View>
      </ScrollView>
    );
  }

  return (
    <>
      <ScrollView keyboardShouldPersistTaps="handled" style={styles.scroll}>
        <View style={styles.head}>
          <Text variant="caption" color="muted" style={styles.count}>
            {snippets.length} of {MAX_SNIPPETS} snippets, kept on this phone.
          </Text>
          <Button
            label="New snippet"
            variant="secondary"
            disabled={snippets.length >= MAX_SNIPPETS}
            onPress={() => {
              setEditing(EMPTY);
            }}
          />
        </View>
        {snippets.length === 0 ? (
          <Text color="text2" style={styles.empty}>
            No snippets yet. Save the replies you write again and again, then insert them here.
          </Text>
        ) : (
          snippets.map((snippet) => (
            <ListRow
              key={snippet.id}
              title={snippet.name}
              subtitle={snippetPreview(snippet)}
              accessibilityHint="Inserts this snippet into the message"
              onPress={() => {
                onInsert(snippet);
                onClose();
              }}
              right={
                <View style={styles.rowActions}>
                  <IconButton
                    icon="edit"
                    label={`Edit ${snippet.name}`}
                    onPress={() => {
                      setEditing({ id: snippet.id, name: snippet.name, subject: snippet.subject, body: snippet.body });
                    }}
                  />
                  <IconButton
                    icon="trash"
                    label={`Delete ${snippet.name}`}
                    onPress={() => {
                      setDeleting(snippet);
                    }}
                  />
                </View>
              }
            />
          ))
        )}
      </ScrollView>
      <Dialog
        visible={deleting !== null}
        title="Delete this snippet?"
        message={deleting ? `"${deleting.name}" will be removed from this phone.` : undefined}
        confirmLabel="Delete snippet"
        confirmVariant="danger"
        onCancel={() => {
          setDeleting(null);
        }}
        onConfirm={() => {
          if (deleting) store(removeSnippet(snippets, deleting.id));
          setDeleting(null);
        }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0 },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[3],
    paddingHorizontal: space[4],
    paddingBottom: space[2],
  },
  count: { flex: 1 },
  empty: { paddingHorizontal: space[4], paddingVertical: space[4] },
  rowActions: { flexDirection: 'row' },
  form: { gap: space[3], paddingHorizontal: space[4], paddingBottom: space[2] },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: space[2] },
});
