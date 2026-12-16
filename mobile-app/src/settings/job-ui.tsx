/** What the Scheduled and Reminders screens share: the page with its states, a job card, a status chip and the details sheet. */
import type { ReactElement, ReactNode } from 'react';
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { isOfflineError, describeError } from '@/core/errors';
import { useConnectivity } from '@/core/connectivity';
import type { DetailModel } from '@/mail/scheduled-model';
import { useTheme } from '@/theme/provider';
import { radius, space } from '@/theme/tokens';
import { Banner, Button, Chip, EmptyState, Header, Screen, Sheet, Skeleton, Text } from '@/ui';
import { toneColors } from './settings-model';
import { goBack } from './settings-ui';

export function StatusChip({ label, tone }: { label: string; tone: string }) {
  const { palette } = useTheme();
  const { fg, bg } = toneColors(tone, palette);
  return <Chip compact label={label} textColor={fg} backgroundColor={bg} />;
}

interface SetupNoticeProps {
  text: string;
  /** Opens the settings page of the web app, where background access is set up. */
  onOpenWeb: (() => void) | null;
}

/** Background access is missing: what it is, what that means, and where to set it up. */
export function SetupNotice({ text, onOpenWeb }: SetupNoticeProps) {
  return (
    <View style={styles.fact}>
      <Text variant="bodyMedium">Set up background access</Text>
      <Banner
        tone="warning"
        icon="info"
        text={text}
        {...(onOpenWeb ? { actionLabel: 'Open web settings', onAction: onOpenWeb } : {})}
      />
    </View>
  );
}

interface JobCardProps {
  sender: string;
  subject: string;
  label: string;
  tone: string;
  when: string;
  hint: string;
  accessibilityLabel: string;
  quick: { label: string; busy: boolean; onPress: () => void } | null;
  onOpen: () => void;
  testID?: string;
}

/** One scheduled message or reminder: who, what, when and its state; tapping opens the details. */
export function JobCard({
  sender,
  subject,
  label,
  tone,
  when,
  hint,
  accessibilityLabel,
  quick,
  onOpen,
  testID,
}: JobCardProps) {
  const { palette } = useTheme();
  return (
    <View style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]} testID={testID}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityHint="Opens the details"
        onPress={onOpen}
        style={({ pressed }) => [styles.open, { backgroundColor: pressed ? palette.hover : 'transparent' }]}
      >
        <View style={styles.line}>
          <Text variant="bodyMedium" numberOfLines={1} style={styles.grow}>
            {sender}
          </Text>
          <StatusChip label={label} tone={tone} />
        </View>
        <Text numberOfLines={2}>{subject}</Text>
        <Text variant="caption" color="muted">
          {hint ? `${when}, ${hint}` : when}
        </Text>
      </Pressable>
      {quick ? (
        <View style={[styles.quick, { borderTopColor: palette.border }]}>
          <Button label={quick.label} variant="ghost" loading={quick.busy} onPress={quick.onPress} />
        </View>
      ) : null}
    </View>
  );
}

interface FilterOption {
  id: string;
  label: string;
}

interface JobsPageProps<T> {
  title: string;
  data: T[];
  keyOf: (item: T) => string;
  renderItem: (item: T) => ReactElement;
  /** The words above the list: how many there are. */
  counter: string;
  filters: FilterOption[];
  filter: string;
  onFilter: (id: string) => void;
  /** A notice above the list (background access). */
  notice?: ReactNode;
  loading: boolean;
  error: unknown;
  refreshing: boolean;
  onRefresh: () => void;
  empty: { icon: 'clock'; title: string; text: string };
  testID?: string;
}

