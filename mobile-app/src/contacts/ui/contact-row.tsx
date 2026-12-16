import { memo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { useTheme } from '@/theme/provider';
import { HAIRLINE, space } from '@/theme/tokens';
import { Icon, Skeleton, Text } from '@/ui';
import type { CardSummary } from '../cards';
import { ContactAvatar, GroupAvatar } from './contact-avatar';
import type { RowItem } from './list-model';

const AVATAR = 40;
/** Room kept at the right edge for the A-Z rail. */
const RAIL_ROOM = space[6] + space[1];

interface ContactRowProps {
  item: RowItem;
  /** The A-Z rail is showing, so the text stops short of it. */
  railInset: boolean;
  onOpen: (card: CardSummary) => void;
}

/** One contact: avatar, name, one line of detail, and a hairline under the text (not under the avatar). */
export const ContactRow = memo(function ContactRow({ item, railInset, onOpen }: ContactRowProps) {
  const { palette } = useTheme();
  const { card, model } = item;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={model.label}
      onPress={() => {
        onOpen(card);
      }}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? palette.hover : palette.bg }]}
      testID={`contact-${card.id}`}
    >
      {model.isGroup ? (
        <GroupAvatar size={AVATAR} />
      ) : (
        <ContactAvatar
          name={card.name}
          email={card.email}
          size={AVATAR}
          photo={card.hasPhoto ? { bookId: card.bookId, id: card.id } : undefined}
        />
      )}
      <View
        style={[
          styles.body,
          {
            borderBottomColor: item.last ? 'transparent' : palette.border,
            paddingRight: railInset ? RAIL_ROOM : space[4],
          },
        ]}
      >
        <Text variant="bodyMedium" numberOfLines={1}>
          {card.name}
        </Text>
        {model.isGroup ? (
          <View style={styles.group}>
            <Icon name="users" size={14} color={palette.muted} />
            <Text variant="caption" color="muted">
              Group
            </Text>
          </View>
        ) : model.secondary !== '' ? (
          <Text variant="body" color="text2" numberOfLines={1}>
            {model.secondary}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
});

/** Rows that stand in for contacts while the list loads. */
export function ContactListSkeleton({ rows = 9 }: { rows?: number }) {
  return (
    <View accessible accessibilityLabel="Loading contacts" accessibilityRole="progressbar" style={styles.skeleton}>
      {Array.from({ length: rows }, (_unused, index) => (
        <View key={index} style={styles.row}>
          <Skeleton width={AVATAR} height={AVATAR} radius={AVATAR / 2} />
          <View style={styles.lines}>
            <Skeleton width={index % 2 === 0 ? '50%' : '38%'} />
            <Skeleton width={index % 3 === 0 ? '70%' : '55%'} height={12} />
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: space[3], paddingLeft: space[4] },
  body: {
    flex: 1,
    minHeight: 56,
    justifyContent: 'center',
    paddingVertical: space[2],
    borderBottomWidth: HAIRLINE,
  },
  group: { flexDirection: 'row', alignItems: 'center', gap: space[1] },
  skeleton: { paddingTop: space[2] },
  lines: { flex: 1, gap: space[2], paddingVertical: space[3] },
});
