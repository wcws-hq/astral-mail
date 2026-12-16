/** /contact?book&id: loads the entry and shows a contact, a list of this address book, or a directory group. */
import { useLocalSearchParams } from 'expo-router';
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { describeError } from '@/core/errors';
import { goBack } from '@/settings/settings-ui';
import { space } from '@/theme/tokens';
import { EmptyState, Header, Screen, Skeleton } from '@/ui';
import { useBooks, useCard, useGroupMembers } from '../queries';
import { CardDetailView } from './card-detail';
import { groupDetail, listDetail } from './detail-model';
import { GroupDetailView } from './group-detail';
import { firstParam } from './route-params';

function Shell({ children }: { children: ReactNode }) {
  return (
    <Screen testID="contact-screen">
      <Header onBack={goBack} />
      {children}
    </Screen>
  );
}

function Loading() {
  return (
    <View style={styles.loading} accessible accessibilityRole="progressbar" accessibilityLabel="Loading contact">
      <Skeleton width={88} height={88} radius={44} />
      <Skeleton width="55%" height={24} />
      <Skeleton width="35%" />
      <View style={styles.actions}>
        <Skeleton width="31%" height={64} radius={8} style={styles.action} />
        <Skeleton width="31%" height={64} radius={8} style={styles.action} />
        <Skeleton width="31%" height={64} radius={8} style={styles.action} />
      </View>
    </View>
  );
}

/** A directory group: its members come from their own request. */
function DirectoryGroup({ bookId, id, name }: { bookId: string; id: string; name: string }) {
  const books = useBooks();
  const members = useGroupMembers(bookId, id);
  if (members.isLoading) {
    return (
      <Shell>
        <Loading />
      </Shell>
    );
  }
  if (members.isError) {
    return (
      <Shell>
        <EmptyState
          icon="alert-triangle"
          title="Could not list the members"
          text={describeError(members.error)}
          actionLabel="Try again"
          onAction={() => {
            void members.refetch();
          }}
          testID="contact-error"
        />
      </Shell>
    );
  }
  return (
    <GroupDetailView
      detail={groupDetail(name, '', members.data ?? [], false)}
      book={books.data?.find((entry) => entry.id === bookId)}
      bookId={bookId}
      id={id}
      editable={false}
    />
  );
}

export function ContactScreen() {
  const params = useLocalSearchParams<{
    book?: string | string[];
    id?: string | string[];
    directory?: string | string[];
  }>();
  const bookId = firstParam(params.book);
  const id = firstParam(params.id);
  const books = useBooks();
  const entry = useCard(bookId, id);
  const book = books.data?.find((candidate) => candidate.id === bookId);
  const { data } = entry;

  // A card that was just deleted fails to load again; what was loaded stays until the screen closes.
  if (!data) {
    if (entry.isError) {
      return (
        <Shell>
          <EmptyState
            icon="alert-triangle"
            title="Could not open this contact"
            text={describeError(entry.error, 'It may have been deleted.')}
            actionLabel="Try again"
            onAction={() => {
              void entry.refetch();
            }}
            testID="contact-error"
          />
        </Shell>
      );
    }
    return (
      <Shell>
        <Loading />
      </Shell>
    );
  }
  if (firstParam(params.directory) !== '') {
    return <DirectoryGroup bookId={bookId} id={id} name={data.kind === 'card' ? data.card.name : data.list.name} />;
  }
  if (data.kind === 'list') {
    return <GroupDetailView detail={listDetail(data.list)} book={book} bookId={bookId} id={id} editable />;
  }
  return <CardDetailView card={data.card} book={book} bookId={bookId} id={id} />;
}

const styles = StyleSheet.create({
  loading: { alignItems: 'center', gap: space[3], padding: space[4], paddingTop: space[6] },
  actions: { flexDirection: 'row', gap: space[2], alignSelf: 'stretch', marginTop: space[3] },
  action: { flex: 1 },
});
