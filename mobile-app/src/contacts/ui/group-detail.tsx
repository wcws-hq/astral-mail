/** A group of people: its name, who is in it, and a button that writes to all of them. */
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { describeError } from '@/core/errors';
import { goBack, GroupBody, SettingsGroup } from '@/settings/settings-ui';
import { requestSync } from '@/sync/runner';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, space } from '@/theme/tokens';
import { Button, Text, toast, toastError } from '@/ui';
import type { Book } from '../books';
import { useDeleteCards } from '../queries';
import { ContactAvatar, GroupAvatar } from './contact-avatar';
import type { GroupDetail } from './detail-model';
import { DetailShell } from './detail-shell';

interface GroupDetailViewProps {
  detail: GroupDetail;
  book: Book | undefined;
  bookId: string;
  /** The id of the group in its address book, or of the directory group. */
  id: string;
  /** A list of this address book can be edited and deleted; a directory group is read only. */
  editable: boolean;
}

export function GroupDetailView({ detail, book, bookId, id, editable }: GroupDetailViewProps) {
  const { palette } = useTheme();
  const [gone, setGone] = useState(false);
  const remove = useDeleteCards();

  const del = async (): Promise<boolean> => {
    try {
      await remove.mutateAsync({ bookId, ids: [id] });
    } catch (error) {
      toastError(describeError(error));
      return false;
    }
    setGone(true);
    toast('Group deleted');
    void requestSync('app-edit', ['contacts']);
    goBack();
    return true;
  };

  if (gone) return null;
  return (
    <DetailShell
      noun="group"
      canEdit={editable && (book?.can.edit ?? false)}
      canDelete={editable && (book?.can.erase ?? false)}
      onEdit={() => {
        router.push({ pathname: '/contact-group-edit', params: { book: bookId, id } });
      }}
      name={detail.name}
      bookName={book?.name ?? 'this address book'}
      onDelete={del}
      testID="group-screen"
    >
      <View style={styles.hero}>
        <GroupAvatar size={88} />
        <Text variant="display" align="center" accessibilityRole="header" testID="group-name">
          {detail.name}
        </Text>
        {detail.description !== '' ? (
          <Text color="text2" align="center">
            {detail.description}
          </Text>
        ) : null}
      </View>

      <Button
        label="Email everyone"
        icon="mail"
        variant="soft"
        fullWidth
        disabled={detail.recipients.length === 0}
        onPress={() => {
          router.push({ pathname: '/compose', params: { mode: 'new', to: detail.recipients.join(', ') } });
        }}
        testID="email-everyone"
      />

      <SettingsGroup title={detail.countLabel}>
        {detail.members.length === 0 ? (
          <GroupBody>
            <Text color="text2">Nobody is in this group yet.</Text>
          </GroupBody>
        ) : (
          detail.members.map((member) => {
            const body = (
              <>
                <ContactAvatar name={member.name} email={member.email} size={40} />
                <View style={styles.memberText}>
                  <Text variant="bodyMedium" numberOfLines={1}>
                    {member.name}
                  </Text>
                  {member.email !== '' && member.email !== member.name ? (
                    <Text color="text2" numberOfLines={1}>
                      {member.email}
                    </Text>
                  ) : null}
                </View>
              </>
            );
            const label =
              member.email !== '' && member.email !== member.name ? `${member.name}. ${member.email}` : member.name;
            return member.openable ? (
              <Pressable
                key={member.key}
                accessibilityRole="button"
                accessibilityLabel={label}
                onPress={() => {
                  router.push({ pathname: '/contact', params: { book: bookId, id: member.id } });
                }}
                style={({ pressed }) => [styles.member, { backgroundColor: pressed ? palette.hover : 'transparent' }]}
                testID={`member-${member.id}`}
              >
                {body}
              </Pressable>
            ) : (
              <View key={member.key} accessible accessibilityLabel={label} style={styles.member}>
                {body}
              </View>
            );
          })
        )}
      </SettingsGroup>

      {book ? (
        <Text variant="caption" color="muted" align="center" testID="detail-book">
          {`Address book: ${book.name}`}
        </Text>
      ) : null}
    </DetailShell>
  );
}

const styles = StyleSheet.create({
  hero: { alignItems: 'center', gap: space[2], paddingTop: space[2], paddingHorizontal: space[2] },
  member: {
    minHeight: MIN_TARGET + space[4],
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[3],
    paddingHorizontal: space[4],
    paddingVertical: space[2],
  },
  memberText: { flex: 1 },
});
