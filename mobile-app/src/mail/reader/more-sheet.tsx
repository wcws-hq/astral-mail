import { useQuery } from '@tanstack/react-query';
import { ScrollView, StyleSheet, View } from 'react-native';
import { describeError } from '@/core/errors';
import { space } from '@/theme/tokens';
import { Button, Divider, ListRow, Sheet, Skeleton, Text } from '@/ui';
import { viewSource, type MailboxRef } from '../api';
import { unescapeSource } from '../source-headers';
import { sourcePreview, SOURCE_PREVIEW_LIMIT } from './header-model';

interface MoreSheetProps {
  visible: boolean;
  onClose: () => void;
  /** The message is unread now: the first row says "Mark as read". */
  unread: boolean;
  /** The message is in the Spam folder: the spam row says "Not spam". */
  isJunk: boolean;
  canUnsubscribe: boolean;
  onToggleRead: () => void;
  onMove: () => void;
  onJunk: () => void;
  onUnsubscribe: () => void;
  onSource: () => void;
}

/** The less common things to do with the message. */
export function MoreSheet({
  visible,
  onClose,
  unread,
  isJunk,
  canUnsubscribe,
  onToggleRead,
  onMove,
  onJunk,
  onUnsubscribe,
  onSource,
}: MoreSheetProps) {
  const pick = (action: () => void) => () => {
    onClose();
    action();
  };
  return (
    <Sheet visible={visible} onClose={onClose} title="More" testID="more-sheet">
      <View style={styles.list}>
        <ListRow
          title={unread ? 'Mark as read' : 'Mark as unread'}
          icon="mail-open"
          onPress={pick(onToggleRead)}
          testID="more-read"
        />
        <ListRow title="Move to folder" icon="folder" onPress={pick(onMove)} testID="more-move" />
        <ListRow title={isJunk ? 'Not spam' : 'Report spam'} icon="ban" onPress={pick(onJunk)} testID="more-junk" />
        {canUnsubscribe ? (
          <ListRow title="Unsubscribe" icon="bell-off" onPress={pick(onUnsubscribe)} testID="more-unsubscribe" />
        ) : null}
        <Divider />
        <ListRow title="View source" icon="file-text" onPress={pick(onSource)} testID="more-source" />
      </View>
    </Sheet>
  );
}

interface SourceSheetProps {
  visible: boolean;
  mailbox: MailboxRef | null;
  uid: number;
  folderId: string;
  onClose: () => void;
}

/** The raw message, headers first, as SOGo gives it. Long sources are cut; nothing of it is kept. */
export function SourceSheet({ visible, mailbox, uid, folderId, onClose }: SourceSheetProps) {
  const query = useQuery({
    queryKey: ['mail', 'source', folderId, uid],
    enabled: visible && mailbox !== null,
    queryFn: () => (mailbox ? viewSource(mailbox, uid) : Promise.resolve('')),
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
  const preview = query.data === undefined ? null : sourcePreview(unescapeSource(query.data));
  return (
    <Sheet visible={visible} onClose={onClose} title="Message source" testID="source-sheet">
      <ScrollView contentContainerStyle={styles.source}>
        {query.isLoading ? (
          <View accessible accessibilityRole="progressbar" accessibilityLabel="Loading source" style={styles.loading}>
            <Skeleton />
            <Skeleton width="80%" />
            <Skeleton width="60%" />
          </View>
        ) : null}
        {query.isError ? (
          <Text color="danger">{describeError(query.error, 'The source could not be loaded.')}</Text>
        ) : null}
        {preview ? (
          <>
            <Text variant="caption" selectable>
              {preview.text}
            </Text>
            {preview.truncated ? (
              <Text
                variant="caption"
                color="muted"
              >{`Showing the first ${SOURCE_PREVIEW_LIMIT.toLocaleString()} characters.`}</Text>
            ) : null}
          </>
        ) : null}
        <Button label="Close" variant="secondary" onPress={onClose} />
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  list: { paddingBottom: space[2] },
  source: { paddingHorizontal: space[4], paddingBottom: space[4], gap: space[3] },
  loading: { gap: space[2] },
});
