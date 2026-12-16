/** The frame of the contact and group screens: back, edit and a menu with Delete, the page, and the delete confirmation. */
import { useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { goBack } from '@/settings/settings-ui';
import { space } from '@/theme/tokens';
import { Dialog, Header, IconButton, ListRow, Screen, Sheet } from '@/ui';

interface DetailShellProps {
  noun: 'contact' | 'group';
  canEdit: boolean;
  canDelete: boolean;
  onEdit: () => void;
  /** The name in "Delete Ada Lovelace?". */
  name: string;
  bookName: string;
  /** Deletes it; false when that failed (the screen stays and the dialog closes). */
  onDelete: () => Promise<boolean>;
  children: ReactNode;
  testID?: string;
}

export function DetailShell({
  noun,
  canEdit,
  canDelete,
  onEdit,
  name,
  bookName,
  onDelete,
  children,
  testID,
}: DetailShellProps) {
  const [menu, setMenu] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const confirm = async (): Promise<void> => {
    setDeleting(true);
    const done = await onDelete();
    setDeleting(false);
    if (!done) setConfirming(false);
  };

  return (
    <Screen testID={testID}>
      <Header
        onBack={goBack}
        right={
          <>
            {canEdit ? <IconButton icon="edit" label={`Edit ${noun}`} onPress={onEdit} testID="detail-edit" /> : null}
            {canDelete ? (
              <IconButton
                icon="more"
                label="More actions"
                onPress={() => {
                  setMenu(true);
                }}
                testID="detail-more"
              />
            ) : null}
          </>
        }
      >
        <View style={styles.fill} />
      </Header>
      <ScrollView contentContainerStyle={styles.content} testID="detail-scroll">
        {children}
      </ScrollView>
      {menu ? (
        <Sheet
          visible
          onClose={() => {
            setMenu(false);
          }}
          testID="detail-menu"
        >
          <ListRow
            title={`Delete ${noun}`}
            icon="trash"
            destructive
            onPress={() => {
              setMenu(false);
              setConfirming(true);
            }}
            testID="detail-delete"
          />
        </Sheet>
      ) : null}
      <Dialog
        visible={confirming}
        title={`Delete ${name}?`}
        message={`It is removed from ${bookName}. This cannot be undone.`}
        confirmLabel={`Delete ${noun}`}
        confirmVariant="danger"
        confirmLoading={deleting}
        onConfirm={() => void confirm()}
        onCancel={() => {
          setConfirming(false);
        }}
        testID="delete-dialog"
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { padding: space[4], gap: space[5], paddingBottom: space[10] },
});
