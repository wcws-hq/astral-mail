import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import { useTheme } from '@/theme/provider';
import { MIN_TARGET, radius, space } from '@/theme/tokens';
import { Icon, IconButton, Text } from '@/ui';
import { describeFile, type AttachmentEntry } from '../attachment-model';
import { attachmentAction, iconForCategory } from './attachment-actions';
import { attachmentCountText } from './header-model';
import type { FileState } from './use-attachments';

interface AttachmentsListProps {
  entries: AttachmentEntry[];
  states: Readonly<Record<number, FileState>>;
  onOpen: (entry: AttachmentEntry) => void;
  onShare: (entry: AttachmentEntry) => void;
}

const IDLE: FileState = { status: 'idle' };

function statusLine(state: FileState): string | null {
  if (state.status === 'loading')
    return state.progress === null ? 'Downloading' : `Downloading ${Math.round(state.progress * 100)}%`;
  if (state.status === 'error') return `${state.message} Tap to try again.`;
  return null;
}

/** One card per attachment: what it is, how big, and a tap to open it or share it. */
export function AttachmentsList({ entries, states, onOpen, onShare }: AttachmentsListProps) {
  const { palette } = useTheme();
  if (entries.length === 0) return null;
  return (
    <View style={styles.list} testID="attachments">
      <Text variant="label" color="text2" accessibilityRole="header">
        {attachmentCountText(entries.length)}
      </Text>
      {entries.map((entry) => {
        const state = states[entry.index] ?? IDLE;
        const loading = state.status === 'loading';
        const usable = attachmentAction(entry) !== 'none';
        const status = statusLine(state);
        return (
          <View
            key={entry.index}
            style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${entry.label}, ${describeFile(entry)}`}
              accessibilityHint={usable ? 'Downloads and opens the attachment' : 'This attachment cannot be opened'}
              accessibilityState={{ disabled: !usable || loading, busy: loading }}
              disabled={!usable || loading}
              onPress={() => {
                onOpen(entry);
              }}
              style={styles.main}
              testID={`attachment-${entry.index}`}
            >
              <View style={[styles.tile, { backgroundColor: palette.surface2 }]}>
                {loading ? (
                  <ActivityIndicator color={palette.accent} />
                ) : (
                  <Icon name={iconForCategory(entry.category)} size={20} color={palette.text2} />
                )}
              </View>
              <View style={styles.text}>
                <Text numberOfLines={2}>{entry.label}</Text>
                <Text variant="caption" color={state.status === 'error' ? 'danger' : 'muted'}>
                  {status ?? describeFile(entry)}
                </Text>
              </View>
            </Pressable>
            {usable ? (
              <IconButton
                icon="share"
                label={`Share ${entry.label}`}
                disabled={loading}
                onPress={() => {
                  onShare(entry);
                }}
                testID={`attachment-share-${entry.index}`}
              />
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: space[2] },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.card,
    paddingRight: space[1],
  },
  main: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[3],
    minHeight: MIN_TARGET + space[4],
    padding: space[3],
  },
  tile: { width: 40, height: 40, borderRadius: radius.control, alignItems: 'center', justifyContent: 'center' },
  text: { flex: 1, gap: 2 },
});
