import { memo, useMemo } from 'react';
import { Pressable, StyleSheet, View, useWindowDimensions, type AccessibilityActionEvent } from 'react-native';
import type { SwipeAction } from '@/settings/preferences';
import { chipTheme } from '@/mail/label-colors';
import { useTheme } from '@/theme/provider';
import { HAIRLINE, MIN_TARGET, space } from '@/theme/tokens';
import { Avatar, Chip, Icon, IconButton, Skeleton, Text } from '@/ui';
import type { ListRow } from '../message-list';
import type { Label } from '../messages';
import { rowModel, type RowModel } from './message-row-model';
import { removesRow, rowActions, swipeSpec, type RowActionName, type SwipeDirection } from './selection-model';
import { RowExit } from './row-exit';
import { SwipeRow } from './swipe-row';

const AVATAR = 40;
/** Text size factor above which the date goes under the subject. */
const LARGE_TEXT = 1.25;
const INDENT = space[3];

export interface MessageRowProps {
  row: ListRow;
  /** Sent and Drafts show who the message went to. */
  showRecipient: boolean;
  labels: readonly Label[];
  /** The list is grouped into conversations. */
  threads: boolean;
  /** This row's conversation shows only its first message. */
  collapsed: boolean;
  selecting: boolean;
  selected: boolean;
  /** What a swipe to the left and to the right does (the person's settings). */
  swipeLeft: SwipeAction;
  swipeRight: SwipeAction;
  inTrash: boolean;
  inArchive: boolean;
  /** The mailbox has an Archive folder to move to. */
  hasArchive: boolean;
  snoozable: boolean;
  /** Null while the row stays; a number while it slides out as part of a bulk action (the delay before it starts). */
  leaveAfter: number | null;
  /** These take the row itself, so one set of functions serves every row and rows are not redrawn for a new closure. */
  onOpen: (row: ListRow) => void;
  onLongPress: (row: ListRow) => void;
  onToggleStar: (row: ListRow) => void;
  onToggleThread: (row: ListRow) => void;
  /** A swipe went all the way: `direction` is the way the finger moved. */
  onSwipe: (row: ListRow, direction: SwipeDirection) => void;
  onAction: (row: ListRow, name: RowActionName) => void;
}

const NO_COLLAPSED: ReadonlySet<string> = new Set();

function Pending() {
  return (
    <View style={styles.pending} accessibilityLabel="Loading message" accessible>
      <Skeleton width={AVATAR} height={AVATAR} radius={AVATAR / 2} />
      <View style={styles.pendingLines}>
        <Skeleton width="45%" />
        <Skeleton width="80%" />
      </View>
    </View>
  );
}

function RowBody({ model, selecting, selected }: { model: RowModel; selecting: boolean; selected: boolean }) {
  const { palette, scheme } = useTheme();
  // At large text sizes the date no longer fits beside the sender without cutting the name, so it moves under the subject.
  const stacked = useWindowDimensions().fontScale > LARGE_TEXT;
  const weight = model.unread ? 'bodyMedium' : 'body';
  return (
    <>
      {selecting ? (
        <View
          style={[
            styles.check,
            {
              borderColor: selected ? palette.accent : palette.muted,
              backgroundColor: selected ? palette.accent : 'transparent',
            },
          ]}
        >
          {selected ? <Icon name="check" size={20} color={palette.onAccent} strokeWidth={2.25} /> : null}
        </View>
      ) : (
        <Avatar name={model.avatarName} email={model.avatarEmail} size={AVATAR} />
      )}
      <View style={styles.text}>
        <View style={styles.line}>
          {model.unread ? <View style={[styles.dot, { backgroundColor: palette.accent }]} /> : null}
          <Text variant={weight} numberOfLines={1} style={styles.flex}>
            {model.primary}
          </Text>
          {stacked ? null : (
            <Text variant="caption" color={model.unread ? 'text' : 'muted'} numberOfLines={1}>
              {model.date}
            </Text>
          )}
        </View>
        <View style={styles.line}>
          <Text variant="body" color={model.unread ? 'text' : 'text2'} numberOfLines={1} style={styles.flex}>
            {model.subject}
          </Text>
          {model.hasAttachment ? <Icon name="paperclip" size={16} color={palette.muted} /> : null}
        </View>
        {stacked ? (
          <Text variant="caption" color={model.unread ? 'text' : 'muted'} numberOfLines={1}>
            {model.date}
          </Text>
        ) : null}
        {model.labels.length > 0 ? (
          <View style={styles.chips}>
            {model.labels.map((label) => {
              const colors = chipTheme(label.color, scheme);
              return (
                <Chip
                  key={label.id}
                  label={label.name}
                  compact
                  dot={colors.dot}
                  textColor={colors.text}
                  backgroundColor={colors.bg}
                />
              );
            })}
            {model.moreLabels > 0 ? (
              <Text variant="caption" color="muted">
                {`+${model.moreLabels}`}
              </Text>
            ) : null}
          </View>
        ) : null}
      </View>
    </>
  );
}

/** Rows only change when something they show changes: the message, the selection, the settings. */
function same(a: MessageRowProps, b: MessageRowProps): boolean {
  if (a.row.key !== b.row.key || a.row.message !== b.row.message || a.row.entry !== b.row.entry) return false;
  for (const name of Object.keys(a) as (keyof MessageRowProps)[]) {
    if (name !== 'row' && !Object.is(a[name], b[name])) return false;
  }
  return true;
}

