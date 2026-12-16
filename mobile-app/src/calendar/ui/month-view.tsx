import { useMemo, type ReactNode } from 'react';
import {
  Animated,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
  type AccessibilityActionEvent,
} from 'react-native';
import { useTheme } from '@/theme/provider';
import { HAIRLINE, space } from '@/theme/tokens';
import { Button, EmptyState, Skeleton, Text } from '@/ui';
import { dayKey } from '../dates';
import { useEventsInRange } from '../queries';
import type { CalendarEvent } from '../listing';
import { periodDate, visibleRange, type CalendarState } from './calendar-model';
import { EventRow } from './event-row';
import { buildMonth, type MonthCell } from './month-model';
import { newEventOn, openEvent } from './navigation';
import { dayEntries, eventRow } from './row-model';
import type { CalendarContext } from './use-calendar-context';
import { usePullRefresh } from './use-pull-refresh';
import { useSwipeStep } from './use-swipe-step';

const NO_EVENTS: CalendarEvent[] = [];
const CELL_HEIGHT = 52;
const DOT = 5;
const DAY_CIRCLE = 28;
const WEEK_NUMBER_WIDTH = 24;

interface MonthViewProps {
  ctx: CalendarContext;
  state: CalendarState;
  onSelect: (day: Date) => void;
  onStep: (direction: -1 | 1) => void;
}

