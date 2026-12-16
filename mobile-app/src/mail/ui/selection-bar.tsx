import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useTheme } from '@/theme/provider';
import { HAIRLINE, space } from '@/theme/tokens';
import { Header, IconButton, ListRow, Sheet, Text } from '@/ui';
import type { BulkState } from './selection-model';

interface SelectionHeaderProps {
  count: number;
  total: number;
  onClose: () => void;
  onToggleAll: () => void;
}

/** The header while messages are selected: how many, select all, and a way out. */
export function SelectionHeader({ count, total, onClose, onToggleAll }: SelectionHeaderProps) {
  const all = count >= total && total > 0;
  return (
    <Header
      left={<IconButton icon="x" label="Cancel selection" onPress={onClose} testID="selection-close" />}
      right={
        <IconButton
          icon="check-square"
          label={all ? 'Unselect all' : 'Select all'}
          onPress={onToggleAll}
          active={all}
          testID="selection-all"
        />
      }
    >
      <Text variant="heading" style={styles.count} accessibilityLiveRegion="polite" testID="selection-count">
        {`${count} selected`}
      </Text>
    </Header>
  );
}

interface SelectionActionsProps {
  state: BulkState;
  inTrash: boolean;
  /** Archiving makes no sense inside the archive. */
  canArchive: boolean;
  /** 'not-spam' inside the spam folder, 'report' elsewhere. */
  spam: 'report' | 'not-spam';
  canSnooze: boolean;
  onArchive: () => void;
  onTrash: () => void;
  onRead: () => void;
  onStar: () => void;
  onMove: () => void;
  onLabel: () => void;
  onSpam: () => void;
  onSnooze: () => void;
}

/** The bar of actions for the selected messages. The less common ones are behind More. */
export function SelectionActions({
  state,
  inTrash,
  canArchive,
  spam,
  canSnooze,
  onArchive,
  onTrash,
  onRead,
  onStar,
  onMove,
  onLabel,
  onSpam,
  onSnooze,
}: SelectionActionsProps) {
  const { palette } = useTheme();
  const [more, setMore] = useState(false);
  return (
    <View
      accessibilityRole="toolbar"
      accessibilityLabel="Actions for selected messages"
      style={[styles.bar, { backgroundColor: palette.surface, borderTopColor: palette.border }]}
    >
      {canArchive ? <IconButton icon="archive" label="Archive" onPress={onArchive} testID="bulk-archive" /> : null}
      <IconButton icon="trash" label={inTrash ? 'Delete' : 'Move to trash'} onPress={onTrash} testID="bulk-trash" />
      <IconButton
        icon={state.allRead ? 'mail' : 'mail-open'}
        label={state.allRead ? 'Mark unread' : 'Mark read'}
        onPress={onRead}
        testID="bulk-read"
      />
      <IconButton
        icon="star"
        label={state.allStarred ? 'Remove star' : 'Star'}
        onPress={onStar}
        filled={state.allStarred}
        active={state.allStarred}
        testID="bulk-star"
      />
      <IconButton icon="folder" label="Move to folder" onPress={onMove} testID="bulk-move" />
      <IconButton icon="tag" label="Label" onPress={onLabel} testID="bulk-label" />
      <IconButton
        icon="more"
        label="More actions"
        onPress={() => {
          setMore(true);
        }}
        testID="bulk-more"
      />
      <Sheet
        visible={more}
        onClose={() => {
          setMore(false);
        }}
        title="More actions"
      >
        <ListRow
          icon="shield-alert"
          title={spam === 'report' ? 'Report spam' : 'Not spam'}
          onPress={() => {
            setMore(false);
            onSpam();
          }}
          testID="bulk-spam"
        />
        {canSnooze ? (
          <ListRow
            icon="clock"
            title="Snooze"
            onPress={() => {
              setMore(false);
              onSnooze();
            }}
            testID="bulk-snooze"
          />
        ) : null}
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  count: { flex: 1, paddingHorizontal: space[2] },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    borderTopWidth: HAIRLINE,
    paddingHorizontal: space[1],
  },
});