/** One row of the message list: avatar, sender, subject, date, labels, the star, and swipe actions. */
export const MessageRow = memo(function MessageRow({
  row,
  showRecipient,
  labels,
  threads,
  collapsed,
  selecting,
  selected,
  swipeLeft,
  swipeRight,
  inTrash,
  inArchive,
  hasArchive,
  snoozable,
  leaveAfter,
  onOpen,
  onLongPress,
  onToggleStar,
  onToggleThread,
  onSwipe,
  onAction,
}: MessageRowProps) {
  const { palette } = useTheme();
  const message = row.message;
  const entry = row.entry;
  const model = useMemo(
    () =>
      rowModel(
        { key: row.key, ref: row.ref, folderId: row.folderId, folderName: row.folderName, entry, message },
        {
          showRecipient,
          labels,
          threads,
          collapsed: collapsed ? new Set([String(entry.uid)]) : NO_COLLAPSED,
        },
      ),
    [row.key, row.ref, row.folderId, row.folderName, entry, message, showRecipient, labels, threads, collapsed],
  );
  const read = message?.read ?? false;
  const starred = message?.flagged ?? false;
  const left = swipeSpec(swipeLeft, { read, inTrash, inArchive, snoozable });
  const right = swipeSpec(swipeRight, { read, inTrash, inArchive, snoozable });
  const actions = useMemo(
    () => rowActions({ read, inTrash, inArchive, snoozable, starred }),
    [read, inTrash, inArchive, snoozable, starred],
  );
  if (!model.loaded) return <Pending />;

  const content = (
    <View
      style={[
        styles.row,
        { backgroundColor: selected ? palette.accentSoft : palette.bg, borderBottomColor: palette.borderSoft },
      ]}
    >
      <Pressable
        accessibilityRole={selecting ? 'checkbox' : 'button'}
        accessibilityLabel={model.accessibilityLabel}
        accessibilityState={selecting ? { checked: selected } : {}}
        accessibilityHint={
          selecting ? 'Double tap to select or unselect' : 'Opens the message. Touch and hold to select.'
        }
        accessibilityActions={actions}
        onAccessibilityAction={(event: AccessibilityActionEvent) => {
          onAction(row, event.nativeEvent.actionName as RowActionName);
        }}
        onPress={() => {
          onOpen(row);
        }}
        onLongPress={() => {
          onLongPress(row);
        }}
        delayLongPress={350}
        style={({ pressed }) => [
          styles.main,
          { paddingLeft: space[4] + model.level * INDENT, backgroundColor: pressed ? palette.hover : 'transparent' },
        ]}
        testID={`row-${model.uid}`}
      >
        <RowBody model={model} selecting={selecting} selected={selected} />
      </Pressable>
      {model.thread ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            model.thread.collapsed
              ? `Show ${model.thread.count} messages of this conversation`
              : `Hide replies of this conversation`
          }
          accessibilityState={{ expanded: !model.thread.collapsed }}
          onPress={() => {
            onToggleThread(row);
          }}
          hitSlop={4}
          style={({ pressed }) => [styles.thread, pressed && { backgroundColor: palette.hover }]}
          testID={`thread-${model.uid}`}
        >
          <Text variant="label" color="text2">
            {model.thread.count}
          </Text>
          <Icon name={model.thread.collapsed ? 'chevron-right' : 'chevron-down'} size={14} color={palette.muted} />
        </Pressable>
      ) : null}
      <IconButton
        icon="star"
        label={model.flagged ? 'Remove star' : 'Star'}
        onPress={() => {
          onToggleStar(row);
        }}
        filled={model.flagged}
        active={model.flagged}
        testID={`star-${model.uid}`}
      />
    </View>
  );

  const exits = (action: SwipeAction): boolean => removesRow(action) && (action !== 'archive' || hasArchive);
  const swipeable = !selecting && (left !== null || right !== null);
  return (
    <RowExit leaveAfter={leaveAfter}>
      {swipeable ? (
        <SwipeRow
          left={left}
          right={right}
          leftRemoves={left !== null && exits(swipeLeft)}
          rightRemoves={right !== null && exits(swipeRight)}
          enabled
          resetKey={row.key}
          onCommit={(direction) => {
            onSwipe(row, direction);
          }}
        >
          {content}
        </SwipeRow>
      ) : (
        content
      )}
    </RowExit>
  );
}, same);

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', borderBottomWidth: HAIRLINE, paddingRight: space[1] },
  main: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[3],
    paddingVertical: space[3],
    minHeight: 72,
    paddingRight: space[2],
  },
  text: { flex: 1, gap: 2 },
  line: { flexDirection: 'row', alignItems: 'center', gap: space[2] },
  flex: { flex: 1 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  chips: { flexDirection: 'row', alignItems: 'center', gap: space[1] + 2, paddingTop: 2, overflow: 'hidden' },
  check: {
    width: AVATAR,
    height: AVATAR,
    borderRadius: AVATAR / 2,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  thread: {
    minWidth: MIN_TARGET,
    minHeight: MIN_TARGET,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  pending: {
    flexDirection: 'row',
    gap: space[3],
    paddingHorizontal: space[4],
    paddingVertical: space[3],
    alignItems: 'center',
  },
  pendingLines: { flex: 1, gap: space[2] },
});