/** The page of a job list with its honest states: loading, offline, failed, empty, filtered to nothing. */
export function JobsPage<T>({
  title,
  data,
  keyOf,
  renderItem,
  counter,
  filters,
  filter,
  onFilter,
  notice,
  loading,
  error,
  refreshing,
  onRefresh,
  empty,
  testID,
}: JobsPageProps<T>) {
  const { palette } = useTheme();
  const offline = useConnectivity((state) => state.offline);
  const failed = error !== null && error !== undefined;
  const header = (
    <View style={styles.head}>
      {offline ? (
        <Banner tone="warning" icon="info" text="You are offline. This is what was saved on this phone." />
      ) : null}
      {failed && data.length > 0 && !offline ? (
        <Banner
          tone="error"
          icon="alert-triangle"
          text={describeError(error)}
          actionLabel="Try again"
          onAction={onRefresh}
        />
      ) : null}
      {notice}
      {data.length > 0 || filter !== 'all' ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filters}>
          {filters.map((option) => (
            <Chip
              key={option.id}
              label={option.label}
              selected={option.id === filter}
              onPress={() => {
                onFilter(option.id);
              }}
            />
          ))}
        </ScrollView>
      ) : null}
      {counter ? (
        <Text variant="caption" color="muted" accessibilityLiveRegion="polite">
          {counter}
        </Text>
      ) : null}
    </View>
  );
  let placeholder: ReactElement | null = null;
  if (loading) {
    placeholder = (
      <View style={styles.skeletons} accessibilityLabel="Loading" accessibilityRole="progressbar">
        <Skeleton height={88} radius={radius.card} />
        <Skeleton height={88} radius={radius.card} />
        <Skeleton height={88} radius={radius.card} />
      </View>
    );
  } else if (failed && data.length === 0) {
    placeholder = (
      <EmptyState
        icon="clock"
        title={isOfflineError(error) ? 'Cannot reach the server' : 'Could not load'}
        text={describeError(error)}
        actionLabel="Try again"
        onAction={onRefresh}
      />
    );
  } else if (data.length === 0) {
    placeholder =
      filter === 'all' ? (
        <EmptyState {...empty} />
      ) : (
        <EmptyState icon="clock" title="Nothing matches" text="Choose All to see everything." />
      );
  }
  return (
    <Screen testID={testID}>
      <Header title={title} onBack={goBack} />
      <FlatList
        data={placeholder ? [] : data}
        keyExtractor={keyOf}
        renderItem={({ item }) => renderItem(item)}
        ListHeaderComponent={header}
        ListEmptyComponent={placeholder ?? undefined}
        contentContainerStyle={styles.list}
        ItemSeparatorComponent={Gap}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={palette.muted} />}
      />
    </Screen>
  );
}

function Gap() {
  return <View style={styles.gap} />;
}

interface JobDetailSheetProps {
  detail: DetailModel | null;
  onClose: () => void;
  onAction: (id: string) => void;
  busy: boolean;
}

/** The details of one job: facts, notes and the actions that are possible for it. */
export function JobDetailSheet({ detail, onClose, onAction, busy }: JobDetailSheetProps) {
  return (
    <Sheet visible={detail !== null} onClose={onClose} title={detail?.eyebrow}>
      {detail ? (
        <ScrollView style={styles.sheet} contentContainerStyle={styles.sheetBody}>
          <Text variant="title" accessibilityRole="header">
            {detail.title}
          </Text>
          <View style={styles.chips}>
            {detail.chips.map((chip) => (
              <StatusChip key={chip.label} label={chip.label} tone={chip.tone} />
            ))}
          </View>
          {detail.facts.map((fact) => (
            <View key={fact.label} style={styles.fact}>
              <Text variant="label" color="muted">
                {fact.label}
              </Text>
              {fact.text ? <Text>{fact.text}</Text> : null}
              {fact.chips ? (
                <View style={styles.chips}>
                  {fact.chips.map((chip, index) => (
                    <Chip key={`${chip}-${index}`} compact label={chip} />
                  ))}
                </View>
              ) : null}
              {fact.hint ? (
                <Text variant="caption" color="text2">
                  {fact.hint}
                </Text>
              ) : null}
            </View>
          ))}
          {detail.notes.map((note, index) => (
            <Banner
              key={index}
              tone={note.tone === 'error' ? 'error' : 'neutral'}
              icon={note.tone === 'error' ? 'alert-triangle' : 'info'}
              text={note.text}
            />
          ))}
          {detail.footnote ? (
            <Text variant="caption" color="muted">
              {detail.footnote}
            </Text>
          ) : null}
          <View style={styles.actions}>
            {detail.actions.map((action) => (
              <Button
                key={action.id}
                label={action.label}
                variant={action.primary ? 'primary' : action.id === 'remove' ? 'danger' : 'secondary'}
                disabled={busy}
                onPress={() => {
                  onAction(action.id);
                }}
              />
            ))}
          </View>
        </ScrollView>
      ) : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  list: { padding: space[4], paddingBottom: space[10], flexGrow: 1 },
  head: { gap: space[3], paddingBottom: space[3] },
  filters: { gap: space[2] },
  skeletons: { gap: space[3] },
  gap: { height: space[3] },
  card: { borderRadius: radius.card, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  open: { padding: space[4], gap: space[1], minHeight: 44 },
  line: { flexDirection: 'row', alignItems: 'center', gap: space[2] },
  grow: { flex: 1 },
  quick: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: space[2], alignItems: 'flex-start' },
  sheet: { maxHeight: 520 },
  sheetBody: { gap: space[3], padding: space[4], paddingBottom: space[6] },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space[2] },
  fact: { gap: space[1] },
  actions: { gap: space[2], marginTop: space[2] },
});
