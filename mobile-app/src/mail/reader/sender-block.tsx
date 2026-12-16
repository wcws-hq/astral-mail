import { Pressable, StyleSheet, View } from 'react-native';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, space } from '@/theme/tokens';
import { Avatar, Chip, Icon, Text } from '@/ui';
import { chipTheme } from '../label-colors';
import type { Address, Label } from '../messages';
import type { HeaderAddresses } from '../parts';
import { personText, recipientLines, recipientSummary, senderName, type ReaderTag } from './header-model';

interface SenderBlockProps {
  subject: string;
  sender: Address;
  addresses: HeaderAddresses;
  ownEmail: string;
  date: string;
  labels: Label[];
  tags: ReaderTag[];
  expanded: boolean;
  onToggle: () => void;
}

/** The subject, who sent the message, who got it (with all recipients one tap away), its date, labels and tags. */
export function SenderBlock({
  subject,
  sender,
  addresses,
  ownEmail,
  date,
  labels,
  tags,
  expanded,
  onToggle,
}: SenderBlockProps) {
  const { palette, scheme } = useTheme();
  const lines = recipientLines(addresses);
  const summary = recipientSummary(addresses.to, ownEmail);
  return (
    <View style={styles.block}>
      <Text variant="title" accessibilityRole="header" selectable testID="reader-subject">
        {subject}
      </Text>
      {labels.length > 0 || tags.length > 0 ? (
        <View style={styles.chips} testID="reader-chips">
          {labels.map((label) => {
            const look = chipTheme(label.color, scheme);
            return (
              <Chip
                key={label.id}
                label={label.name}
                compact
                dot={look.dot}
                textColor={look.text}
                backgroundColor={look.bg}
              />
            );
          })}
          {tags.map((tag) => (
            <Chip key={tag.id} label={tag.text} compact icon={tag.id === 'attachments' ? 'paperclip' : undefined} />
          ))}
        </View>
      ) : null}
      <View style={styles.sender}>
        <Avatar name={sender.name} email={sender.email} size={40} />
        <View style={styles.names}>
          <Text variant="bodyMedium" numberOfLines={1} testID="reader-sender-name">
            {senderName(sender)}
          </Text>
          {sender.name && sender.email ? (
            <Text variant="caption" color="muted" numberOfLines={1} selectable>
              {sender.email}
            </Text>
          ) : null}
        </View>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${summary}. ${date}`}
        accessibilityHint={expanded ? 'Hides the full recipient list' : 'Shows the full recipient list'}
        accessibilityState={{ expanded }}
        onPress={onToggle}
        style={styles.toggle}
        testID="reader-details-toggle"
      >
        <View style={styles.summary}>
          <Text variant="caption" color="text2" numberOfLines={expanded ? undefined : 1}>
            {summary}
          </Text>
          <Text variant="caption" color="muted">
            {date}
          </Text>
        </View>
        <Icon name={expanded ? 'chevron-up' : 'chevron-down'} size={18} color={palette.muted} />
      </Pressable>
      {expanded ? (
        <View style={styles.details} testID="reader-details">
          {lines.map((line) => (
            <View key={line.label} style={styles.line}>
              <Text variant="caption" color="muted" style={styles.lineLabel}>
                {line.label}
              </Text>
              <View style={styles.people}>
                {line.people.map((person, index) => (
                  <Text key={`${person.email}-${index}`} variant="caption" selectable>
                    {personText(person)}
                  </Text>
                ))}
              </View>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { gap: space[3] },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space[2] },
  sender: { flexDirection: 'row', alignItems: 'center', gap: space[3] },
  names: { flex: 1, gap: 2 },
  toggle: { flexDirection: 'row', alignItems: 'center', gap: space[2], minHeight: MIN_TARGET },
  summary: { flex: 1, gap: 2 },
  details: { gap: space[2] },
  line: { flexDirection: 'row', gap: space[3] },
  lineLabel: { width: 56 },
  people: { flex: 1, gap: 2 },
});
