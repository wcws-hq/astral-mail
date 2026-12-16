/** The attachments of the draft as chips: name, size or progress, a retry after a failed upload, and remove. */
import { StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, radius, space } from '@/theme/tokens';
import { Icon, IconButton, Text, useMotion } from '@/ui';
import { describeItem, type AttachmentItem } from './attachments';

interface AttachmentListProps {
  items: AttachmentItem[];
  onRemove: (id: string) => void;
  onRetry: (id: string) => void;
}

export function AttachmentList({ items, onRemove, onRetry }: AttachmentListProps) {
  const { palette } = useTheme();
  const motion = useMotion();
  if (items.length === 0) return null;
  return (
    <View style={styles.list} accessibilityLabel="Attachments">
      {items.map((item) => {
        const failed = item.status === 'error';
        const percent = Math.round(item.progress * 100);
        return (
          <Animated.View
            key={item.id}
            entering={motion.entering}
            exiting={motion.exiting}
            layout={motion.layout}
            style={[
              styles.chip,
              { borderColor: failed ? palette.danger : palette.border, backgroundColor: palette.surface },
            ]}
          >
            <Icon name="paperclip" size={16} color={palette.text2} />
            <View style={styles.text}>
              <Text variant="label" numberOfLines={1}>
                {item.filename}
              </Text>
              {failed ? (
                <Text variant="caption" color="danger" numberOfLines={2} accessibilityLiveRegion="polite">
                  {item.error ?? 'The file could not be uploaded.'}
                </Text>
              ) : (
                <Text variant="caption" color="muted" numberOfLines={1}>
                  {describeItem(item)}
                </Text>
              )}
            </View>
            {failed && item.source ? (
              <IconButton
                icon="refresh"
                label={`Try uploading ${item.filename} again`}
                size={18}
                style={styles.action}
                onPress={() => {
                  onRetry(item.id);
                }}
              />
            ) : null}
            <IconButton
              icon="x"
              label={`Remove ${item.filename}`}
              size={18}
              style={styles.action}
              onPress={() => {
                onRemove(item.id);
              }}
            />
            {item.status === 'uploading' ? (
              <View
                accessibilityRole="progressbar"
                accessibilityLabel={`Uploading ${item.filename}`}
                accessibilityValue={{ min: 0, max: 100, now: percent }}
                style={[styles.track, { backgroundColor: palette.surface3 }]}
              >
                <View style={[styles.fill, { backgroundColor: palette.accent, width: `${percent}%` }]} />
              </View>
            ) : null}
          </Animated.View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  list: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space[2],
    paddingHorizontal: space[4],
    paddingVertical: space[3],
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[2],
    minHeight: MIN_TARGET,
    maxWidth: '100%',
    paddingLeft: space[3],
    borderRadius: radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  text: { flexShrink: 1, gap: 1, paddingVertical: space[1] },
  action: { width: 36, height: MIN_TARGET },
  track: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 3 },
  fill: { height: 3 },
});