function DayCell({ cell, onPress }: { cell: MonthCell; onPress: (day: Date) => void }) {
  const { palette } = useTheme();
  const selectedOnly = cell.isSelected && !cell.isToday;
  let color: string = cell.inMonth ? palette.text : palette.muted;
  if (cell.isToday) color = palette.onAccent;
  else if (selectedOnly) color = palette.accent;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={cell.label}
      accessibilityState={{ selected: cell.isSelected }}
      onPress={() => {
        onPress(cell.day);
      }}
      style={styles.cell}
      testID={`day-${cell.key}`}
    >
      <View
        style={[
          styles.circle,
          cell.isToday && { backgroundColor: palette.accent },
          selectedOnly && {
            backgroundColor: palette.accentSoft,
            borderColor: palette.accentBorder,
            borderWidth: HAIRLINE,
          },
        ]}
      >
        <Text variant={cell.isToday || cell.isSelected ? 'bodyMedium' : 'body'} color={color}>
          {cell.number}
        </Text>
      </View>
      <View style={styles.dots}>
        {cell.dots.map((dot, index) => (
          <View key={index} style={[styles.dot, { backgroundColor: dot, opacity: cell.inMonth ? 1 : 0.5 }]} />
        ))}
        {cell.more ? (
          <Text variant="caption" color="muted" style={styles.more}>
            +
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

/** The month: a grid of days with a dot per event, and the selected day's events below it. */
export function MonthView({ ctx, state, onSelect, onStep }: MonthViewProps) {
  const { palette } = useTheme();
  const { settings, fmt, colorOf, today } = ctx;
  const date = useMemo(() => periodDate(state, settings.firstDay), [state, settings.firstDay]);
  const range = useMemo(() => visibleRange('month', date, settings.firstDay), [date, settings.firstDay]);
  const query = useEventsInRange(range?.first ?? date, range?.last ?? date, 'month');
  const events = query.data ?? NO_EVENTS;
  const swipe = useSwipeStep(onStep);
  const { refreshing, onRefresh } = usePullRefresh(query.refetch);

  const month = useMemo(
    () => buildMonth({ date, selected: state.selected, today, events, colorOf, settings, fmt }),
    [date, state.selected, today, events, colorOf, settings, fmt],
  );
  const rows = useMemo(
    () => dayEntries(events, state.selected).map((entry) => eventRow(entry, colorOf(entry.event.pid), fmt)),
    [events, state.selected, colorOf, fmt],
  );

  const onAction = (event: AccessibilityActionEvent): void => {
    if (event.nativeEvent.actionName === 'increment') onStep(1);
    if (event.nativeEvent.actionName === 'decrement') onStep(-1);
  };

  let list: ReactNode;
  if (query.isLoading) {
    list = (
      <View style={styles.skeletons} accessible accessibilityRole="progressbar" accessibilityLabel="Loading events">
        {[0, 1, 2].map((index) => (
          <Skeleton key={index} height={44} radius={8} />
        ))}
      </View>
    );
  } else if (query.isError && query.data === undefined) {
    list = (
      <EmptyState
        icon="calendar"
        title="Could not load events"
        text="Check your connection and try again."
        actionLabel="Try again"
        onAction={onRefresh}
        testID="calendar-error"
      />
    );
  } else if (rows.length === 0) {
    list = (
      <View style={styles.empty} testID="day-empty">
        <Text variant="bodyMedium">Nothing planned</Text>
        <Button
          label="Add event"
          variant="secondary"
          icon="plus"
          onPress={() => {
            newEventOn(state.selected);
          }}
        />
      </View>
    );
  } else {
    list = rows.map((row) => <EventRow key={row.key} row={row} onPress={openEvent} />);
  }

  return (
    <ScrollView
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={palette.text2} />}
      contentContainerStyle={styles.content}
      testID="month-view"
    >
      <Animated.View
        {...swipe.handlers}
        style={[styles.grid, swipe.style]}
        accessibilityActions={[
          { name: 'increment', label: 'Next month' },
          { name: 'decrement', label: 'Previous month' },
        ]}
        onAccessibilityAction={onAction}
      >
        <View style={styles.weekRow}>
          <View style={styles.weekNumberSpacer} />
          {month.weekdays.map((weekday) => (
            <View key={weekday.key} style={styles.weekday}>
              <Text variant="caption" color="muted">
                {weekday.label}
              </Text>
            </View>
          ))}
        </View>
        {month.weeks.map((week) => (
          <View
            key={week.key}
            style={[styles.weekRow, { borderTopColor: palette.borderSoft, borderTopWidth: HAIRLINE }]}
          >
            <View
              style={styles.weekNumber}
              accessible
              accessibilityLabel={`Week ${week.weekNumber}`}
              testID={`week-${week.key}`}
            >
              <Text variant="caption" color="muted" style={styles.weekNumberText}>
                {week.weekNumber}
              </Text>
            </View>
            {week.cells.map((cell) => (
              <DayCell key={cell.key} cell={cell} onPress={onSelect} />
            ))}
          </View>
        ))}
      </Animated.View>
      <View style={styles.listHeader}>
        <Text variant="label" color="muted" accessibilityRole="header" testID={`heading-${dayKey(state.selected)}`}>
          {fmt.dayHeading(state.selected)}
        </Text>
      </View>
      {list}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { paddingBottom: space[10] },
  grid: { paddingHorizontal: space[2] },
  weekRow: { flexDirection: 'row', alignItems: 'flex-start' },
  weekday: { flex: 1, height: space[8], alignItems: 'center', justifyContent: 'center' },
  weekNumber: { width: WEEK_NUMBER_WIDTH, height: CELL_HEIGHT, justifyContent: 'center' },
  weekNumberSpacer: { width: WEEK_NUMBER_WIDTH, height: space[8] },
  weekNumberText: { fontSize: 11, textAlign: 'center' },
  cell: { flex: 1, height: CELL_HEIGHT, alignItems: 'center', paddingTop: space[1] },
  circle: {
    width: DAY_CIRCLE,
    height: DAY_CIRCLE,
    borderRadius: DAY_CIRCLE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dots: { height: 8, marginTop: 3, flexDirection: 'row', alignItems: 'center', gap: 3 },
  dot: { width: DOT, height: DOT, borderRadius: DOT / 2 },
  more: { fontSize: 10, lineHeight: 8 },
  listHeader: { paddingHorizontal: space[4], paddingTop: space[5], paddingBottom: space[2] },
  skeletons: { gap: space[3], paddingHorizontal: space[4], paddingTop: space[2] },
  empty: { alignItems: 'flex-start', gap: space[3], paddingHorizontal: space[4], paddingTop: space[1] },
});
